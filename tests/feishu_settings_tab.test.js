/*
## 核心功能

覆盖 feishu settings tab 相关行为的 Vitest 测试用例。

## 输入

接收被测模块、带类型的宿主与发布回执替身、fixture Markdown/HTML 和断言数据。

## 输出

输出自动化断言结果，保护渲染、同步、设置、安全或 UI 行为不回归。

## 定位

位于 tests/，是回归测试层；测试应描述用户可见或服务契约行为。

## 依赖

关键依赖：Vitest、项目 mock/helper，以及被测的 feishu settings tab 模块。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 tests 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import { describe, it, expect, beforeEach, vi } from 'vitest';

import { getTestHost } from './helpers/obsidian-host.js';
const obsidian = getTestHost();
const { __applyExtensions: applyExtensions } = obsidian;
const { renderFeishuSettingsTab, FEISHU_SETUP_GUIDE_URL } = await import('../views/settings/feishu-tab.js');
const { createDefaultFeishuSyncSettings } = await import('../services/feishu-settings.js');

function makeTab() {
  const feishuSync = createDefaultFeishuSyncSettings();
  feishuSync.enabled = true;
  feishuSync.appId = 'cli_test';
  feishuSync.appSecret = 'secret';
  feishuSync.folderToken = 'folder-token';
  feishuSync.uploadHistory = [{
    title: '飞书测试',
    url: 'https://feishu.cn/docx/doc-token',
    uploadTime: '2026-06-21T00:00:00Z',
    docToken: 'doc-token',
    sourcePath: 'notes/feishu.md',
  }];
  feishuSync.apiUsage = {
    month: '2026-06',
    count: 64,
    updatedAt: 123,
  };

  return {
    plugin: {
      settings: { feishuSync },
      saveSettings: vi.fn(async () => undefined),
      openExternalUrl: vi.fn(),
      obsidianApi: obsidian,
    },
    display: vi.fn(),
  };
}

describe('Feishu settings tab', () => {
  beforeEach(() => {
    globalThis.__obsidianNoticeRegistry = [];
    globalThis.__obsidianSettingInstancesRegistry = [];
  });

  it('renders monthly API usage stats and resets them from the Feishu tab', async () => {
    const tab = makeTab();
    const containerEl = applyExtensions(document.createElement('div'));

    renderFeishuSettingsTab(tab, containerEl, { obsidianApi: obsidian });

    expect(containerEl.textContent).toContain('本月 API 调用次数');
    expect(containerEl.textContent).toContain('您已成功分享 1 个文档');
    expect(containerEl.textContent).toContain('64 / 10,000');
    expect(containerEl.textContent).toContain('剩余约 9,936 次');
    expect(containerEl.textContent).toContain('统计周期：2026-06');

    const resetButton = Array.from(containerEl.querySelectorAll('button'))
      .find((button) => button.textContent === '重置计数');
    expect(resetButton).toBeDefined();

    await resetButton.onclick();

    expect(globalThis.__obsidianNoticeRegistry.at(-1).message).toBe('飞书 API 调用计数已重置');
    expect(containerEl.textContent).toContain('0 / 10,000');
  });

  it('renders the setup guide link at the top and removes the bulky instructions card', () => {
    const tab = makeTab();
    const containerEl = applyExtensions(document.createElement('div'));

    renderFeishuSettingsTab(tab, containerEl, { obsidianApi: obsidian });

    // 验证顶部启用设置项包含图文指南链接
    const enableSetting = (globalThis.__obsidianSettingInstancesRegistry || []).find(
      (setting) => setting.name === '启用飞书同步'
    );
    expect(enableSetting).toBeDefined();

    const guideLink = enableSetting.descEl?.querySelector('.apple-settings-guide-link');
    expect(guideLink).not.toBeNull();
    expect(guideLink.textContent).toContain('查看详细图文指引');
    expect(guideLink.getAttribute('href')).toBe(FEISHU_SETUP_GUIDE_URL);

    // 点击链接应调用 openExternalUrl
    guideLink.click();
    expect(tab.plugin.openExternalUrl).toHaveBeenCalledWith(FEISHU_SETUP_GUIDE_URL);

    // 验证冗余的步骤指引卡片已被移除
    expect(containerEl.textContent).not.toContain('飞书应用配置简易步骤');
    expect(containerEl.querySelector('.wechat-feishu-guide-card')).toBeNull();
  });

  it('renders the setup guide link at the top even when feishu sync is disabled', () => {
    const tab = makeTab();
    tab.plugin.settings.feishuSync.enabled = false;
    const containerEl = applyExtensions(document.createElement('div'));

    renderFeishuSettingsTab(tab, containerEl, { obsidianApi: obsidian });

    const enableSetting = (globalThis.__obsidianSettingInstancesRegistry || []).find(
      (setting) => setting.name === '启用飞书同步'
    );
    expect(enableSetting).toBeDefined();

    const guideLink = enableSetting.descEl?.querySelector('.apple-settings-guide-link');
    expect(guideLink).not.toBeNull();
    expect(guideLink.textContent).toContain('查看详细图文指引');
    expect(guideLink.getAttribute('href')).toBe(FEISHU_SETUP_GUIDE_URL);

    // 未启用时不会渲染凭证配置或卡片
    expect(containerEl.textContent).not.toContain('App ID');
    expect(containerEl.textContent).not.toContain('飞书应用配置简易步骤');
  });
});
