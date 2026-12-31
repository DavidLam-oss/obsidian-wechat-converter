/*
## 核心功能

管理微信设置和默认公众号，切换默认账号时撤销原公众号的本机授权。

## 输入

接收插件设置、SettingTab 生命周期、用户表单输入和账号/平台配置状态。

## 输出

输出 `wechatSettingsMethods`，用于渲染设置项、保存配置或打开辅助 modal。

## 定位

位于 views/settings/，负责设置 UI 层；设置归一化交给 services/plugin-settings.js。

## 依赖

关键依赖：`../apple-style-view-shared.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 views/settings 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import {
  Setting,
  Notice,
  getActiveDocumentCompat,
  refreshSettingTabCompat,
  setDestructiveButtonCompat,
  MAX_ACCOUNTS,
  WechatAPI,
  toReadableError,
  attachIcon,
  APPLE_STYLE_VIEW,
  fetchCurrentPublicIp,
  writeClipboardText,
} from '../apple-style-view-shared.js';
import { renderSectionHeader } from './platform-wall.js';
import { resolveCustomCssSource } from '../../services/custom-css-source.js';
import { compileCustomCss } from '../../services/custom-css-compiler.js';

const WECHAT_ACCOUNT_SETUP_GUIDE_URL =
  'https://xiaoweibox.top/obsidian-publisher/guide?utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=wechat-api-guide#wechat-api';
const CUSTOM_CSS_GUIDE_URL =
  'https://xiaoweibox.top/obsidian-publisher/guide/custom-css?utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=custom-css-guide';

/**
 * Obsidian 1.13.4 may stringify a DocumentFragment passed to Setting.setDesc()
 * as "[object DocumentFragment]". Build rich descriptions directly inside the
 * public descEl instead, while keeping a plain-text fallback for older mocks or
 * incomplete runtimes.
 *
 * @param {{ descEl?: HTMLElement, setDesc: (description: string) => unknown }} setting
 * @param {Document | null} activeDocument
 * @param {string} text
 * @param {string} linkText
 * @param {string} href
 * @param {() => void} openLink
 * @returns {void}
 */
function setMutedGuideDescription(setting, activeDocument, text, linkText, href, openLink) {
  const fallbackText = `${text} ${linkText}`;
  const description = setting?.descEl;
  if (!activeDocument || !description) {
    setting.setDesc(fallbackText);
    return;
  }

  description.replaceChildren(activeDocument.createTextNode(`${text} `));
  const link = activeDocument.createElement('a');
  link.textContent = linkText;
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.className = 'apple-settings-guide-link';
  link.addEventListener('click', (event) => {
    event.preventDefault();
    openLink();
  });
  description.append(link);
}

/**
 * 渲染「图片水印」开关及开启后展开的头像配置项。
 * @param {AppleStyleSettingTabContract} tab
 * @param {ObsidianElementLike} containerEl
 */
