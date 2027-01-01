/*
## 核心功能

实现插件设置页中的 settings tab shell 配置界面能力。

## 输入

接收插件设置、SettingTab 生命周期、用户表单输入和账号/平台配置状态。

## 输出

输出 `settingsTabShellMethods`，用于渲染设置项、保存配置或打开辅助 modal。

## 定位

位于 views/settings/，负责设置 UI 层；设置归一化交给 services/plugin-settings.js。

## 依赖

关键依赖：`../apple-style-view-shared.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 views/settings 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import {
  GITHUB_REPOSITORY_URL,
  MULTI_PLATFORM_TAB_LABEL,
  attachIcon,
  obsidianApi,
  renderAboutSettingsTab,
  renderAiSettingsTab,
  renderFeishuSettingsTab,
  renderMultiPlatformSettingsTab,
} from '../apple-style-view-shared.js';

/**
 * Resolve the settings pane's effective (opaque) background color.
 * Themes may leave `.vertical-tab-content` itself transparent and paint the
 * real pane color on an outer modal element, so a plain CSS `inherit` (or a
 * hardcoded token) can end up transparent or mismatched. Walking up to the
 * first opaque computed background always matches what the user actually
 * sees behind the settings content.
 * @param {ObsidianElementLike} el
 * @returns {string} a CSS color, or '' when no opaque ancestor was found
 */
function resolveSettingsPaneBackground(el) {
  const win = /** @type {{ getComputedStyle?: (el: Element) => CSSStyleDeclaration } | null | undefined} */ (
    /** @type {{ ownerDocument?: { defaultView?: unknown } } | null | undefined} */ (el)?.ownerDocument?.defaultView
  );
  if (!win || typeof win.getComputedStyle !== 'function') return '';
  let node = /** @type {Element | null} */ (/** @type {unknown} */ (el));
  while (node && node.nodeType === 1) {
    const bg = win.getComputedStyle(node).backgroundColor;
    // Skip fully transparent values (keyword or zero-alpha rgba).
    if (bg && bg !== 'transparent' && !/^rgba\([^)]*,\s*0\s*\)$/.test(bg)) {
      return bg;
    }
    node = node.parentElement;
  }
  return '';
}

/**
 * Read the settings pane's actual top padding so the sticky shell covers the
 * complete scrollport edge. Obsidian 1.13.4 increased this padding from 32px
 * to 48px, which otherwise leaves scrolled settings visible above the banner.
 * A 0px reading means the pane's styles or layout are not ready yet (for
 * example, Obsidian 1.15+ creates settings in a fresh popout window and may
 * restore the plugin tab before its stylesheet is applied). Treat that as
 * unmeasurable rather than baking `-0px` into the sticky header.
 * @param {ObsidianElementLike} el
 * @returns {string} resolved pixel value, or '' when it cannot be measured
 */
function resolveSettingsPaneTopPadding(el) {
  const win = /** @type {{ getComputedStyle?: (el: Element) => CSSStyleDeclaration } | null | undefined} */ (
    /** @type {{ ownerDocument?: { defaultView?: unknown } } | null | undefined} */ (el)?.ownerDocument?.defaultView
  );
  if (!win || typeof win.getComputedStyle !== 'function') return '';
  const value = Number.parseFloat(win.getComputedStyle(/** @type {Element} */ (el)).paddingTop);
  return Number.isFinite(value) && value > 0 ? `${value}px` : '';
}

/**
 * Apply the sticky shell's sticky `top` offset and opaque background from the
 * current pane metrics. Only `top` is offset (never `marginTop`) because the
 * non-sticky GitHub star banner sits immediately above the shell in normal
 * flow; a negative `marginTop` would pull the tab bar underneath that banner.
 * Measurements can be unavailable during the first render of a new settings
 * window, so each value is only written when valid.
 * @param {ObsidianElementLike} containerEl
 * @param {ObsidianElementLike} stickyHeader
 */
