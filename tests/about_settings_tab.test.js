/*
## 核心功能

覆盖设置页“关于”Tab 与赞助者名单的 Vitest 测试用例。

## 输入

接收 mock 的 DOM 容器、Plugin 与 SettingTab 实例、以及 sponsors-data。

## 输出

输出自动化断言结果，保护关于页结构、版本号动态读取和赞助者鸣谢榜不回归。

## 定位

位于 tests/，是设置界面的回归测试。

## 依赖

关键依赖：Vitest、`views/settings/about-tab.js`、`services/sponsors-data.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书。
- 保证测试覆盖版本号动态读取、二维码展示与赞助鸣谢榜渲染。
*/

import { describe, it, expect, vi } from 'vitest';
import { renderAboutSettingsTab } from '../views/settings/about-tab.js';
import { SPONSORS } from '../services/sponsors-data.js';

describe('Settings - About Tab & Sponsor Hall of Fame', () => {
  it('SPONSORS data contains sponsor records including first sponsor and Tony', () => {
    expect(SPONSORS.length).toBeGreaterThanOrEqual(2);
    const first = SPONSORS[0];
    expect(first.name).toBe('*哥');
    expect(first.tag).toBe('首位支持者');
    expect(first.message).toBe('公众号排版助手真不错');
    expect(first.date).toBe('2026-09');

    const tony = SPONSORS.find((s) => s.name === 'Tony');
    expect(tony).toBeDefined();
    expect(tony?.date).toBe('2026-09-08');
  });

  it('renders about tab with dynamic version and title', () => {
    // 模拟 DOM 容器
    const container = document.createElement('div');

    // 模拟 Obsidian 宿主元素工厂方法
    const enhanceElement = (el) => {
      el.empty = () => { el.innerHTML = ''; };
      el.createDiv = (opts = {}) => {
        const div = document.createElement('div');
        if (opts.cls) div.className = opts.cls;
        if (opts.text) div.textContent = opts.text;
        el.appendChild(div);
        return enhanceElement(div);
      };
      el.createEl = (tag, opts = {}) => {
        const child = document.createElement(tag);
        if (opts.cls) child.className = opts.cls;
        if (opts.text) child.textContent = opts.text;
        el.appendChild(child);
        return enhanceElement(child);
      };
      el.createSpan = (opts = {}) => {
        const span = document.createElement('span');
        if (opts.cls) span.className = opts.cls;
        if (opts.text) span.textContent = opts.text;
        el.appendChild(span);
        return enhanceElement(span);
      };
      return el;
    };

    const containerEl = enhanceElement(container);

    const mockTabInstance = {
      app: {},
      plugin: {
        manifest: {
          id: 'obsidian-wechat-converter',
          version: '2.10.6',
        },
        openExternalUrl: vi.fn(),
      },
    };

    const { AppleStyleSettingTab } = require('./helpers/input-module.cjs').loadInputModule();
    const tab = new AppleStyleSettingTab(mockTabInstance.app, { ...mockTabInstance.plugin, settings: {} });
    renderAboutSettingsTab(tab, containerEl);

    // 检查微信赞赏码直接使用内置可靠的 Base64 Data URL
    const qrImgs = containerEl.querySelectorAll('.apple-settings-sponsor-qr-img');
    expect(qrImgs.length).toBe(1);
    expect(qrImgs[0].src).toContain('data:image/webp;base64,');
    expect(qrImgs[0].alt).toBe('微信赞赏码');

    // 检查标题与版本徽章
    const titleEl = containerEl.querySelector('.apple-settings-about-title');
    expect(titleEl).not.toBeNull();
    expect(titleEl?.textContent).toBe('Obsidian 发布助手');

    const badgeEl = containerEl.querySelector('.apple-settings-about-version-badge');
    expect(badgeEl?.textContent).toBe('v2.10.6');

    const taglineEl = containerEl.querySelector('.apple-settings-about-tagline');
    expect(taglineEl?.textContent).toContain('Obsidian 与全网发布 (Wechat Converter)');

    // 检查快捷操作链接：移除失效的检查更新，Star 入口由顶部横幅承担
    const actionLinks = containerEl.querySelectorAll('.apple-settings-about-link');
    expect(actionLinks.length).toBe(4);
    const actionTexts = Array.from(actionLinks).map((el) => el.textContent);
    expect(actionTexts.some((text) => text.includes('检查更新'))).toBe(false);
    expect(actionTexts.some((text) => text.includes('给项目点 Star'))).toBe(false);
    expect(actionTexts.some((text) => text.includes('使用文档'))).toBe(true);
    expect(actionTexts.some((text) => text.includes('配套浏览器插件'))).toBe(true);

    const findAction = (text) =>
      Array.from(actionLinks).find((el) => el.textContent.includes(text));
    const docsLink = findAction('使用文档');
    docsLink.click();
    expect(mockTabInstance.plugin.openExternalUrl)
      .toHaveBeenCalledWith('https://xiaoweibox.top/obsidian-publisher/guide?utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=about-guide');

    const extensionLink = findAction('配套浏览器插件');
    expect(extensionLink.getAttribute('title')).toBe('多平台发布配套浏览器插件');
    extensionLink.click();
    expect(mockTabInstance.plugin.openExternalUrl)
      .toHaveBeenCalledWith('https://xiaoweibox.top/obsidian-publisher/guide?utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=about-extension-guide#install-extension');

    // 检查赞助二维码卡片仅保留微信赞赏
    const sponsorCards = containerEl.querySelectorAll('.apple-settings-sponsor-card');
    expect(sponsorCards.length).toBe(1);
    expect(sponsorCards[0].textContent).toContain('微信赞赏');
    expect(sponsorCards[0].textContent).not.toContain('支付宝');

    // 检查赞助鸣谢榜
    const fameItems = containerEl.querySelectorAll('.apple-settings-fame-item');
    expect(fameItems.length).toBe(4);

    const names = Array.from(containerEl.querySelectorAll('.apple-settings-fame-item-name')).map(
      (el) => el.textContent,
    );
    expect(names).toEqual(['*哥', 'Tony', '林大豆豆', '杭小宝']);

    const messages = Array.from(
      containerEl.querySelectorAll('.apple-settings-fame-item-message'),
    ).map((el) => el.textContent);
    expect(messages).toContain('“公众号排版助手真不错”');
    expect(messages).toContain('“真方便呀”');
    expect(messages).toContain('“生命不息，折腾不止”');
    expect(messages).toContain('“终于有 Markdown 编辑同步了，加油！”');

    // 检查配置安全与受控快照模块
    const backupCard = containerEl.querySelector('.apple-settings-backup-card');
    expect(backupCard).not.toBeNull();
    expect(backupCard?.textContent).toContain('受控快照');
    expect(backupCard?.textContent).toContain('从 .bak 快照恢复配置');

    // 检查 Obsidian 与 AI 交流社群模块
    const communityCard = containerEl.querySelector('.apple-settings-community-card');
    expect(communityCard).not.toBeNull();
    expect(communityCard?.textContent).toContain('linauwawa');
    expect(communityCard?.textContent).toContain('400 人');
    expect(communityCard?.textContent).toContain('Obsidian 与 AI');
    expect(communityCard?.textContent).toContain('OB 入群');

    const authorQrImg = containerEl.querySelector('.apple-settings-community-qr-img');
    expect(authorQrImg).not.toBeNull();
    expect(authorQrImg?.src).toContain('data:image/webp;base64,');

    const copyBtn = containerEl.querySelector('.apple-settings-community-copy-btn');
    expect(copyBtn?.textContent).toBe('复制微信号');
  });
});