function renderWatermarkSetting(tab, containerEl) {
  const enabled = !!tab.plugin.settings.enableWatermark;
  new Setting(containerEl)
    .setName('启用图片水印')
    .setDesc('在每张图片上方显示头像水印（需重启插件面板生效）。')
    .addToggle(toggle => toggle
      .setValue(enabled)
      .onChange(async (value) => {
        tab.plugin.settings.enableWatermark = value;
        await tab.plugin.saveSettings();
        new Notice('设置已保存，请关闭并重新打开发布助手面板以生效');
        refreshSettingTabCompat(tab);
      }));

  if (!enabled) return;

  const uploadSetting = new Setting(containerEl)
    .setName('上传本地头像')
    .setDesc(tab.plugin.settings.avatarBase64 ? '已上传本地头像（优先使用）' : '转为 Base64 存储，限制小于 100KB。');

  uploadSetting.addButton(button => button
    .setButtonText(tab.plugin.settings.avatarBase64 ? '重新上传' : '选择图片')
    .onClick(() => {
      const activeDocument = getActiveDocumentCompat();
      if (!activeDocument) return;
      const input = activeDocument.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.onchange = async (e) => {
        const target = e.target instanceof HTMLInputElement ? e.target : null;
        const file = target?.files?.[0] || null;
        if (!file) return;

        if (file.size > 100 * 1024) {
          new Notice('图片太大，请选择小于 100KB 的图片');
          return;
        }

        const reader = new FileReader();
        reader.onload = async (event) => {
          const result = event.target?.result;
          tab.plugin.settings.avatarBase64 = typeof result === 'string' ? result : '';
          await tab.plugin.saveSettings();
          new Notice('头像已上传');
          refreshSettingTabCompat(tab);
        };
        reader.readAsDataURL(file);
      };
      input.click();
    }));

  if (tab.plugin.settings.avatarBase64) {
    uploadSetting.addButton((button) => {
      const clearButton = setDestructiveButtonCompat(button.setButtonText('清除'));
      clearButton.onClick(async () => {
        tab.plugin.settings.avatarBase64 = '';
        await tab.plugin.saveSettings();
        new Notice('已清除本地头像');
        refreshSettingTabCompat(tab);
      });
    });
  }

  new Setting(containerEl)
    .setName('头像 URL（备用）')
    .setDesc('如未上传本地头像，将使用此 URL。')
    .addText(text => text
      .setPlaceholder('https://example.com/avatar.jpg')
      .setValue(tab.plugin.settings.avatarUrl)
      .onChange(async (value) => {
        tab.plugin.settings.avatarUrl = value;
        await tab.plugin.saveSettings();
      }));
}

/**
 * 渲染「高级设置 - 同步后清理资源」平级小区块。
 * @param {AppleStyleSettingTabContract} tab
 * @param {ObsidianElementLike} containerEl
 */
function renderCleanupSubSection(tab, containerEl) {
  containerEl.createEl('div', {
    text: '同步后清理资源',
    cls: 'wechat-settings-subhead is-first',
  });

  const enabled = !!tab.plugin.settings.cleanupAfterSync;
  new Setting(containerEl)
    .setName('发送成功后自动清理资源')
    .setDesc('默认关闭。开启后，草稿创建成功时会删除下方配置的目录。')
    .addToggle(toggle => toggle
      .setValue(enabled)
      .onChange(async (value) => {
        tab.plugin.settings.cleanupAfterSync = value;
        await tab.plugin.saveSettings();
        refreshSettingTabCompat(tab);
      }));

  if (!enabled) return;

  let hasWarnedAbsoluteCleanupPath = false;
  new Setting(containerEl)
    .setName('清理目录')
    .setDesc('填写 vault 内相对路径，支持 {{note}} 占位符，例如 published/{{note}}_img。')
    .addText(text => text
      .setPlaceholder('published/{{note}}_img')
      .setValue(tab.plugin.settings.cleanupDirTemplate || '')
      .onChange(async (value) => {
        if (tab.isAbsolutePathLike(value)) {
          if (!hasWarnedAbsoluteCleanupPath) {
            new Notice('清理目录请填写 vault 内相对路径，不要使用绝对路径（如 /Users/... 或 C:\\...）');
            hasWarnedAbsoluteCleanupPath = true;
          }
        } else {
          hasWarnedAbsoluteCleanupPath = false;
        }

        const normalized = tab.normalizeVaultPath(value);
        tab.plugin.settings.cleanupDirTemplate = normalized;
        await tab.plugin.saveSettings();
      }));

  new Setting(containerEl)
    .setName('使用系统回收站')
    .setDesc('开启时优先移入系统回收站；关闭时直接从 vault 删除。')
    .addToggle(toggle => toggle
      .setValue(tab.plugin.settings.cleanupUseSystemTrash !== false)
      .onChange(async (value) => {
        tab.plugin.settings.cleanupUseSystemTrash = value;
        await tab.plugin.saveSettings();
      }));
}

