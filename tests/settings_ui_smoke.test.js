/*
## 核心功能

覆盖设置界面、AI/第三方服务中的本机 CLI 授权、默认公众号切换和人工解除投递阻止。

## 输入

接收被测模块、mock 的 Obsidian/jsdom 环境、fixture Markdown/HTML 和断言数据。

## 输出

输出自动化断言结果，保护渲染、同步、设置、安全或 UI 行为不回归。

## 定位

位于 tests/，是回归测试层；测试应描述用户可见或服务契约行为。

## 依赖

关键依赖：Vitest、项目 mock/helper，以及被测的 settings UI smoke 模块。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 tests 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

// tests/settings_ui_smoke.test.js
//
// Smoke test for AppleStyleSettingTab settings rendering. Goal: any future refactor
// that accidentally drops a Setting from the wechat tab or the multi-platform
// tab will be caught here. This was motivated by commit d115abd silently
// dropping「使用系统回收站」and「API 代理地址」when refactoring 高级设置 into the
// wechat tab — neither change had a test, so the regression went unnoticed.
//
// Invariant: when the test fails, fix the SettingTab UI, not the test —
// unless the field has been intentionally retired.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { createObsidianLikeElement } = require('./helpers/obsidian-dom.js');
const { loadInputModule } = require('./helpers/input-module.cjs');
const { AppleStyleSettingTab } = loadInputModule();
const { createDefaultSettings, normalizeLoadedSettings } = await import('../services/plugin-settings.js');
const cliLabel = '允许本机 CLI 新建微信草稿';
const accountSettings = {
  defaultAccountId: 'first',
  wechatAccounts: [{ id: 'first', appId: 'app-one', name: '测试号' }, { id: 'second', appId: 'app-two', name: '备选号' }],
};
const cliBinding = { agentDraftAccountId: 'first', agentDraftAppId: 'app-one' };

function renderCliToggle(plugin, label = cliLabel) {
  plugin.registerCliHandler = vi.fn();
  const { Setting } = require('obsidian');
  const original = Setting.prototype.addToggle;
  const toggle = {
    setValue: vi.fn().mockReturnThis(),
    setDisabled: vi.fn().mockReturnThis(),
    onChange: vi.fn().mockReturnThis(),
  };
  const spy = vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function(callback) {
    if (this.name !== label) return original.call(this, callback);
    Reflect.apply(callback, undefined, [toggle]);
    return this;
  });
  try {
    const tab = renderTab(plugin, 'ai');
    const setting = globalThis.__obsidianSettingInstancesRegistry.filter(item => item.name === label).at(-1);
    return { tab, toggle, change: toggle.onChange.mock.calls[0][0], description: setting.description };
  } finally {
    spy.mockRestore();
  }
}

function makeMinimalSettings(overrides = {}) {
  return {
    theme: 'github',
    themeColor: 'blue',
    customColor: '#0366d6',
    quoteCalloutStyleMode: 'theme',
    fontFamily: 'sans-serif',
    fontSize: 3,
    macCodeBlock: true,
    codeLineNumber: true,
    avatarUrl: '',
    avatarBase64: '',
    enableWatermark: false,
    showImageCaption: true,
    normalizeChinesePunctuation: true,
    wechatAccounts: [],
    defaultAccountId: '',
    proxyUrl: '',
    usePhoneFrame: true,
    sidePadding: 16,
    coloredHeader: false,
    cleanupAfterSync: false,
    cleanupUseSystemTrash: true,
    cleanupDirTemplate: '',
    multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: '',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: {
        status: 'untested',
        checkedAt: 0,
        platforms: [],
        capabilities: {},
        message: '',
      },
      recentTasks: [],
    },
    wechatAppId: '',
    wechatAppSecret: '',
    ai: {
      enabled: false,
      providers: [],
      defaultProviderId: '',
      defaultLayoutFamily: 'auto',
      defaultColorPalette: 'auto',
      includeImagesInLayout: true,
      requestTimeoutMs: 45000,
      articleLayoutsByPath: {},
    },
    ...overrides,
  };
}

function makePlugin(settingsOverrides = {}) {
  return {
    app: {},
    manifest: { dir: '/test', id: 'wechat-converter', version: '0.0.0-test' },
    settings: makeMinimalSettings(settingsOverrides),
    saveSettings: vi.fn().mockResolvedValue(undefined),
    openExternalUrl: vi.fn(() => true),
    startWechatSyncBridgeInBackground: vi.fn(),
    _wechatSyncBridgeService: null,
    getWechatSyncBridgeService: vi.fn(/** @returns {TestBridge} */ () => ({
      start: vi.fn().mockResolvedValue({}),
      waitForConnection: vi.fn().mockResolvedValue(undefined),
      health: vi.fn().mockResolvedValue({ ok: true, tokenValid: true }),
      listSupportedPlatforms: vi.fn().mockResolvedValue([]),
      getAuthSnapshot: vi.fn().mockResolvedValue({ platforms: [], checkedAt: 0 }),
      checkAuth: vi.fn().mockResolvedValue([]),
      getStatus: vi.fn().mockResolvedValue({}),
    })),
    getConverterView: vi.fn(() => null),
    getArticleLayoutState: vi.fn(() => null),
  };
}

function renderTab(plugin, activeTab = 'wechat') {
  const tab = new AppleStyleSettingTab(plugin.app, plugin);
  tab._activeSettingsTab = activeTab;
  tab.containerEl = createObsidianLikeElement('div');
  tab.renderSettingsContent();
  return tab;
}