function applyStickyHeaderChrome(containerEl, stickyHeader) {
  if (!containerEl || !stickyHeader) return;
  const paneTopPadding = resolveSettingsPaneTopPadding(containerEl);
  if (paneTopPadding) {
    const offset = `-${paneTopPadding}`;
    if (stickyHeader.style.top !== offset) {
      stickyHeader.setCssStyles({
        top: offset,
      });
    }
  }
  // Repaint the pane's real background on the pinned layer so scrolled
  // content can never shine through, whatever the active theme uses.
  const paneBackground = resolveSettingsPaneBackground(containerEl);
  if (paneBackground && stickyHeader.style.backgroundColor !== paneBackground) {
    stickyHeader.setCssStyles({ backgroundColor: paneBackground });
  }
}

/**
 * Reconcile the sticky shell once the next frame has real style/layout data.
 * Skips stale headers that were already replaced by a newer render.
 * @param {ObsidianElementLike} containerEl
 * @param {ObsidianElementLike} stickyHeader
 */
function scheduleStickyHeaderChromeSync(containerEl, stickyHeader) {
  if (!containerEl || !stickyHeader) return;
  const win = /** @type {{ requestAnimationFrame?: (callback: () => void) => unknown, setTimeout?: (callback: () => void, delay?: number) => unknown } | null | undefined} */ (
    /** @type {{ ownerDocument?: { defaultView?: unknown } } | null | undefined} */ (containerEl)?.ownerDocument?.defaultView
  );
  const sync = () => {
    if (!containerEl.contains(stickyHeader)) return;
    applyStickyHeaderChrome(containerEl, stickyHeader);
  };
  if (win && typeof win.requestAnimationFrame === 'function') {
    win.requestAnimationFrame(sync);
    return;
  }
  if (win && typeof win.setTimeout === 'function') {
    win.setTimeout(sync, 0);
    return;
  }
  sync();
}