/**
 * 渲染「自定义 CSS」状态描述。
 * @param {AppleStylePluginLike} plugin
 * @returns {Promise<string>}
 */
async function describeCustomCssStatus(plugin) {
  const source = await resolveCustomCssSource(plugin);
  const sourceFatal = source.diagnostics.find((item) => item.severity === 'fatal');
  const compiled = sourceFatal
    ? null
    : compileCustomCss(source.cssText, { sourceIdentity: source.identity });
  const fatal = sourceFatal || compiled?.diagnostics.find((item) => item.severity === 'fatal');
  const converterView = /** @type {{ customCssStatus?: AppleStyleViewContract['customCssStatus'] } | null} */ (
    plugin.getConverterView?.() || null
  );
  const viewStatus = converterView?.customCssStatus;

  if (fatal) {
    const location = fatal.line ? `第 ${fatal.line} 行附近` : '当前 CSS';
    const fallback = viewStatus?.usingLastValid ? '，当前继续使用上一次有效样式' : '，当前继续使用基础主题';
    return `${location}存在语法问题${fallback}`;
  }

  const sourceWarning = source.diagnostics.find((item) => item.severity === 'warning');
  if (sourceWarning) return sourceWarning.message;
  if (!source.cssText.trim()) return '尚未填写 CSS';
  if (viewStatus?.state === 'ai-skipped') return '当前为 AI 编排，自定义 CSS 不会应用';

  const sourceLabel = source.kind === 'note'
    ? `当前使用 ${source.path}`
    : '当前使用设置中的 CSS';
  if (viewStatus?.sourceIdentity === source.identity && viewStatus.state === 'unmatched') {
    return `${sourceLabel}；CSS 有效，但当前文章没有匹配到对应内容`;
  }

  const blockedCount = compiled?.diagnostics.filter((item) => item.severity === 'blocked').length || 0;
  if (blockedCount > 0) return `${sourceLabel}；已忽略 ${blockedCount} 项不支持或不安全的规则`;
  return `${sourceLabel}，预览会自动更新`;
}