describe('AppleStyleSettingTab settings rendering - smoke test', () => {
  beforeEach(() => {
    globalThis.__obsidianSettingNamesRegistry = [];
    globalThis.__obsidianSettingDescriptionsRegistry = [];
    globalThis.__obsidianSettingInstancesRegistry = [];
    globalThis.__obsidianButtonRegistry = [];
    globalThis.__obsidianModalRegistry = [];
    globalThis.__obsidianDisableSetDestructiveForButtons = false;
  });

  it('loads via the resolver patch (sanity check)', () => {
    expect(globalThis.__obsidianMockLoaded).toBe(true);
  });

  it('hides CLI authorization on unsupported hosts and disables it without a default account', () => {
    const tab = renderTab(makePlugin(accountSettings), 'ai');
    expect(globalThis.__obsidianSettingNamesRegistry).not.toContain(cliLabel);
    expect(tab.containerEl.textContent).not.toContain('本机 CLI 授权');
    expect(renderCliToggle(makePlugin()).toggle.setDisabled).toHaveBeenCalledWith(true);
  });

  it('shows all four CLI permissions and recovery only under AI/第三方服务', () => {
    const plugin = Object.assign(makePlugin({ ...accountSettings, agentPublishPending: { path: '测试.md' } }), {
      registerCliHandler: vi.fn(),
    });
    const tab = renderTab(plugin, 'wechat');
    const cliSettings = () => globalThis.__obsidianSettingInstancesRegistry.filter(item =>
      item.name.startsWith('允许本机 CLI') || item.name === '上次本机投递结果待核对');
    expect(cliSettings()).toHaveLength(0);
    const aiTab = [...tab.containerEl.querySelectorAll('.apple-settings-tab')].find(item => item.textContent === 'AI/第三方服务');
    if (!(aiTab instanceof HTMLElement)) throw new Error('找不到 AI/第三方服务页签');
    aiTab.click();
    expect(cliSettings().map(item => item.name)).toEqual([
      cliLabel, '允许本机 CLI 使用浏览器插件', '允许本机 CLI 新建微信图片草稿',
      '允许本机 CLI 新建飞书文档', '上次本机投递结果待核对',
    ]);
    for (const setting of cliSettings()) expect(setting.containerEl.textContent).toContain('本机 CLI 授权');
    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });

  it('reads the selected account name and requires new consent after switching defaults', async () => {
    const plugin = makePlugin({ ...accountSettings, ...cliBinding });
    plugin.saveSettings.mockImplementation(async draft => {
      plugin.settings = draft;
      return { success: true };
    });
    const { tab, description } = renderCliToggle(plugin);
    expect(description).toContain('默认公众号「测试号」');
    const switchButton = [...tab.containerEl.querySelectorAll('.wechat-account-actions button')]
      .find(button => button.textContent === '设为默认');
    if (!(switchButton instanceof HTMLButtonElement)) throw new Error('找不到设为默认按钮');
    await switchButton.onclick(new MouseEvent('click'));
    const next = renderCliToggle(plugin);
    expect(next.description).toContain('默认公众号「备选号」');
    expect(next.toggle.setValue).toHaveBeenCalledWith(false);
    await next.change(true);
    expect(plugin.settings).toMatchObject({ agentDraftAccountId: 'second', agentDraftAppId: 'app-two' });
  });

  it.each([
    ['agentBrowserEnabled', '允许本机 CLI 使用浏览器插件'],
    ['agentImagesEnabled', '允许本机 CLI 新建微信图片草稿'],
    ['agentFeishuEnabled', '允许本机 CLI 新建飞书文档'],
  ])('keeps %s opt-in separate from WeChat article authorization', async (key, label) => {
    const defaults = createDefaultSettings();
    expect(defaults).toMatchObject({ [key]: false, agentPublishPending: null });
    const plugin = makePlugin(defaults);
    renderTab(plugin, 'ai');
    expect(globalThis.__obsidianSettingNamesRegistry).not.toContain(label);
    const { toggle, change } = renderCliToggle(plugin, label);
    expect(toggle.setValue).toHaveBeenCalledWith(false);
    plugin.saveSettings.mockResolvedValue({ success: false });
    await change(true);
    expect(toggle.setValue).toHaveBeenLastCalledWith(false);
    expect(plugin.saveSettings).toHaveBeenCalledWith({ ...plugin.settings, [key]: true });
    expect(plugin.settings).toMatchObject({ agentDraftAccountId: '', [key]: false });
  });

  it('keeps a browser task across restart until explicit review', async () => {
    const pending = { kind: 'article', path: '笔记.md', platforms: ['zhihu'], operationId: 'one', syncId: 'sync_1' };
    const { settings } = normalizeLoadedSettings({ agentBrowserEnabled: true, agentPublishPending: pending });
    expect(settings).toMatchObject({ agentPublishPending: pending });
    const plugin = makePlugin(settings);
    renderCliToggle(plugin);
    const button = globalThis.__obsidianButtonRegistry.find(item => item.text === '我已核对，解除阻止');
    expect(button).toBeDefined();
    plugin.saveSettings.mockResolvedValue({ success: true });
    await button.clickHandler();
    expect(plugin.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ agentBrowserEnabled: true, agentPublishPending: null }));
  });

  it('only grants CLI access to the displayed account through a successful settings save', async () => {
    const plugin = makePlugin(accountSettings);
    plugin.saveSettings.mockImplementation(async draft => {
      expect(plugin.settings).not.toHaveProperty('agentDraftAccountId');
      expect(draft).toMatchObject(cliBinding);
      plugin.settings = draft;
      return { success: true };
    });
    const { toggle, change, description } = renderCliToggle(plugin);
    expect(toggle.setValue).toHaveBeenCalledWith(false);
    expect(description).toContain('指定库内笔记、上传素材并为默认公众号「测试号」新建微信草稿，不会公开发布');
    await change(true);
    expect(plugin.settings).toMatchObject(cliBinding);
  });

  it('restores the switch after save failure and refuses a stale account selection', async () => {
    const plugin = makePlugin(accountSettings);
    plugin.saveSettings.mockResolvedValue({ success: false });
    const { toggle, change } = renderCliToggle(plugin);
    toggle.setValue.mockClear();
    await change(true);
    expect(toggle.setValue).toHaveBeenCalledWith(false);
    expect(plugin.settings).not.toHaveProperty('agentDraftAccountId');
    plugin.settings.defaultAccountId = 'second';
    await change(true);
    expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
  });

  it('keeps pending verification across account changes until explicit revocation', async () => {
    const off = { agentDraftAccountId: '', agentDraftAppId: '', agentDraftPending: null };
    expect(createDefaultSettings()).toMatchObject(off);
    const pending = { path: '笔记.md', accountId: 'first' };
    const initial = { ...accountSettings, ...cliBinding, agentDraftPending: pending };
    expect(normalizeLoadedSettings(initial).settings).toMatchObject(cliBinding);
    const { settings } = normalizeLoadedSettings({ ...initial, agentDraftAppId: 'changed' });
    expect(settings).toMatchObject({ ...off, agentDraftPending: pending });
    const plugin = makePlugin(initial);
    plugin.saveSettings.mockResolvedValue({ success: true });
    const { tab, toggle, change, description } = renderCliToggle(plugin);
    expect(description).toContain('上次草稿结果待核对，请先检查公众号草稿箱，关闭再开启可解除阻止。');
    expect(toggle.setValue).toHaveBeenCalledWith(true);
    const switchButton = [...tab.containerEl.querySelectorAll('.wechat-account-actions button')]
      .find(button => button.textContent === '设为默认');
    if (!(switchButton instanceof HTMLButtonElement)) throw new Error('找不到设为默认按钮');
    await switchButton.onclick(new MouseEvent('click'));
    expect(plugin.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ ...off, defaultAccountId: 'second', agentDraftPending: pending }));
    await change(false);
    expect(plugin.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining(off));
  });

  it('notes prerequisite WeChat draft auth on images toggle and offers explicit recovery for pending WeChat draft', async () => {
    const pending = { path: '笔记.md', accountId: 'first' };
    const plugin = makePlugin({ ...accountSettings, agentDraftPending: pending });
    plugin.saveSettings.mockResolvedValue({ success: true });
    const { description } = renderCliToggle(plugin, '允许本机 CLI 新建微信图片草稿');
    expect(description).toContain('当前未生效');
    const recoveryButton = globalThis.__obsidianButtonRegistry.find(item => item.text === '我已核对，解除阻止');
    expect(recoveryButton).toBeDefined();
    await recoveryButton.clickHandler();
    expect(plugin.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ agentDraftPending: null }));
  });

  it('uses the imperative full-page fallback on Obsidian 1.13+', () => {
    const plugin = makePlugin();
    const tab = new AppleStyleSettingTab(plugin.app, plugin);
    tab.containerEl = createObsidianLikeElement('div');

    // Obsidian 1.13 only calls display() when getSettingDefinitions() is
    // empty. A non-empty definition would render the custom multi-tab page
    // inside one setting row and leave only its title/description visible.
    const definitions = tab.getSettingDefinitions();
    expect(definitions).toEqual([]);

    tab.display();

    expect(globalThis.__obsidianSettingNamesRegistry.length).toBeGreaterThan(5);
    expect(tab.containerEl.querySelector('.apple-settings-tabs')).not.toBeNull();
    expect(tab.containerEl.textContent).toContain('暂无账号，请点击下方按钮添加');
    expect(tab.containerEl.querySelector('.wechat-btn-add')?.textContent).toBe('+ 添加账号');
  });

  it('renders the wechat-tab core sections without throwing', () => {
    const plugin = makePlugin();
    expect(() => renderTab(plugin)).not.toThrow();
    expect(globalThis.__obsidianSettingNamesRegistry.length).toBeGreaterThan(5);
  });

  it('keeps the公众号首次配置指南 inline with the account heading', () => {
    const plugin = makePlugin();
    const tab = renderTab(plugin);

    expect(globalThis.__obsidianSettingNamesRegistry).not.toContain('公众号首次配置指南');
    expect(
      globalThis.__obsidianButtonRegistry.some(
        (button) => button.text === '查看图文指南 →'
      )
    ).toBe(false);
    expect(
      globalThis.__obsidianButtonRegistry.some(
        (button) => button.text === '查看使用指南 →'
      )
    ).toBe(false);

    const accountGuideLink = tab.containerEl.querySelector('a.apple-settings-guide-link');
    if (!(accountGuideLink instanceof HTMLAnchorElement)) throw new Error('Missing account guide link');
    expect(accountGuideLink).not.toBeNull();
    expect(accountGuideLink?.textContent).toContain('查看图文指南 →');
    expect(accountGuideLink?.href).toBe(
      'https://xiaoweibox.top/obsidian-publisher/guide?utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=wechat-api-guide#wechat-api'
    );

    accountGuideLink?.click();

    expect(plugin.openExternalUrl).toHaveBeenCalledWith(
      'https://xiaoweibox.top/obsidian-publisher/guide?utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=wechat-api-guide#wechat-api'
    );

    const customCssGuideDescription = globalThis.__obsidianSettingInstancesRegistry.find(
      (setting) => setting.name === '启用自定义 CSS'
    )?.descEl;
    expect(customCssGuideDescription?.textContent).toContain(
      '用 CSS 覆盖当前主题部分样式。 查看使用指南 →'
    );
    expect(customCssGuideDescription?.textContent).not.toContain('[object DocumentFragment]');
    const customCssGuideLink = customCssGuideDescription?.querySelector('a');
    expect(customCssGuideLink?.classList.contains('apple-settings-guide-link')).toBe(true);
    expect(customCssGuideLink?.href).toBe(
      'https://xiaoweibox.top/obsidian-publisher/guide/custom-css?utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=custom-css-guide'
    );

    customCssGuideLink.click();

    expect(plugin.openExternalUrl).toHaveBeenCalledWith(
      'https://xiaoweibox.top/obsidian-publisher/guide/custom-css?utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=custom-css-guide'
    );
  });

  it('preserves the settings scroll position across a background refresh', () => {
    const plugin = makePlugin();
    const tab = renderTab(plugin);
    tab.containerEl.scrollTop = 480;

    tab.renderSettingsContent();

    expect(tab.containerEl.scrollTop).toBe(480);
  });

  it('shows a quiet custom CSS status row without rebuilding the settings tab', async () => {
    const plugin = makePlugin({
      enableCustomCss: true,
      customCss: 'h2 { color: red; }',
      customCssNote: '',
    });
    plugin.getConverterView = vi.fn(() => ({
      customCssStatus: {
        state: 'unmatched',
        sourceIdentity: 'textarea',
        diagnostics: [],
      },
    }));

    const tab = renderTab(plugin);
    expect(tab.containerEl.querySelector('.owc-custom-css-status')?.textContent)
      .toContain('当前状态');
    await vi.waitFor(() => {
      expect(tab.containerEl.querySelector('.owc-custom-css-status')?.textContent)
        .not.toContain('正在检查自定义 CSS');
    });
  });

  it('exposes a GitHub star shortcut at the top of settings', () => {
    const plugin = makePlugin();
    const tab = renderTab(plugin);

    const banner = tab.containerEl.querySelector('.apple-settings-github-banner');
    const starButton = banner?.querySelector('.apple-settings-github-button');
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain('在 GitHub 点个 Star');
    expect(starButton).not.toBeNull();
    expect(tab.containerEl.querySelector('.apple-settings-intro')).toBeNull();
    expect(tab.containerEl.querySelector('.apple-settings-tab-intro')?.textContent).toContain('管理公众号账号、文章外观与同步高级选项');
    expect(tab.containerEl.querySelector('.apple-settings-tab-intro')?.textContent).not.toContain('不会改变');

    if (!(starButton instanceof HTMLElement)) throw new Error('Missing star button');
    starButton.click();

    expect(plugin.openExternalUrl).toHaveBeenCalledWith('https://github.com/DavidLam-oss/obsidian-wechat-converter');
  });

  it('pins only the tab bar inside the sticky header shell while letting the star strip scroll away', () => {
    const tab = renderTab(makePlugin());

    const sticky = tab.containerEl.querySelector('.apple-settings-sticky-header');
    expect(sticky).not.toBeNull();
    // Keep the quiet star strip outside the sticky shell so it scrolls away.
    expect(tab.containerEl.querySelector('.apple-settings-github-banner')).not.toBeNull();
    expect(sticky.querySelector('.apple-settings-github-banner')).toBeNull();
    expect(sticky.querySelector('.apple-settings-tabs')).not.toBeNull();
    // Tab contents must stay outside the sticky shell.
    expect(sticky.querySelector('.apple-settings-tab-content')).toBeNull();
  });

  it('covers the full Obsidian settings top padding when scrolled without pulling tabs under the star banner', () => {
    const plugin = makePlugin();
    const tab = new AppleStyleSettingTab(plugin.app, plugin);
    tab.containerEl = createObsidianLikeElement('div');
    tab.containerEl.setCssStyles({ paddingTop: '48px' });

    tab.renderSettingsContent();

    const sticky = tab.containerEl.querySelector('.apple-settings-sticky-header');
    if (!(sticky instanceof HTMLElement)) throw new Error('Missing sticky header');
    expect(sticky.style.top).toBe('-48px');
    // Keep marginTop unset so the sticky tab bar never overlaps the preceding
    // non-sticky GitHub star banner in normal flow (especially on mobile).
    expect(sticky.style.marginTop).toBe('');
    expect(sticky.style.paddingTop).toBe('');
  });

  it('tracks legacy 32px settings padding and keeps safe-mode banner inside the sticky shell', () => {
    const plugin = makePlugin();
    plugin._settingsSafeMode = true;
    const tab = new AppleStyleSettingTab(plugin.app, plugin);
    tab.containerEl = createObsidianLikeElement('div');
    tab.containerEl.setCssStyles({ paddingTop: '32px' });

    tab.renderSettingsContent();

    const sticky = tab.containerEl.querySelector('.apple-settings-sticky-header');
    if (!(sticky instanceof HTMLElement)) throw new Error('Missing sticky header');
    expect(sticky.style.top).toBe('-32px');
    expect(sticky.style.marginTop).toBe('');
    expect(sticky.querySelector('.owc-settings-safe-mode-banner')).not.toBeNull();
    expect(sticky.querySelector('.apple-settings-github-banner')).toBeNull();
  });

  it('keeps styles/settings-tabs.css free of negative margins or z-index occlusion on the star banner', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const css = fs.readFileSync(path.join(__dirname, '..', 'styles', 'settings-tabs.css'), 'utf8');
    const stickyBlock = css.match(/\.apple-settings-sticky-header\s*\{([^}]*)\}/)?.[1] || '';
    const bannerBlock = css.match(/\.apple-settings-github-banner\s*\{([^}]*)\}/)?.[1] || '';
    expect(stickyBlock).toContain('margin-top: 0;');
    expect(stickyBlock).toContain('top: 0;');
    expect(bannerBlock).not.toMatch(/z-index\s*:/);
    expect(bannerBlock).not.toMatch(/margin[^;]*-\d+/);
  });

  it('waits for the next frame before writing sticky geometry when pane styles are not ready yet', () => {
    const plugin = makePlugin();
    const tab = new AppleStyleSettingTab(plugin.app, plugin);
    tab.containerEl = createObsidianLikeElement('div');

    const frames = [];
    const hadRaf = typeof window.requestAnimationFrame === 'function';
    const originalRaf = window.requestAnimationFrame;
    window.requestAnimationFrame = (callback) => {
      frames.push(callback);
      return frames.length;
    };

    const host = createObsidianLikeElement('div');
    host.setCssStyles({ backgroundColor: 'rgb(24, 25, 26)' });

    try {
      // Simulate a freshly created settings window whose pane styles have not
      // been applied yet: measurements read as 0px / transparent.
      tab.renderSettingsContent();

      const sticky = tab.containerEl.querySelector('.apple-settings-sticky-header');
      if (!(sticky instanceof HTMLElement)) throw new Error('Missing sticky header');
      expect(sticky.style.top).toBe('');
      expect(sticky.style.marginTop).toBe('');
      expect(sticky.style.backgroundColor).toBe('');

      document.body.appendChild(host);
      host.appendChild(tab.containerEl);
      tab.containerEl.setCssStyles({ paddingTop: '48px' });
      expect(frames.length).toBeGreaterThan(0);
      for (const frame of frames) frame();

      expect(sticky.style.top).toBe('-48px');
      expect(sticky.style.marginTop).toBe('');
      expect(sticky.style.backgroundColor).toBe('rgb(24, 25, 26)');
    } finally {
      if (hadRaf) {
        window.requestAnimationFrame = originalRaf;
      } else {
        delete window.requestAnimationFrame;
      }
      host.remove();
    }
  });

  it('paints the sticky header with the pane\u2019s real opaque background', () => {
    const plugin = makePlugin();
    const tab = new AppleStyleSettingTab(plugin.app, plugin);
    tab.containerEl = createObsidianLikeElement('div');
    // Simulate a theme that keeps the settings pane transparent and paints
    // the actual color on an outer modal layer.
    const modalLayer = createObsidianLikeElement('div');
    modalLayer.setCssStyles({ backgroundColor: 'rgb(24, 25, 26)' });
    modalLayer.appendChild(tab.containerEl);
    tab.renderSettingsContent();

    const sticky = tab.containerEl.querySelector('.apple-settings-sticky-header');
    if (!(sticky instanceof HTMLElement)) throw new Error('Missing sticky header');
    expect(sticky.style.backgroundColor).toBe('rgb(24, 25, 26)');
  });

  it('keeps 高级设置 fields and progressively discloses sub-options when enabled', () => {
    // Default off: only primary toggles and proxy input are shown; disclosures stay collapsed.
    const defaultTab = renderTab(makePlugin());
    const defaultNames = globalThis.__obsidianSettingNamesRegistry;
    expect(defaultNames).toContain('发送成功后自动清理资源');
    expect(defaultNames).toContain('API 代理地址');
    expect(defaultNames).toContain('启用自定义 CSS');
    expect(defaultNames).not.toContain('清理目录');
    expect(defaultNames).not.toContain('使用系统回收站');
    expect(defaultNames).not.toContain('上传本地头像');
    expect(defaultNames).not.toContain('头像 URL（备用）');
    const proxyCard = defaultTab.containerEl.querySelector('.wechat-proxy-card');
    const proxyText = proxyCard?.textContent || '';
    expect(proxyCard).not.toBeNull();
    expect(defaultTab.containerEl.querySelector('.wechat-proxy-disclosure')).toBeNull();
    const secIdx = proxyText.indexOf('安全声明');
    const officialIdx = proxyText.indexOf('官方代理');
    const selfHostIdx = proxyText.indexOf('自己搭建');
    expect(secIdx).toBeGreaterThan(-1);
    expect(officialIdx).toBeGreaterThan(secIdx);
    expect(selfHostIdx).toBeGreaterThan(officialIdx);
    expect(proxyCard?.querySelector('.wechat-proxy-row.is-muted')).not.toBeNull();
    expect(defaultTab.containerEl.querySelector('.owc-custom-css-warning')).toBeNull();

    // Enabled cleanup & watermark & custom CSS reveal their dependent fields.
    const expandedTab = renderTab(makePlugin({
      cleanupAfterSync: true,
      enableWatermark: true,
      enableCustomCss: true,
    }));
    const expandedNames = globalThis.__obsidianSettingNamesRegistry;
    expect(expandedNames).toContain('清理目录');
    expect(expandedNames).toContain('使用系统回收站');
    expect(expandedNames).toContain('上传本地头像');
    expect(expandedNames).toContain('头像 URL（备用）');
    expect(expandedNames).toContain('自定义 CSS 内容');
    expect(expandedNames).toContain('或从笔记读取 CSS');
    expect(expandedTab.containerEl.querySelector('.owc-custom-css-warning')?.hasAttribute('open')).toBe(false);
  });

  it('renders the grouped wechat tab sections in account-first order', () => {
    const tab = renderTab(makePlugin());
    const text = tab.containerEl.textContent || '';
    const accountIdx = text.indexOf('微信公众号账号');
    const layoutIdx = text.indexOf('文章排版与内容');
    const advancedIdx = text.indexOf('高级设置');
    expect(accountIdx).toBeGreaterThan(-1);
    expect(layoutIdx).toBeGreaterThan(accountIdx);
    expect(advancedIdx).toBeGreaterThan(layoutIdx);

    const names = globalThis.__obsidianSettingNamesRegistry;
    expect(names).toContain('标题分节风格');
    expect(names).toContain('使用手机仿真框');
    expect(names).toContain('启用动态变量插值');
    expect(names).toContain('启用文章末尾互动卡');
    expect(names).toContain('启用图片水印');
  });

  it('cancels AI Provider deletion through an Obsidian confirmation modal', async () => {
    const plugin = makePlugin({
      ai: {
        enabled: true,
        providers: [{
          id: 'provider-1',
          name: '测试 Provider',
          kind: 'openai-compatible',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'secret',
          model: 'gpt-test',
          enabled: true,
        }],
        defaultProviderId: 'provider-1',
        defaultLayoutFamily: 'auto',
        defaultColorPalette: 'auto',
        includeImagesInLayout: true,
        requestTimeoutMs: 45000,
        articleLayoutsByPath: {},
      },
    });
    const tab = renderTab(plugin, 'ai');
    const deleteButton = Array.from(tab.containerEl.querySelectorAll('button'))
      .find((button) => button.textContent === '删除');
    expect(deleteButton).toBeDefined();

    const pending = deleteButton.onclick(new MouseEvent('click'));
    const modal = globalThis.__obsidianModalRegistry.at(-1);
    expect(modal.titleEl.textContent).toBe('删除 AI Provider');
    modal.contentEl.querySelector('button').click();
    await pending;

    expect(plugin.settings.ai.providers).toHaveLength(1);
    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });

  it('confirms AI Provider deletion through an Obsidian confirmation modal', async () => {
    const plugin = makePlugin({
      ai: {
        enabled: true,
        providers: [{
          id: 'provider-1',
          name: '测试 Provider',
          kind: 'openai-compatible',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'secret',
          model: 'gpt-test',
          enabled: true,
        }],
        defaultProviderId: 'provider-1',
        defaultLayoutFamily: 'auto',
        defaultColorPalette: 'auto',
        includeImagesInLayout: true,
        requestTimeoutMs: 45000,
        articleLayoutsByPath: {},
      },
    });
    const tab = renderTab(plugin, 'ai');
    const deleteButton = Array.from(tab.containerEl.querySelectorAll('button'))
      .find((button) => button.textContent === '删除');

    const pending = deleteButton.onclick(new MouseEvent('click'));
    const modal = globalThis.__obsidianModalRegistry.at(-1);
    const confirmButton = Array.from(modal.contentEl.querySelectorAll('button'))
      .find((button) => button.textContent === '删除');
    confirmButton.click();
    await pending;

    expect(plugin.settings.ai.providers).toEqual([]);
    expect(plugin.settings.ai.defaultProviderId).toBe('');
    expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
  });

  it('marks destructive Setting buttons with setDestructive and clears AI layout cache only after confirmation', async () => {
    const plugin = makePlugin({
      ai: {
        enabled: true,
        providers: [],
        defaultProviderId: '',
        defaultLayoutFamily: 'auto',
        defaultColorPalette: 'auto',
        includeImagesInLayout: true,
        requestTimeoutMs: 45000,
        articleLayoutsByPath: {
          'notes/demo.md': {
            layoutJson: {
              articleType: 'tutorial',
              stylePack: 'tech-green',
              blocks: [{ type: 'lead-quote', text: 'hello' }],
            },
          },
        },
      },
    });
    renderTab(plugin, 'ai');
    const clearButton = globalThis.__obsidianButtonRegistry.find((button) => button.text === '清空缓存');
    expect(clearButton).toBeDefined();
    expect(clearButton.destructive).toBe(true);

    const pending = clearButton.clickHandler();
    const modal = globalThis.__obsidianModalRegistry.at(-1);
    expect(modal.titleEl.textContent).toBe('清空 AI 编排缓存');
    const confirmButton = Array.from(modal.contentEl.querySelectorAll('button'))
      .find((button) => button.textContent === '清空');
    confirmButton.click();
    await pending;

    expect(plugin.settings.ai.articleLayoutsByPath).toEqual({});
    expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
  });

  it('falls back to setWarning when setDestructive is unavailable on older Obsidian buttons', () => {
    globalThis.__obsidianDisableSetDestructiveForButtons = true;
    renderTab(makePlugin({
      enableWatermark: true,
      avatarBase64: 'data:image/png;base64,ZmFrZQ==',
    }));

    const clearButton = globalThis.__obsidianButtonRegistry.find((button) => button.text === '清除');
    expect(clearButton).toBeDefined();
    expect(clearButton.destructive).toBeUndefined();
    expect(clearButton.warning).toBe(true);
  });

  it('renders the multi-platform tab core fields when bridge is enabled', () => {
    renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: '',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'untested', checkedAt: 0, platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    const names = globalThis.__obsidianSettingNamesRegistry;
    expect(names).toContain('启用浏览器插件发布');
    expect(names).toContain('本地服务端口');
    expect(names).toContain('连接令牌');
    expect(names).toContain('测试连接');
    expect(names).not.toContain('读取已选平台状态');
  });

  it('shows Pro identity in the multi-platform panel without adding a settings-tab badge', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'token',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connectedClients: [{ extensionInstanceId: 'pro-client', status: 'connected', license: { state: 'pro', observedAt: Date.now() } }],
      connection: { status: 'connected', checkedAt: Date.now(), platforms: [], capabilities: { proLicensed: true }, message: '' },
      recentTasks: [],
    } }));

    const tabBadge = tab.containerEl.querySelector('.apple-settings-tab-multi .wechat-pro-identity-badge');
    const panel = tab.containerEl.querySelector('.wechat-multiplatform-onboarding.is-pro');
    expect(tabBadge).toBeNull();
    expect(panel?.textContent).toContain('Pro 已激活');
    expect(panel?.textContent).toContain('不再受免费版每日平台数量限制');
  });

  it('does not treat stale cached Pro identity as active when browser publishing is disabled', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: false,
      port: 9527,
      token: 'token',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connectedClients: [],
      connection: { status: 'connected', checkedAt: Date.now(), platforms: [], capabilities: { proLicensed: true }, message: '' },
      recentTasks: [],
    } }));

    const panel = tab.containerEl.querySelector('.wechat-multiplatform-onboarding:not(.is-pro)');
    expect(panel?.textContent).not.toContain('上次连接时识别为 Pro');
    expect(panel?.textContent).toContain('免费版每天 3 个平台额度');
    expect(panel?.textContent).not.toContain('多平台发布已解锁');
    expect(panel?.textContent).not.toContain('不再受免费版每日平台数量限制');
  });

  it('renders cached (offline) Pro identity with a badge when the browser is disconnected but within the staleness window', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'token',
      supportedPlatforms: [],
      selectedPlatforms: [],
      // Disconnected client whose Pro snapshot is fresh (observedAt ~ now).
      connectedClients: [{ extensionInstanceId: 'pro-cached', status: 'disconnected', license: { state: 'pro', observedAt: Date.now() } }],
      connection: { status: 'untested', checkedAt: 0, platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));

    const panel = tab.containerEl.querySelector('.wechat-multiplatform-onboarding.is-pro');
    expect(panel?.textContent).toContain('Pro 身份已保留');
    expect(panel?.textContent).toContain('重新连接浏览器即可刷新状态');
    const badge = panel?.querySelector('.wechat-pro-identity-badge');
    expect(badge?.textContent).toBe('Pro');
  });

  it('keeps the cached Pro badge visible even when browser publishing is toggled off', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: false,
      port: 9527,
      token: 'token',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connectedClients: [{ extensionInstanceId: 'pro-cached', status: 'disconnected', license: { state: 'pro', observedAt: Date.now() } }],
      connection: { status: 'untested', checkedAt: 0, platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));

    const panel = tab.containerEl.querySelector('.wechat-multiplatform-onboarding.is-pro');
    expect(panel?.textContent).toContain('Pro 身份已保留');
    const badge = panel?.querySelector('.wechat-pro-identity-badge');
    expect(badge?.textContent).toBe('Pro');
  });

  it('formats failed connection status in settings without duplicate punctuation or repeated port/token hints', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'token',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connectedClients: [],
      connection: {
        status: 'failed',
        checkedAt: 123,
        platforms: [],
        capabilities: {},
        message: '尚未连接到浏览器插件。请确认已在正在运行的 Chromium 浏览器中安装插件，并检查地址、端口和连接令牌。',
      },
      recentTasks: [],
    } }));

    const statusBar = tab.containerEl.querySelector('.wechat-multiplatform-token-status');
    expect(statusBar?.textContent).not.toContain('。。');
    expect(statusBar?.textContent).not.toContain('请检查端口和令牌');
    expect(statusBar?.textContent).toContain('点击「测试连接」重试');
  });

  it('does not expose hidden fallback-only platforms in the settings picker', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'token',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'failed', checkedAt: 123, platforms: [], capabilities: {}, message: '浏览器插件连接失败' },
      recentTasks: [],
    } }));
    const platformIds = Array.from(tab.containerEl.querySelectorAll('.wechat-platform-chip input'))
      .map((input) => {
        if (!(input instanceof HTMLInputElement)) throw new Error('Expected a platform checkbox');
        return input.value;
      });

    expect(platformIds).not.toContain('wordpress');
    expect(platformIds).not.toContain('typecho');
    expect(platformIds).not.toContain('zip-download');
  });

  it('testing the bridge connection does not read or refresh platform auth state', async () => {
    const bridge = {
      start: vi.fn().mockResolvedValue({}),
      waitForConnection: vi.fn().mockResolvedValue(undefined),
      health: vi.fn().mockResolvedValue({ ok: true, tokenValid: true, capabilities: {} }),
      listSupportedPlatforms: vi.fn().mockResolvedValue([
        { id: 'zhihu', name: '知乎' },
        { id: 'juejin', name: '掘金' },
      ]),
      getAuthSnapshot: vi.fn().mockResolvedValue({ platforms: [], checkedAt: 0 }),
      checkAuth: vi.fn().mockResolvedValue([]),
      getStatus: vi.fn().mockResolvedValue({}),
    };
    const plugin = makePlugin({
      multiPlatformSync: {
        enabled: true,
        port: 9527,
        token: 'token',
        supportedPlatforms: [],
        selectedPlatforms: ['zhihu'],
        connection: {
          status: 'connected',
          checkedAt: 123,
          platforms: [
            { id: 'zhihu', name: '知乎', authKnown: true, authenticated: true, username: 'Lin' },
          ],
          capabilities: {},
          message: '',
        },
        recentTasks: [],
      },
    });
    plugin.getWechatSyncBridgeService = vi.fn(() => bridge);

    renderTab(plugin);
    const testButton = globalThis.__obsidianButtonRegistry.find((button) => button.text === '测试');
    expect(testButton).toBeDefined();

    await testButton.clickHandler();

    expect(bridge.health).toHaveBeenCalled();
    expect(bridge.listSupportedPlatforms).toHaveBeenCalled();
    expect(bridge.getAuthSnapshot).not.toHaveBeenCalled();
    expect(bridge.checkAuth).not.toHaveBeenCalled();
    expect(plugin.settings.multiPlatformSync.connection.platforms).toEqual([
      expect.objectContaining({ id: 'zhihu', authenticated: true, username: 'Lin' }),
    ]);
    expect(plugin.settings.multiPlatformSync.connection.message).toContain('未读取平台登录状态');
  });

  it('reads cached selected platform auth state without running a live auth check', async () => {
    const bridge = {
      start: vi.fn().mockResolvedValue({}),
      waitForConnection: vi.fn().mockResolvedValue(undefined),
      health: vi.fn().mockResolvedValue({ ok: true, tokenValid: true, capabilities: {} }),
      listSupportedPlatforms: vi.fn().mockResolvedValue([]),
      getAuthSnapshot: vi.fn().mockResolvedValue({
        checkedAt: 456,
        platforms: [
          { id: 'zhihu', name: '知乎', authKnown: true, authenticated: true, username: 'Lin' },
        ],
      }),
      checkAuth: vi.fn().mockResolvedValue([]),
      getStatus: vi.fn().mockResolvedValue({}),
    };
    const plugin = makePlugin({
      multiPlatformSync: {
        enabled: true,
        port: 9527,
        token: 'token',
        supportedPlatforms: [{ id: 'zhihu', name: '知乎' }],
        selectedPlatforms: ['zhihu'],
        connection: {
          status: 'connected',
          checkedAt: 123,
          platforms: [],
          capabilities: {},
          message: '',
        },
        recentTasks: [],
      },
    });
    plugin.getWechatSyncBridgeService = vi.fn(() => bridge);

    const tab = renderTab(plugin);
    const refreshButton = tab.containerEl.querySelector('.wechat-platform-wall-refresh-btn');
    expect(refreshButton).not.toBeNull();

    if (!(refreshButton instanceof HTMLElement)) throw new Error('Missing refresh button');
    await refreshButton.onclick(new MouseEvent('click'));

    expect(bridge.getAuthSnapshot).toHaveBeenCalledWith({
      platforms: ['zhihu'],
      maxAgeMs: 86400000,
      timeoutMs: 5000,
    });
    expect(bridge.checkAuth).not.toHaveBeenCalled();
    expect(plugin.settings.multiPlatformSync.connection.platforms).toEqual([
      expect.objectContaining({ id: 'zhihu', authenticated: true, username: 'Lin' }),
    ]);
    expect(plugin.settings.multiPlatformSync.connection.message).toContain('已读取所选平台的上次登录状态');
  });

  it('unified status bar shows 「连接失败」 and error message when connection.status is failed', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'abc',
      connectedClients: [],
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: {
        status: 'failed',
        checkedAt: Date.now(),
        platforms: [],
        capabilities: {},
        message: '连接令牌校验失败',
      },
      recentTasks: [],
    } }));

    const dot = tab.containerEl.querySelector('.wechat-multiplatform-token-status-dot');
    expect(dot).not.toBeNull();
    expect(dot.classList.contains('is-error')).toBe(true);
    expect(dot.textContent).toBe('连接失败');
    const body = tab.containerEl.querySelector('.wechat-bridge-status-body');
    expect(body.textContent).toContain('连接令牌校验失败');

    // Platform picker is hoisted to the top of the tab, so it must come before the unified bar.
    const unifiedBar = tab.containerEl.querySelector('.wechat-multiplatform-token-status');
    const picker = tab.containerEl.querySelector('.wechat-platform-picker');
    expect(picker).not.toBeNull();
    expect(unifiedBar.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('does not render the unified status bar or platform section when bridge is disabled', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: false,
      port: 9527,
      token: '',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'untested', checkedAt: 0, platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    expect(tab.containerEl.querySelector('.wechat-multiplatform-token-status')).toBeNull();
    expect(tab.containerEl.querySelector('.wechat-platform-picker')).toBeNull();
  });

  it('hides bridge-config fields and diagnostics when bridge is disabled', () => {
    renderTab(makePlugin({ multiPlatformSync: {
      enabled: false,
      port: 9527,
      token: '',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'untested', checkedAt: 0, platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    const names = globalThis.__obsidianSettingNamesRegistry;
    expect(names).toContain('启用浏览器插件发布');
    expect(names).not.toContain('本地服务端口');
    expect(names).not.toContain('测试连接');
    expect(names).not.toContain('读取已选平台状态');
  });

  // Sprint 1 §4.1 introduced three visible affordances; later cleanup
  // pruned two of them, leaving the user-facing surface as just the
  // token state badge:
  //   1. "兼容旧版浏览器插件（过渡）" — removed in Sprint 3 (hello is
  //      now the only auth path)
  //   2. "允许远程访问（高级）" — hidden post-Sprint-3 because普通用户
  //      用不上；底层 settings.allowRemote / bridge bind host / cache
  //      key 全部保留，可通过手动编辑 data.json 启用
  //   3. token state badge (未填 / 已填 / 已验证) — kept

  it('does not expose the advanced allowRemote / legacy-compat toggles to ordinary users', () => {
    renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'abc',
      allowRemote: false,
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'untested', checkedAt: 0, platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    const names = globalThis.__obsidianSettingNamesRegistry;
    expect(names).not.toContain('允许远程访问（高级）');
    expect(names).not.toContain('兼容旧版浏览器插件（过渡）');
  });

  it('renders the Sprint 1 §4.1 token-state badge in the "未填" state when token is empty', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: '',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'untested', checkedAt: 0, platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    const dot = tab.containerEl.querySelector('.wechat-multiplatform-token-status-dot');
    expect(dot).not.toBeNull();
    expect(dot.classList.contains('is-error')).toBe(true);
    expect(dot.textContent).toBe('未填写');
  });

  it('renders the Sprint 1 §4.1 token-state badge in the "已填" state when token is set but unverified', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'abc-xyz',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'untested', checkedAt: 0, platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    const dot = tab.containerEl.querySelector('.wechat-multiplatform-token-status-dot');
    expect(dot).not.toBeNull();
    expect(dot.classList.contains('is-unknown')).toBe(true);
    expect(dot.textContent).toBe('等待连接');
  });

  it('renders the Sprint 1 §4.1 token-state badge in the "已验证" state when bridge handshake succeeded', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'abc-xyz',
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'connected', checkedAt: Date.now(), platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    const dot = tab.containerEl.querySelector('.wechat-multiplatform-token-status-dot');
    expect(dot).not.toBeNull();
    expect(dot.classList.contains('is-ok')).toBe(true);
    expect(dot.textContent).toBe('已就绪');
  });

  it('§16 Phase 1: 无 connectedClients 且未测试时显示「等待连接」', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'abc',
      connectedClients: [],
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'untested', checkedAt: 0, platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    const dot = tab.containerEl.querySelector('.wechat-multiplatform-token-status-dot');
    expect(dot).not.toBeNull();
    expect(dot.classList.contains('is-unknown')).toBe(true);
    expect(dot.textContent).toBe('等待连接');
  });

  it('shows pending browser pairing and approves only after an explicit click', async () => {
    const pairClient = vi.fn(() => true);
    const dismissPendingClient = vi.fn(() => true);
    const plugin = makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'migration-token',
      connectedClients: [],
      pairedClients: [],
      pendingClients: [{
        extensionInstanceId: 'pending-profile',
        credentialHash: 'a'.repeat(64),
        browserName: 'comet',
        profileLabel: '写作号',
        extensionVersion: '0.2.9',
        reason: 'pairing_required',
      }],
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'failed', checkedAt: Date.now(), platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } });
    plugin.getWechatSyncBridgeService = vi.fn(() => ({ pairClient, dismissPendingClient }));
    const tab = renderTab(plugin);
    const panel = tab.containerEl.querySelector('.wechat-bridge-pairing-panel');
    expect(panel?.textContent).toContain('写作号');
    expect(pairClient).not.toHaveBeenCalled();
    const buttons = panel.querySelectorAll('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0].textContent).toBe('批准配对');
    expect(buttons[1].textContent).toBe('忽略');
    buttons[0].click();
    await Promise.resolve();
    expect(pairClient).toHaveBeenCalledWith('pending-profile');
  });

  it('dismisses pending browser pairing when 忽略 button is clicked', async () => {
    const dismissPendingClient = vi.fn(() => true);
    const plugin = makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'migration-token',
      connectedClients: [],
      pairedClients: [],
      pendingClients: [{
        extensionInstanceId: 'pending-profile',
        credentialHash: 'a'.repeat(64),
        browserName: 'comet',
        profileLabel: '写作号',
        extensionVersion: '0.2.9',
        reason: 'pairing_required',
      }],
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'failed', checkedAt: Date.now(), platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } });
    plugin.getWechatSyncBridgeService = vi.fn(() => ({ dismissPendingClient }));
    const tab = renderTab(plugin);
    const panel = tab.containerEl.querySelector('.wechat-bridge-pairing-panel');
    const dismissBtn = Array.from(panel.querySelectorAll('button')).find((b) => b.textContent === '忽略');
    expect(dismissBtn).toBeDefined();
    dismissBtn?.click();
    expect(dismissPendingClient).toHaveBeenCalledWith('pending-profile');
  });

  it('§16 Phase 1: 有 profileLabel 时显示 profileLabel（不再叠加 browserName）', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'abc',
      connectedClients: [{
        extensionInstanceId: 'test-instance-id-001',
        browserName: 'chrome',
        profileLabel: '主号',
        capabilities: {},
        extensionVersion: '1.1.4',
        status: 'connected',
        lastSeenAt: Date.now(),
        firstConnectedAt: Date.now() - 5000,
        lastConnectedAt: Date.now(),
      }],
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'connected', checkedAt: Date.now(), platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    const dot = tab.containerEl.querySelector('.wechat-multiplatform-token-status-dot');
    expect(dot).not.toBeNull();
    expect(dot.classList.contains('is-ok')).toBe(true);
    expect(dot.textContent).toBe('已就绪');
    const body = tab.containerEl.querySelector('.wechat-bridge-status-body');
    expect(body).not.toBeNull();
    expect(body.textContent).toContain('主号');
    // Plan B: profileLabel 存在时不再显示 'Chrome'
    expect(body.textContent).not.toContain('Chrome');
    expect(body.textContent).toContain('在线');
    expect(body.querySelector('.wechat-bridge-status-id')).toBeNull();
  });

  it('§16 Phase 1: 无 profileLabel 时降级显示 browserName', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'abc',
      connectedClients: [{
        extensionInstanceId: 'test-instance-id-002',
        browserName: 'chrome',
        profileLabel: '',
        capabilities: {},
        extensionVersion: '1.1.4',
        status: 'connected',
        lastSeenAt: Date.now(),
        firstConnectedAt: Date.now() - 5000,
        lastConnectedAt: Date.now(),
      }],
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'connected', checkedAt: Date.now(), platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    const body = tab.containerEl.querySelector('.wechat-bridge-status-body');
    expect(body).not.toBeNull();
    expect(body.textContent).toContain('Chrome');
  });

  it('当存在已配对浏览器时，测试连接按钮放置在移除按钮左侧，且底部不重复渲染独立的测试连接设置项', async () => {
    const bridge = {
      start: vi.fn().mockResolvedValue({}),
      waitForConnection: vi.fn().mockResolvedValue(undefined),
      health: vi.fn().mockResolvedValue({ ok: true, tokenValid: true, capabilities: {} }),
      listSupportedPlatforms: vi.fn().mockResolvedValue([]),
      getAuthSnapshot: vi.fn().mockResolvedValue({ platforms: [], checkedAt: 0 }),
      checkAuth: vi.fn().mockResolvedValue([]),
      getStatus: vi.fn().mockResolvedValue({}),
    };
    const plugin = makePlugin({
      multiPlatformSync: {
        enabled: true,
        port: 9527,
        token: 'abc',
        pairedClients: [{
          extensionInstanceId: 'paired-chrome',
          credentialHash: 'b'.repeat(64),
          browserName: 'chrome',
          profileLabel: '写作号',
        }],
        supportedPlatforms: [],
        selectedPlatforms: [],
        connection: { status: 'connected', checkedAt: Date.now(), platforms: [], capabilities: {}, message: '' },
        recentTasks: [],
      },
    });
    plugin.getWechatSyncBridgeService = vi.fn(() => bridge);
    const tab = renderTab(plugin);

    // 验证配对存在时，不渲染顶部冗余的独立连接状态栏
    expect(tab.containerEl.querySelector('.wechat-multiplatform-token-status')).toBeNull();

    // 验证配对卡片行内整合了浏览器信息与「已就绪」状态徽标
    const pairedPanel = tab.containerEl.querySelector('.wechat-bridge-paired-panel');
    expect(pairedPanel).not.toBeNull();
    const info = pairedPanel.querySelector('.wechat-bridge-paired-info');
    expect(info).not.toBeNull();
    expect(info.textContent).toContain('写作号');
    expect(info.textContent).toContain('已就绪');
    expect(info.textContent).toContain('在线');
    expect(info.querySelector('.wechat-multiplatform-token-status-dot.is-ok')).not.toBeNull();

    // 验证底部独立 Setting 不包含测试连接
    const names = globalThis.__obsidianSettingNamesRegistry;
    expect(names).not.toContain('测试连接');

    // 验证配对卡片内部操作区按顺序包含「测试连接」和「移除」
    const actionBtns = Array.from(pairedPanel.querySelectorAll('.wechat-bridge-pairing-actions button'));
    expect(actionBtns.map((b) => b.textContent)).toEqual(['测试连接', '移除']);

    // 点击测试连接能正常调用底层 bridge 逻辑
    if (!(actionBtns[0] instanceof HTMLButtonElement)) throw new Error('Missing connection button');
    await actionBtns[0].onclick(new MouseEvent('click'));
    expect(bridge.health).toHaveBeenCalled();
  });

  it('当存在已配对浏览器但连接失败时，保留顶部独立错误状态栏并显示连接失败徽标', () => {
    const tab = renderTab(makePlugin({
      multiPlatformSync: {
        enabled: true,
        port: 9527,
        token: 'abc',
        pairedClients: [{
          extensionInstanceId: 'paired-chrome',
          credentialHash: 'b'.repeat(64),
          browserName: 'chrome',
          profileLabel: '写作号',
        }],
        supportedPlatforms: [],
        selectedPlatforms: [],
        connection: { status: 'failed', checkedAt: Date.now(), platforms: [], capabilities: {}, message: '端口被占用' },
        recentTasks: [],
      },
    }));

    // 失败时必须渲染顶部错误状态栏以供排查诊断
    const dot = tab.containerEl.querySelector('.wechat-multiplatform-token-status .wechat-multiplatform-token-status-dot');
    expect(dot).not.toBeNull();
    expect(dot.textContent).toBe('连接失败');
    expect(dot.classList.contains('is-error')).toBe(true);
    expect(tab.containerEl.querySelector('.wechat-bridge-status-body').textContent).toContain('端口被占用');

    // 配对行内徽标也呈现「连接失败」
    const pairedPanel = tab.containerEl.querySelector('.wechat-bridge-paired-panel');
    const rowDot = pairedPanel.querySelector('.wechat-multiplatform-token-status-dot');
    expect(rowDot.textContent).toBe('连接失败');
    expect(rowDot.classList.contains('is-error')).toBe(true);
  });

  it('§18.7 Plan B: chrome / chromium 走通用 icon（不撒谎为某个特定 fork）', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'abc',
      connectedClients: [{
        extensionInstanceId: 'test-chromium',
        browserName: 'chrome',
        profileLabel: '',
        capabilities: {},
        extensionVersion: '1.1.4',
        status: 'connected',
        lastSeenAt: Date.now(),
        firstConnectedAt: Date.now() - 5000,
        lastConnectedAt: Date.now(),
      }],
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'connected', checkedAt: Date.now(), platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    const body = tab.containerEl.querySelector('.wechat-bridge-status-body');
    expect(body.querySelector('.wechat-bridge-browser-icon')).toBeNull();         // no SVG
    expect(body.querySelector('.wechat-bridge-browser-icon-generic')).not.toBeNull(); // generic span
  });

  it('§18.7 Plan B: opt-in 浏览器（如 edge）保留各自品牌 SVG', () => {
    const tab = renderTab(makePlugin({ multiPlatformSync: {
      enabled: true,
      port: 9527,
      token: 'abc',
      connectedClients: [{
        extensionInstanceId: 'test-edge',
        browserName: 'edge',
        profileLabel: '',
        capabilities: {},
        extensionVersion: '1.1.4',
        status: 'connected',
        lastSeenAt: Date.now(),
        firstConnectedAt: Date.now() - 5000,
        lastConnectedAt: Date.now(),
      }],
      supportedPlatforms: [],
      selectedPlatforms: [],
      connection: { status: 'connected', checkedAt: Date.now(), platforms: [], capabilities: {}, message: '' },
      recentTasks: [],
    } }));
    const body = tab.containerEl.querySelector('.wechat-bridge-status-body');
    expect(body.querySelector('.wechat-bridge-browser-icon')).not.toBeNull();
  });
});

