/*
## 核心功能

实现微信设置页和绑定默认公众号的本机 CLI 草稿授权。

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
  obsidianApi,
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
  'https://xiaoweibox.top/obsidian-publisher/guide#wechat-api';
const CUSTOM_CSS_GUIDE_URL =
  'https://xiaoweibox.top/obsidian-publisher/guide/custom-css';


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
      '配置公众号账号、封面摘要和微信预览相关选项。'
    );

    // 1. 界面与预览设置
    renderSectionHeader(containerEl, 'layout', '界面与预览模式');

    new Setting(containerEl)
      .setName('使用手机仿真框')
      .setDesc('开启后，预览区域将显示为 iPhone X 手机框样式；关闭则恢复为经典全宽预览模式（需重启插件面板生效）')
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.usePhoneFrame)
        .onChange(async (value) => {
          this.plugin.settings.usePhoneFrame = value;
          await this.plugin.saveSettings();
          new Notice('设置已保存，请关闭并重新打开发布助手面板以生效');
        }));

    // 2. 图片水印与头像设置
    renderSectionHeader(containerEl, 'image', '图片水印与头像');

    new Setting(containerEl)
      .setName('启用图片水印')
      .setDesc('在每张图片上方显示头像（需重启插件面板生效）')
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.enableWatermark)
        .onChange(async (value) => {
          this.plugin.settings.enableWatermark = value;
          await this.plugin.saveSettings();
          new Notice('设置已保存，请关闭并重新打开发布助手面板以生效');
        }));

    // 本地头像上传
    const uploadSetting = new Setting(containerEl)
      .setName('上传本地头像')
      .setDesc(this.plugin.settings.avatarBase64 ? '已上传本地头像（优先使用）' : '选择本地图片，转换为 Base64 存储，无需网络请求');

    uploadSetting.addButton(button => button
      .setButtonText(this.plugin.settings.avatarBase64 ? '重新上传' : '选择图片')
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
            this.plugin.settings.avatarBase64 = typeof result === 'string' ? result : '';
            await this.plugin.saveSettings();
            new Notice('头像已上传');
            refreshSettingTabCompat(this);
          };
          reader.readAsDataURL(file);
        };
        input.click();
      }));

    if (this.plugin.settings.avatarBase64) {
      uploadSetting.addButton((button) => {
        const clearButton = setDestructiveButtonCompat(button.setButtonText('清除'));
        clearButton.onClick(async () => {
            this.plugin.settings.avatarBase64 = '';
            await this.plugin.saveSettings();
            new Notice('已清除本地头像');
            refreshSettingTabCompat(this);
          });
      });
    }

    new Setting(containerEl)
      .setName('头像 URL（备用）')
      .setDesc('如未上传本地头像，将使用此 URL')
      .addText(text => text
        .setPlaceholder('https://example.com/avatar.jpg')
        .setValue(this.plugin.settings.avatarUrl)
        .onChange(async (value) => {
          this.plugin.settings.avatarUrl = value;
          await this.plugin.saveSettings();
        }));

    // 3. 微信公众号账号
    renderSectionHeader(containerEl, 'users', '微信公众号账号');
    const accountDesc = containerEl.createDiv({ cls: 'apple-settings-about-section-desc' });
    accountDesc.createSpan({ text: '添加用于同步草稿的公众号 AppID 和 AppSecret。首次配置请先完成 IP 白名单设置。 ' });
    const guideLink = accountDesc.createEl('a', {
      text: '查看图文指南 →',
      href: WECHAT_ACCOUNT_SETUP_GUIDE_URL,
      cls: 'apple-settings-guide-link',
    });
    guideLink.onclick = (e) => {
      e.preventDefault();
      this.plugin.openExternalUrl(WECHAT_ACCOUNT_SETUP_GUIDE_URL);
    };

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

    if (!obsidianApi.Platform?.isMobile && typeof this.plugin.registerCliHandler === 'function') {
      const account = accounts.find(item => item.id && item.id === defaultId && item.appId?.trim());
      const appId = account?.appId;
      const { agentDraftAccountId, agentDraftAppId, agentDraftPending } = this.plugin.settings;
      const enabled = !!agentDraftPending || (!!account && agentDraftAccountId === defaultId && agentDraftAppId === appId);
      const description = account
        ? `允许本机 CLI 指定库内笔记、上传素材并为默认公众号「${account.name}」新建微信草稿，不会公开发布。`
        : '请先配置并选择默认公众号。';
      new Setting(containerEl).setName('允许本机 CLI 新建微信草稿')
        .setDesc(description + (agentDraftPending ? '上次草稿结果待核对，请先检查公众号草稿箱，关闭再开启可解除阻止。' : ''))
        .addToggle(toggle => toggle.setValue(enabled).setDisabled(!account && !enabled).onChange(async value => {
          toggle.setDisabled(true);
          try {
            const current = this.plugin.settings;
            if (value && (!account || current.defaultAccountId !== defaultId || current.agentDraftPending ||
              !current.wechatAccounts.some(item => item.id === defaultId && item.appId === appId))) return;
            const saved = await this.plugin.saveSettings({ ...current,
              agentDraftAccountId: value ? defaultId : '', agentDraftAppId: value ? appId : '',
              agentDraftPending: value ? current.agentDraftPending : null });
            if (!saved?.success) toggle.setValue(enabled);
          } catch (error) {
            toggle.setValue(enabled);
            new Notice(`保存草稿授权失败：${toReadableError(error).message}`);
          } finally {
            this.renderSettingsContent();
          }
        }));
    }

    // 4. 高级设置与同步清理
    renderSectionHeader(containerEl, 'settings-2', '高级设置与同步清理');

    new Setting(containerEl)
      .setName('发送成功后自动清理资源')
      .setDesc('默认关闭。开启后会在创建草稿成功后，删除你在下方配置的目录。')
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.cleanupAfterSync)
        .onChange(async (value) => {
          this.plugin.settings.cleanupAfterSync = value;
          await this.plugin.saveSettings();
        }));

    let hasWarnedAbsoluteCleanupPath = false;
    new Setting(containerEl)
      .setName('清理目录')
      .setDesc('填写 vault 内相对路径（不要填 /Users/... 这类绝对路径），支持 {{note}} 占位符，例如 published/{{note}}_img。')
      .addText(text => text
        .setPlaceholder('published/{{note}}_img')
        .setValue(this.plugin.settings.cleanupDirTemplate || '')
        .onChange(async (value) => {
          if (this.isAbsolutePathLike(value)) {
            if (!hasWarnedAbsoluteCleanupPath) {
              new Notice('清理目录请填写 vault 内相对路径，不要使用绝对路径（如 /Users/... 或 C:\\...）');
              hasWarnedAbsoluteCleanupPath = true;
            }
          } else {
            hasWarnedAbsoluteCleanupPath = false;
          }

          const normalized = this.normalizeVaultPath(value);
          this.plugin.settings.cleanupDirTemplate = normalized;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName('使用系统回收站')
      .setDesc('开启时优先移动到系统回收站；关闭时直接从 vault 删除。')
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.cleanupUseSystemTrash !== false)
        .onChange(async (value) => {
          this.plugin.settings.cleanupUseSystemTrash = value;
          await this.plugin.saveSettings();
        }));

    // 5. API 网络代理
    renderSectionHeader(containerEl, 'shield', 'API 网络代理');

    let hasWarnedInsecureProxy = false;
    new Setting(containerEl)
      .setName('API 代理地址')
      .setDesc('如果您的网络 IP 经常变化（如多地办公或使用移动热点），可配置代理服务以解决微信 IP 白名单漂移导致的同步失败问题。')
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

    // 独立于 Setting 结构之外的说明卡片，自动独占一行并横跨 100% 宽度
    const card = containerEl.createDiv({
      cls: 'wechat-proxy-info-card wechat-proxy-card',
    });

    // 1. 官方免自建服务行
    const officialRow = card.createDiv({ cls: 'wechat-proxy-row' });
    const officialIcon = officialRow.createSpan({ cls: 'wechat-proxy-icon' });
    attachIcon(officialIcon, 'info');
    const officialText = officialRow.createDiv();
    officialText.createEl('strong', {
      text: '官方中转',
      cls: 'wechat-proxy-title',
    });
    officialText.createSpan({
      text: '：已上线稳定中转代理，彻底解决微信 IP 白名单频繁漂移问题。',
      cls: 'wechat-proxy-desc',
    });
    officialText.createEl('a', {
      text: '获取官方中转 Token ➔',
      href: 'https://xiaoweibox.top/chats/wechat-proxy-service',
      cls: 'wechat-proxy-link',
    });

    // 2. 自建指南行
    const selfHostedRow = card.createDiv({ cls: 'wechat-proxy-row' });
    const selfHostedIcon = selfHostedRow.createSpan({ cls: 'wechat-proxy-icon' });
    attachIcon(selfHostedIcon, 'wrench');
    const selfHostedText = selfHostedRow.createDiv();
    selfHostedText.createEl('strong', {
      text: '手工自建',
      cls: 'wechat-proxy-title',
    });
    selfHostedText.createSpan({
      text: '：如果您想拥有完全自主的控制权，也可以基于 Cloudflare Worker 或个人 VPS 自建。',
      cls: 'wechat-proxy-desc',
    });
    selfHostedText.createEl('a', {
      text: '查看自建部署指南 ➔',
      href: 'https://xiaoweibox.top/chats/wechat-proxy',
      cls: 'wechat-proxy-link',
    });

    // 3. 安全与隐私提示
    const securityRow = card.createDiv({ cls: 'wechat-proxy-row' });
    const securityIcon = securityRow.createSpan({ cls: 'wechat-proxy-icon' });
    attachIcon(securityIcon, 'shield');
    const securityText = securityRow.createDiv();
    securityText.createEl('strong', {
      text: '安全声明',
      cls: 'wechat-proxy-title is-warning',
    });
    securityText.createSpan({
      text: '：代理服务将中转您的请求。请确保使用受信任的代理（自建或官方），以保护 AppSecret 安全。中转服务仅在内存中转发，不存储您的任何敏感凭证。',
      cls: 'wechat-proxy-desc',
    });

    this.renderEngagementCardSection(containerEl);
    this.renderHeadingStyleSection(containerEl);
    this.renderFrontmatterInterpolationSection(containerEl);
    this.renderCustomCssSection(containerEl);

  },

  /**
   * 渲染「文章末尾互动三连卡」设置区块。
   * @param {ObsidianElementLike} containerEl
   */
  renderEngagementCardSection(containerEl) {
    renderSectionHeader(containerEl, 'heart', '文章末尾互动三连卡');

    let enabled = !!this.plugin.settings.enableEngagementCard;
    new Setting(containerEl)
      .setName('启用文章末尾互动卡')
      .setDesc('在公众号文章末尾自适应渲染「点赞、在看、转发」三连微卡片（默认关闭）。颜色自动继承当前主题色。')
      .addToggle(toggle => toggle
        .setValue(enabled)
        .onChange(async (value) => {
          this.plugin.settings.enableEngagementCard = value;
          await this.plugin.saveSettings();
          refreshSettingTabCompat(this);
        }));

    if (!enabled) {
      return;
    }

    new Setting(containerEl)
      .setName('自定义引导文案')
      .setDesc('互动微卡片上方的引导文字。留空则使用默认文案：“如果对你有启发，欢迎点赞、在看、转发三连”。')
      .addText(text => text
        .setPlaceholder('如果对你有启发，欢迎点赞、在看、转发三连')
        .setValue(this.plugin.settings.engagementCtaText || '')
        .onChange(async (value) => {
          this.plugin.settings.engagementCtaText = value.trim();
          await this.plugin.saveSettings();
        }));
  },

  /**
   * 渲染「文章标题分节样式」设置区块（Phase 3）。
   * @param {ObsidianElementLike} containerEl
   */
  renderHeadingStyleSection(containerEl) {
    renderSectionHeader(containerEl, 'heading', '文章标题分节样式');

    const currentStyle = this.plugin.settings.headingStyle || 'default';
    new Setting(containerEl)
      .setName('标题分节风格')
      .setDesc('为文章二级标题（h2）应用不同视觉装饰。微信复制与草稿同步均完整保留内联样式。')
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
   * 渲染「动态 Frontmatter 变量插值」设置区块（Phase 3）。
   * @param {ObsidianElementLike} containerEl
   */
  renderFrontmatterInterpolationSection(containerEl) {
    renderSectionHeader(containerEl, 'file-text', '动态 Frontmatter 变量插值');

    const enabled = this.plugin.settings.enableFrontmatterInterpolation !== false;
    new Setting(containerEl)
      .setName('启用动态变量插值')
      .setDesc('支持在正文中使用 {{date}}、{{author}}、{{column}}、{{title}} 等模板变量。预览时标黄提示未填写的变量。')
      .addToggle(toggle => toggle
        .setValue(enabled)
        .onChange(async (value) => {
          this.plugin.settings.enableFrontmatterInterpolation = value;
          await this.plugin.saveSettings();
        }));
  },

  /**
   * 渲染「自定义 CSS」折叠设置区块（Phase 1）。
   * @param {ObsidianElementLike} containerEl
   */
  renderCustomCssSection(containerEl) {
    renderSectionHeader(containerEl, 'palette', '自定义 CSS');

    const warningCard = containerEl.createDiv({
      cls: 'owc-custom-css-warning',
    });
    const warningHeader = warningCard.createDiv({ cls: 'owc-custom-css-warning-header' });
    const warningIcon = warningHeader.createSpan({ cls: 'owc-custom-css-warning-icon' });
    attachIcon(warningIcon, 'alert-triangle');
    warningHeader.createSpan({ text: '高阶功能与排版须知', cls: 'owc-custom-css-warning-title' });

    const warningList = warningCard.createDiv({ cls: 'owc-custom-css-warning-list' });

    // 条目 1：覆盖规则与优先级
    const item1 = warningList.createDiv({ cls: 'owc-custom-css-warning-item' });
    item1.createEl('strong', { text: '覆盖默认样式：' });
    item1.createSpan({ text: '主题样式已直接内联注入各元素。若要覆盖排版（如对齐方式、字号、正文字色等），声明后请添加 ' });
    item1.createEl('code', { text: '!important' });
    item1.createSpan({ text: '（例如 ' });
    item1.createEl('code', { text: 'text-align: left !important;' });
    item1.createSpan({ text: '）。但切勿大面积滥用，以免破坏微信移动端深色模式的自动反色调校。' });

    // 条目 2：移动端排版避坑（依据微信官方编辑器规范）
    const item2 = warningList.createDiv({ cls: 'owc-custom-css-warning-item' });
    item2.createEl('strong', { text: '移动端排版避坑：' });
    item2.createSpan({ text: '容器请优先使用百分比或流式宽度（如 ' });
    item2.createEl('code', { text: 'width: 100%' });
    item2.createSpan({ text: '），切勿写死固定像素宽（如 ' });
    item2.createEl('code', { text: '700px' });
    item2.createSpan({ text: '）导致小屏手机横向溢出截断；文本对齐推荐使用标准的 ' });
    item2.createEl('code', { text: 'left / center / right' });
    item2.createSpan({ text: '，避免使用在 iOS 上易现兼容偏差的 ' });
    item2.createEl('code', { text: 'start / end' });
    item2.createSpan({ text: '。' });

    // 条目 3：微信平台样式清洗与深色模式
    const item3 = warningList.createDiv({ cls: 'owc-custom-css-warning-item' });
    item3.createEl('strong', { text: '平台兼容过滤：' });
    item3.createSpan({ text: '插件会自动将 CSS 选择器内联注入元素，但微信仍会过滤外部网络字体与部分动画；文字背景尽量避免使用复杂渐变色（深色模式下会被微信强制混合压平）。' });

    // 条目 4：与 AI 编排互斥
    const item4 = warningList.createDiv({ cls: 'owc-custom-css-warning-item' });
    item4.createEl('strong', { text: 'AI 编排独立：' });
    item4.createSpan({ text: '当文章已使用「AI 视觉编排」结果时，自定义 CSS 不生效（两者为互不干扰的独立排版系统）。' });

    // 条目 5：建议先测后发
    const item5 = warningList.createDiv({ cls: 'owc-custom-css-warning-item' });
    item5.createEl('strong', { text: '测试建议：' });
    item5.createSpan({ text: '编写新规则后，建议先用「复制到公众号」或「同步草稿箱」在微信端预览确认排版效果。' });

    // 使用指南外链
    const customCssGuideSetting = new Setting(containerEl)
      .setName('使用指南');
    setMutedGuideDescription(
      customCssGuideSetting,
      containerEl.ownerDocument || getActiveDocumentCompat(),
      '自定义 CSS 的作用域原理、可用选择器清单、可直接复制的示例与禁忌坑位。',
      '查看使用指南 →',
      CUSTOM_CSS_GUIDE_URL,
      () => {
        this.plugin.openExternalUrl(CUSTOM_CSS_GUIDE_URL);
      }
    );

    // 启用开关
    let customCssEnabled = !!this.plugin.settings.enableCustomCss;
    new Setting(containerEl)
      .setName('启用自定义 CSS')
      .setDesc('开启后，下方输入的 CSS 将覆盖当前主题的部分样式。')
      .addToggle(toggle => toggle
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
      margin: '-2px 0 12px',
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

    // CSS textarea
    const textareaSetting = new Setting(containerEl)
      .setName('自定义 CSS 内容')
      .setDesc('直接粘贴 CSS。覆盖主题内置样式（如对齐、字号、颜色）时请加 !important，例如：p { text-align: left !important; }。无需写 .owc-article-root 前缀，插件会自动限定作用域。');

    textareaSetting.settingEl?.setCssStyles?.({ flexWrap: 'wrap' });
    textareaSetting.addTextArea(text => {
      text
        .setPlaceholder('/* 在此输入你的自定义 CSS，覆盖主题内置样式需加 !important */\n/* 示例：将内容改为左对齐 */\nsection.owc-article-root, p, li, blockquote {\n  text-align: left !important;\n}')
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
      .setDesc('填写 vault 内笔记路径（如 Meta/custom.css.md），插件会优先读取该笔记内容作为 CSS。读取失败时回退到上方 textarea。')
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