/** @type {WechatSettingsMethodsContract & ThisType<AppleStyleSettingTabContract>} */
const wechatSettingsMethods = {
  /**
   * @param {ObsidianElementLike} containerEl
   */
  renderWechatSettingsTab(containerEl) {
    this.renderSettingsTabIntro(
      containerEl,
      '管理公众号账号、文章外观与同步高级选项。'
    );

    // 1. 微信公众号账号（核心高频任务，置于首屏）
    renderSectionHeader(containerEl, 'users', '微信公众号账号');
    const accountDesc = containerEl.createDiv({ cls: 'apple-settings-about-section-desc' });
    accountDesc.createSpan({ text: '添加用于同步草稿的公众号 AppID 和 AppSecret，首次配置请先完成 IP 白名单。 ' });
    const guideLink = accountDesc.createEl('a', {
      text: '查看图文指南 →',
      href: WECHAT_ACCOUNT_SETUP_GUIDE_URL,
      cls: 'apple-settings-guide-link',
    });
    guideLink.onclick = (e) => {
      e.preventDefault();
      this.plugin.openExternalUrl(WECHAT_ACCOUNT_SETUP_GUIDE_URL);
    };

    // 账号列表
    const accounts = this.plugin.settings.wechatAccounts || [];
    const defaultId = this.plugin.settings.defaultAccountId;

    if (accounts.length === 0) {
      containerEl.createEl('p', {
        text: '暂无账号，请点击下方按钮添加',
        cls: 'setting-item-description wechat-settings-empty-tip',
      });
    } else {
      const listContainer = containerEl.createDiv({ cls: 'wechat-account-list' });

      for (const account of accounts) {
        const isDefault = account.id === defaultId;
        const card = listContainer.createDiv({ cls: 'wechat-account-card' });

        // 账号信息
        const info = card.createDiv({ cls: 'wechat-account-info' });
        const nameRow = info.createDiv({ cls: 'wechat-account-name-row' });
        nameRow.createSpan({ text: account.name, cls: 'wechat-account-name' });
        if (isDefault) {
          nameRow.createSpan({ text: '默认', cls: 'wechat-account-badge' });
        }
        info.createDiv({
          text: `AppID: ${account.appId.substring(0, 8)}...`,
          cls: 'wechat-account-appid'
        });

        // 操作按钮
        const actions = card.createDiv({ cls: 'wechat-account-actions' });

        if (!isDefault) {
          const defaultBtn = actions.createEl('button', { text: '设为默认', cls: 'wechat-btn-small' });
          defaultBtn.onclick = async () => {
            await this.plugin.saveSettings({ ...this.plugin.settings, defaultAccountId: account.id,
              agentDraftAccountId: '', agentDraftAppId: '' });
            refreshSettingTabCompat(this);
          };
        }

        const editBtn = actions.createEl('button', { text: '编辑', cls: 'wechat-btn-small' });
        editBtn.onclick = () => this.showEditAccountModal(account);

        const testBtn = actions.createEl('button', { text: '测试', cls: 'wechat-btn-small wechat-btn-test' });
        testBtn.onclick = async () => {
          testBtn.disabled = true;
          testBtn.textContent = '测试中...';
          try {
            const api = new WechatAPI(account.appId, account.appSecret, this.plugin.settings.proxyUrl, this.plugin.settings.clientId);
            await api.getAccessToken();
            new Notice(`${account.name} 连接成功！`);
          } catch (err) {
            new Notice(`${account.name} 连接失败: ${toReadableError(err).message}`);
          }
          testBtn.disabled = false;
          testBtn.textContent = '测试';
        };

        const deleteBtn = actions.createEl('button', { text: '删除', cls: 'wechat-btn-small wechat-btn-danger' });
        deleteBtn.onclick = async () => {
          const confirmed = await this.confirmDestructiveAction({
            title: '删除公众号账号',
            message: `确定要删除账号 "${account.name}" 吗？`,
            confirmText: '删除',
          });
          if (!confirmed) return;
          /* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- reason: dynamic plugin invocation for account deletion API with backward compatibility fallback */
          let res;
          if (typeof (/** @type {any} */ (this.plugin)).deleteWechatAccount === "function") {
            res = await (/** @type {any} */ (this.plugin)).deleteWechatAccount(account.id);
          } else {
            this.plugin.settings.wechatAccounts = accounts.filter((a) => a.id !== account.id);
            if (account.id === defaultId && this.plugin.settings.wechatAccounts.length > 0) {
              this.plugin.settings.defaultAccountId = this.plugin.settings.wechatAccounts[0].id;
            } else if (this.plugin.settings.wechatAccounts.length === 0) {
              this.plugin.settings.defaultAccountId = '';
            }
            res = await this.plugin.saveSettings();
          }
          if (!res || res.success === false) return;
          /* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- reason: close the scoped disable block above */
          refreshSettingTabCompat(this);
        };
      }
    }

    // 添加账号按钮
    const addBtnContainer = containerEl.createDiv({ cls: 'wechat-add-account-container' });
    if (accounts.length < MAX_ACCOUNTS) {
      const addBtn = addBtnContainer.createEl('button', {
        text: '+ 添加账号',
        cls: 'wechat-btn-add'
      });
      addBtn.onclick = () => this.showEditAccountModal(null);
    } else {
      addBtnContainer.createEl('p', {
        text: `已达到最大账号数量 (${MAX_ACCOUNTS})`,
        cls: 'setting-item-description wechat-settings-max-tip',
      });
    }

    // IP 白名单与 API 代理（强关联，紧跟账号区）
    const ipSetting = new Setting(containerEl)
      .setClass('wechat-ip-lookup-setting')
      .setName('微信接口白名单 IP')
      .setDesc('检测当前网络公网出口 IPv4 地址并自动复制，用于在微信公众平台配置 IP 白名单。')
      .addButton((btn) => {
        btn.setButtonText('查询当前公网 IP');
        btn.setClass('wechat-btn-small');
        btn.onClick(async () => {
          btn.setDisabled(true);
          btn.setButtonText('正在查询...');
          try {
            const ip = await fetchCurrentPublicIp();
            const copied = await writeClipboardText(ip);
            btn.setButtonText(`${ip} (点击复制)`);
            ipSetting.setDesc(`当前出口 IP: ${ip}（已自动复制）。若切换了网络，可再次点击重新检测并复制。`);
            new Notice(
              copied
                ? `当前公网 IP: ${ip}（已自动复制到剪贴板），请在微信公众平台「基本配置 - IP 白名单」中添加`
                : `当前公网 IP: ${ip}，请在微信公众平台「基本配置 - IP 白名单」中添加`,
              8000
            );
          } catch (err) {
            btn.setButtonText('查询失败，重试');
            new Notice(`查询公网 IP 失败: ${toReadableError(err).message}`, 6000);
          } finally {
            btn.setDisabled(false);
          }
        });
      });

    let hasWarnedInsecureProxy = false;
    new Setting(containerEl)
      .setName('API 代理地址')
      .setDesc('换网络或开热点就同步失败？填入代理地址后，无需反复去微信后台改 IP 白名单。')
      .addText(text => {
        text
          .setPlaceholder('https://your-proxy.workers.dev')
          .setValue(this.plugin.settings.proxyUrl || '')
          .onChange(async (value) => {
            const trimmedValue = value.trim();
            if (trimmedValue && !trimmedValue.toLowerCase().startsWith('https://')) {
              if (!hasWarnedInsecureProxy) {
                new Notice('安全风险：代理地址必须使用 HTTPS 以保护您的 AppSecret。');
                hasWarnedInsecureProxy = true;
              }
            } else {
              hasWarnedInsecureProxy = false;
            }
            this.plugin.settings.proxyUrl = trimmedValue;
            await this.plugin.saveSettings();
          });
        // 拓宽输入框宽度以完美容纳带 Token 的长 URL，并作安全判定兼容 Mock 环境
        if (text.inputEl && typeof text.inputEl.setAttribute === 'function') {
          text.inputEl.setCssStyles?.({ width: '320px', maxWidth: '100%' });
        }
      });

    // 常驻代理说明卡：安全声明 → 官方代理（主推）→ 自己搭建（弱化）
    const card = containerEl.createDiv({
      cls: 'wechat-proxy-info-card wechat-proxy-card',
    });

    const securityRow = card.createDiv({ cls: 'wechat-proxy-row' });
    const securityIcon = securityRow.createSpan({ cls: 'wechat-proxy-icon' });
    attachIcon(securityIcon, 'shield');
    const securityText = securityRow.createDiv();
    securityText.createEl('strong', { text: '安全声明', cls: 'wechat-proxy-title' });
    securityText.createSpan({
      text: '：代理会转发你的微信同步请求，请仅使用受信任的地址；官方代理只在内存中转发，不保存你的凭据。',
      cls: 'wechat-proxy-desc',
    });

    const officialRow = card.createDiv({ cls: 'wechat-proxy-row' });
    const officialIcon = officialRow.createSpan({ cls: 'wechat-proxy-icon' });
    attachIcon(officialIcon, 'info');
    const officialText = officialRow.createDiv();
    officialText.createEl('strong', { text: '官方代理', cls: 'wechat-proxy-title' });
    officialText.createSpan({
      text: '：固定出口 IP，开通后把专属地址填入上方即可，不用自己折腾服务器。',
      cls: 'wechat-proxy-desc',
    });
    officialText.createEl('a', {
      text: '获取官方代理地址 →',
      href: 'https://xiaoweibox.top/chats/wechat-proxy-service?utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=wechat-proxy',
      cls: 'wechat-proxy-link is-primary',
    });

    const selfHostedRow = card.createDiv({ cls: 'wechat-proxy-row is-muted' });
    const selfHostedIcon = selfHostedRow.createSpan({ cls: 'wechat-proxy-icon' });
    attachIcon(selfHostedIcon, 'wrench');
    const selfHostedText = selfHostedRow.createDiv();
    selfHostedText.createSpan({
      text: '自己搭建：想完全掌控，也可以用 Cloudflare Worker 或个人服务器自建。',
      cls: 'wechat-proxy-desc',
    });
    selfHostedText.createEl('a', {
      text: '查看自建教程 →',
      href: 'https://xiaoweibox.top/chats/wechat-proxy?utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=wechat-proxy-selfhost',
      cls: 'wechat-proxy-link',
    });

    // 2. 文章排版与内容（收拢所有外观与内容增强项）
    renderSectionHeader(containerEl, 'layout', '文章排版与内容');

    this.renderHeadingStyleSection(containerEl);

    new Setting(containerEl)
      .setName('使用手机仿真框')
      .setDesc('预览时显示 iPhone X 手机框；关闭恢复全宽预览（需重启面板生效）。')
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.usePhoneFrame)
        .onChange(async (value) => {
          this.plugin.settings.usePhoneFrame = value;
          await this.plugin.saveSettings();
          new Notice('设置已保存，请关闭并重新打开发布助手面板以生效');
        }));

    this.renderFrontmatterInterpolationSection(containerEl);
    this.renderEngagementCardSection(containerEl);
    renderWatermarkSetting(this, containerEl);

    // 3. 高级设置（两个平级小区块，均由主开关控制子项展开）
    renderSectionHeader(containerEl, 'settings-2', '高级设置');

    renderCleanupSubSection(this, containerEl);
    this.renderCustomCssSection(containerEl);
  },

  /**
   * 渲染「标题分节风格」设置项。
   * @param {ObsidianElementLike} containerEl
   */
  renderHeadingStyleSection(containerEl) {
    const currentStyle = String(this.plugin.settings.headingStyle || 'default');
    new Setting(containerEl)
      .setName('标题分节风格')
      .setDesc('为二级标题（h2）应用视觉装饰，复制与同步均保留内联样式。')
      .addDropdown(dropdown => {
        dropdown.addOption('default', '跟随主题（默认）');
        dropdown.addOption('serial-number', '大数字序号（01、02）');
        dropdown.addOption('badge', '胶囊徽标（Badge）');
        dropdown.addOption('zen', '留白禅意（Zen）');
        dropdown.setValue(currentStyle);
        dropdown.onChange(async (value) => {
          this.plugin.settings.headingStyle = value;
          await this.plugin.saveSettings();
          /* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- reason: dynamic converter view invocation to refresh preview on heading style change */
          try {
            const leaves = this.app?.workspace?.getLeavesOfType?.(APPLE_STYLE_VIEW) || [];
            for (const leaf of leaves) {
              const view = /** @type {any} */ (leaf?.view);
              if (view && typeof view.convertCurrent === 'function') {
                if (view.settingsHeadingStyleGrid && typeof view.updateButtonActive === 'function') {
                  view.updateButtonActive(view.settingsHeadingStyleGrid, value);
                }
                await view.convertCurrent(true);
              }
            }
          } catch (e) {
            console.warn('刷新转换器预览失败:', e);
          }
          /* eslint-enable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- reason: close the scoped disable block above */
        });
      });
  },

  /**
   * 渲染「动态 Frontmatter 变量插值」开关。
   * @param {ObsidianElementLike} containerEl
   */
  renderFrontmatterInterpolationSection(containerEl) {
    const enabled = this.plugin.settings.enableFrontmatterInterpolation !== false;
    new Setting(containerEl)
      .setName('启用动态变量插值')
      .setDesc('支持在正文中使用 {{date}}、{{author}}、{{column}}、{{title}} 等变量。')
      .addToggle(toggle => toggle
        .setValue(enabled)
        .onChange(async (value) => {
          this.plugin.settings.enableFrontmatterInterpolation = value;
          await this.plugin.saveSettings();
        }));
  },

  /**
   * 渲染「文章末尾互动三连卡」开关与按需展开的文案输入框。
   * @param {ObsidianElementLike} containerEl
   */
  renderEngagementCardSection(containerEl) {
    const enabled = !!this.plugin.settings.enableEngagementCard;
    new Setting(containerEl)
      .setName('启用文章末尾互动卡')
      .setDesc('在文末渲染「点赞、在看、转发」三连微卡片（默认关闭），颜色继承当前主题。')
      .addToggle(toggle => toggle
        .setValue(enabled)
        .onChange(async (value) => {
          this.plugin.settings.enableEngagementCard = value;
          await this.plugin.saveSettings();
          refreshSettingTabCompat(this);
        }));

    if (!enabled) return;

    new Setting(containerEl)
      .setName('自定义引导文案')
      .setDesc('留空使用默认文案：“如果对你有启发，欢迎点赞、在看、转发三连”。')
      .addText(text => text
        .setPlaceholder('如果对你有启发，欢迎点赞、在看、转发三连')
        .setValue(String(this.plugin.settings.engagementCtaText || ''))
        .onChange(async (value) => {
          this.plugin.settings.engagementCtaText = value.trim();
          await this.plugin.saveSettings();
        }));
  },

  /**
   * 渲染「高级设置 - 自定义 CSS」平级小区块。
   * @param {ObsidianElementLike} containerEl
   */
  renderCustomCssSection(containerEl) {
    containerEl.createEl('div', {
      text: '自定义 CSS',
      cls: 'wechat-settings-subhead',
    });

    let customCssEnabled = !!this.plugin.settings.enableCustomCss;
    const enableSetting = new Setting(containerEl)
      .setName('启用自定义 CSS');
    setMutedGuideDescription(
      enableSetting,
      containerEl.ownerDocument || getActiveDocumentCompat(),
      '用 CSS 覆盖当前主题部分样式。',
      '查看使用指南 →',
      CUSTOM_CSS_GUIDE_URL,
      () => {
        this.plugin.openExternalUrl(CUSTOM_CSS_GUIDE_URL);
      }
    );
    enableSetting.addToggle(toggle => toggle
      .setValue(customCssEnabled)
      .onChange(async (value) => {
        customCssEnabled = value;
        this.plugin.settings.enableCustomCss = value;
        const saved = await this.plugin.saveSettings();
        if (saved && saved.success !== false) this.plugin.scheduleCustomCssPreviewNotice?.();
        refreshSettingTabCompat(this);
      }));

    if (!customCssEnabled) {
      return;
    }

    const statusRow = containerEl.createDiv({ cls: 'owc-custom-css-status' });
    statusRow.setCssStyles?.({
      display: 'flex',
      gap: '8px',
      alignItems: 'baseline',
      margin: '-2px 0 10px',
      padding: '0 2px',
      fontSize: '12px',
      lineHeight: '1.5',
      color: 'var(--text-muted)',
    });
    const statusLabel = statusRow.createSpan({ text: '当前状态' });
    statusLabel.setCssStyles?.({
      flex: '0 0 auto',
      color: 'var(--text-normal)',
      fontWeight: '500',
    });
    const statusText = statusRow.createSpan({ text: '正在检查自定义 CSS…' });
    let statusRefreshGeneration = 0;
    const refreshCustomCssStatus = async (delayMs = 0) => {
      const generation = ++statusRefreshGeneration;
      if (delayMs > 0 && typeof window !== 'undefined') {
        await new Promise((resolve) => window.setTimeout(resolve, delayMs));
      }
      if (generation !== statusRefreshGeneration || !statusRow.parentElement) return;
      const description = await describeCustomCssStatus(this.plugin);
      if (generation !== statusRefreshGeneration || !statusRow.parentElement) return;
      statusText.textContent = description;
    };
    refreshCustomCssStatus();

    // 排版须知改为精简短句 + 默认折叠，避免长警告墙干扰编辑
    const noticeDetails = containerEl.createEl('details', {
      cls: 'owc-settings-disclosure owc-custom-css-warning',
    });
    const noticeSummary = noticeDetails.createEl('summary', {
      cls: 'owc-settings-disclosure-summary',
    });
    const noticeIcon = noticeSummary.createSpan({ cls: 'owc-custom-css-warning-icon' });
    attachIcon(noticeIcon, 'alert-triangle');
    noticeSummary.createSpan({ text: '查看排版须知（覆盖规则与避坑）' });

    const warningList = noticeDetails.createDiv({
      cls: 'owc-settings-disclosure-body owc-custom-css-warning-list',
    });
    const notes = [
      ['覆盖默认样式：', '主题样式已内联注入，覆盖对齐/字号/颜色时需加 !important（请避免大面积滥用以免影响深色模式）。'],
      ['移动端避坑：', '容器优先使用 width: 100%，对齐使用 left / center / right（避免固定像素宽与 start / end）。'],
      ['平台过滤：', '微信会过滤外部字体、部分动画与复杂文字渐变，新规则建议先预览或同步草稿箱确认。'],
      ['AI 编排互斥：', '使用「AI 视觉编排」时自定义 CSS 不生效。'],
    ];
    for (const [label, body] of notes) {
      const item = warningList.createDiv({ cls: 'owc-custom-css-warning-item' });
      item.createEl('strong', { text: label });
      item.createSpan({ text: body });
    }

    // CSS textarea
    const textareaSetting = new Setting(containerEl)
      .setName('自定义 CSS 内容')
      .setDesc('无需写 .owc-article-root 前缀，插件会自动限定作用域。');

    textareaSetting.settingEl?.setCssStyles?.({ flexWrap: 'wrap' });
    textareaSetting.addTextArea(text => {
      text
        .setPlaceholder('/* 示例：将内容改为左对齐 */\nsection.owc-article-root, p, li, blockquote {\n  text-align: left !important;\n}')
        .setValue(this.plugin.settings.customCss || '')
        .onChange(async (value) => {
          this.plugin.settings.customCss = value;
          const saved = await this.plugin.saveSettings();
          if (saved && saved.success !== false) {
            this.plugin.scheduleCustomCssPreviewNotice?.();
            refreshCustomCssStatus(800);
          }
        });

      if (text.inputEl) {
        text.inputEl.setCssStyles?.({
          width: '100%',
          minHeight: '160px',
          fontFamily: 'monospace',
          fontSize: '13px',
        });
      }
    });

    // Vault 笔记名输入框
    new Setting(containerEl)
      .setName('或从笔记读取 CSS')
      .setDesc('填写 vault 内笔记路径（如 Meta/custom-css.md），优先读取该笔记；失败时回退上方输入框。')
      .addText(text => text
        .setPlaceholder('Meta/custom-css.md')
        .setValue(this.plugin.settings.customCssNote || '')
        .onChange(async (value) => {
          this.plugin.settings.customCssNote = value.trim();
          const saved = await this.plugin.saveSettings();
          if (saved && saved.success !== false) {
            this.plugin.scheduleCustomCssPreviewNotice?.();
            refreshCustomCssStatus(800);
          }
        }));
  }
};

export { wechatSettingsMethods };