// 回归守卫（2026-09-19，方向反转）：图片卡片的全部配置收敛在转换器侧边栏面板
// （「排版 Token / 封面设置」），全局偏好设置**不再**提供「卡片」页签。
// 页签若被重新加回，会出现两处入口、默认值写入路径分叉——这里锁死它不该存在。
describe('设置页不提供卡片页签（回归守卫）', () => {
  beforeEach(() => {
    globalThis.__obsidianSettingNamesRegistry = [];
    globalThis.__obsidianButtonRegistry = [];
  });

  it('页签列表不含「卡片」，卡片全局表单不再渲染', () => {
    const plugin = makePlugin();
    const tab = renderTab(plugin, 'wechat');

    const labels = Array.from(tab.containerEl.querySelectorAll('.apple-settings-tab'))
      .map((el) => el.textContent);
    expect(labels).toEqual(expect.arrayContaining(['微信', '飞书', 'AI/第三方服务', '关于']));
    expect(labels).not.toContain('卡片');

    // 只属于卡片页签的表单名不得再出现在设置页（侧栏才是它们的入口）
    expect(globalThis.__obsidianSettingNamesRegistry).not.toContain('默认主题');
    expect(globalThis.__obsidianSettingNamesRegistry).not.toContain('默认导出目录');
  });

  it('历史遗留的 "card" 活跃页签回落微信，不停在空白内容区', () => {
    const plugin = makePlugin();
    const tab = new AppleStyleSettingTab(plugin.app, plugin);
    tab._activeSettingsTab = 'card';
    tab.containerEl = createObsidianLikeElement('div');
    tab.renderSettingsContent();
    expect(tab._activeSettingsTab).toBe('wechat');
  });
});