/** @type {SettingsTabShellMethodsContract & ThisType<AppleStyleSettingTabContract>} */
const settingsTabShellMethods = {
  /**
   * @param {ObsidianElementLike} containerEl
   */
  renderGitHubStarBanner(containerEl) {
    const banner = containerEl.createDiv({ cls: 'apple-settings-github-banner' });
    const iconWrap = banner.createDiv({ cls: 'apple-settings-github-icon' });
    attachIcon(iconWrap, 'star', 'Star');

    banner.createEl('p', {
      text: '觉得好用？在 GitHub 点个 Star，帮更多创作者发现它。',
      cls: 'apple-settings-github-desc',
    });

    const starButton = banner.createEl('button', {
      text: 'Star on GitHub',
      cls: 'apple-settings-github-button',
    });
    starButton.onclick = () => {
      const openExternalUrl = this.plugin.openExternalUrl;
      if (typeof openExternalUrl === 'function') {
        openExternalUrl.call(this.plugin, GITHUB_REPOSITORY_URL);
      }
    };
  },

  /**
   * @param {ObsidianElementLike} containerEl
   * @param {string} description
   */
  renderSettingsTabIntro(containerEl, description) {
    const intro = containerEl.createDiv({ cls: 'apple-settings-tab-intro' });
    intro.createEl('p', { text: description, cls: 'apple-settings-tab-intro-desc' });
  },

  renderSettingsContent() {
    const { containerEl } = this;
    const previousScrollTop = Number(containerEl.scrollTop) || 0;
    containerEl.empty();

    // Quiet non-sticky Star strip scrolls away with the pane so only the tab
    // bar remains pinned while users work inside settings.
    this.renderGitHubStarBanner(containerEl);

    // Sticky shell: keep the tab bar (and safe-mode banner if active) pinned
    // while the settings body scrolls underneath.
    const stickyHeader = containerEl.createDiv({ cls: 'apple-settings-sticky-header' });
    applyStickyHeaderChrome(containerEl, stickyHeader);
    scheduleStickyHeaderChromeSync(containerEl, stickyHeader);

    if (this.plugin?._settingsSafeMode) {
      const safeBanner = stickyHeader.createDiv({ cls: 'owc-settings-safe-mode-banner' });
      safeBanner.setCssStyles({
        backgroundColor: 'var(--background-modifier-error)',
        color: 'var(--text-on-accent)',
        padding: '10px 14px',
        borderRadius: '6px',
        marginBottom: '10px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        fontSize: '13px',
      });
      const safeContent = safeBanner.createSpan({ cls: 'owc-settings-safe-mode-content' });
      safeContent.setCssStyles({
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
      });
      const iconSpan = safeContent.createSpan();
      attachIcon(iconSpan, 'triangle-alert');
      safeContent.createSpan({
        text: '当前处于配置只读保护模式（已拦截写入以防账号凭据丢失）。',
      });
      const restoreBtn = safeBanner.createEl('button', {
        text: '从 .bak 恢复配置',
      });
      restoreBtn.onclick = async () => {
        /* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- reason: dynamic plugin method invocation */
        const plugin = /** @type {any} */ (this.plugin);
        if (typeof plugin?.restoreFromBackup === 'function') {
          const res = await plugin.restoreFromBackup();
          if (res && res.success) {
            this.display();
          }
        }
        /* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- reason: close the scoped disable block above */
      };
    }

    const tabBar = stickyHeader.createDiv({ cls: 'apple-settings-tabs' });
    const wechatTab = tabBar.createDiv({ cls: 'apple-settings-tab active', text: '微信' });
    const multiTab = tabBar.createDiv({ cls: 'apple-settings-tab apple-settings-tab-multi' });
    multiTab.createSpan({ text: MULTI_PLATFORM_TAB_LABEL, cls: 'apple-settings-tab-label' });
    const feishuTab = tabBar.createDiv({ cls: 'apple-settings-tab', text: '飞书' });
    const aiTab = tabBar.createDiv({ cls: 'apple-settings-tab', text: 'AI/第三方服务' });
    const aboutTab = tabBar.createDiv({ cls: 'apple-settings-tab', text: '关于' });

    const wechatContent = containerEl.createDiv({ cls: 'apple-settings-tab-content' });
    const multiContent = containerEl.createDiv({ cls: 'apple-settings-tab-content' });
    multiContent.setCssStyles({ display: 'none' });
    const feishuContent = containerEl.createDiv({ cls: 'apple-settings-tab-content' });
    feishuContent.setCssStyles({ display: 'none' });
    const aiContent = containerEl.createDiv({ cls: 'apple-settings-tab-content' });
    aiContent.setCssStyles({ display: 'none' });
    const aboutContent = containerEl.createDiv({ cls: 'apple-settings-tab-content' });
    aboutContent.setCssStyles({ display: 'none' });

    /**
     * 设置页签定义（key 与 _activeSettingsTab 持久化值一致）。
     * 卡片设置不在此处：图片卡片的全部配置收敛在转换器侧边栏面板
     * （侧栏「排版 Token / 封面设置」），全局偏好设置不重复提供表单。
     * @typedef {{ tab: ObsidianElementLike, content: ObsidianElementLike, key: 'wechat'|'multi'|'feishu'|'ai'|'about' }} SettingsTabDef
     */

    /** @type {SettingsTabDef[]} */
    const tabDefs = [
      { tab: wechatTab, content: wechatContent, key: 'wechat' },
      { tab: multiTab, content: multiContent, key: 'multi' },
      { tab: feishuTab, content: feishuContent, key: 'feishu' },
      { tab: aiTab, content: aiContent, key: 'ai' },
      { tab: aboutTab, content: aboutContent, key: 'about' },
    ];
    const activateTab = (/** @type {SettingsTabDef} */ def) => {
      for (const item of tabDefs) {
        item.tab.toggleClass('active', item.tab === def.tab);
        item.content.setCssStyles({ display: item.tab === def.tab ? '' : 'none' });
      }
      this._activeSettingsTab = def.key;
      if (def.key === 'feishu') renderFeishuSettingsTab(this, feishuContent, { obsidianApi });
      if (def.key === 'ai') renderAiSettingsTab(this, aiContent, { obsidianApi });
      if (def.key === 'about') renderAboutSettingsTab(this, aboutContent);
    };
    for (const def of tabDefs) {
      def.tab.onclick = () => activateTab(def);
    }

    // 已摘除的页签 key（如卡片页签移除前遗留的 'card'）回落微信，避免停在空白内容区
    const initialDef = tabDefs.find((def) => def.key === this._activeSettingsTab);
    if (!initialDef) this._activeSettingsTab = 'wechat';
    if (initialDef && initialDef.key !== 'wechat') {
      activateTab(initialDef);
    }

    this.renderWechatSettingsTab(wechatContent);
    renderMultiPlatformSettingsTab(this, multiContent, { obsidianApi });
    containerEl.scrollTop = previousScrollTop;
  },
};

export { settingsTabShellMethods };
