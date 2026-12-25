/*
## 核心功能

渲染多平台发布弹窗，维护平台勾选状态和当前任务的 X 发布方式。

## 输入

视图、弹窗容器、平台设置、连接状态和初始额度。

## 输出

保持既有 DOM 契约的弹窗 UI，以及选中平台集合和按钮状态更新函数。

## 定位

位于 views/publish-modal/，是多平台发布的 UI 适配层。

## 依赖

关键依赖：`../../services/wechatsync-settings.js`、`../../services/wechatsync-results.js`、`../connection-status-bar.js`。

## 边界

- 只负责 DOM、提示和选择状态，不调用 Bridge、不组装发布 payload。
- 通过返回值把按钮、选中平台集合和状态更新函数交给发布编排层。
- DOM class、文案和事件顺序保持现有契约不变。

## 维护规则

- 不在此处调用 Bridge、组装发布 payload 或保存设置。
- 修改 DOM class、文案或事件顺序时同步更新多平台 UI 测试。
*/

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- reason: UI adapter consumes dynamic Obsidian modal and platform response objects */

import {
  getAvailableWechatsyncPlatforms,
  parseWechatsyncPlatformIds,
} from '../../services/wechatsync-settings.js';
import {
  getWechatsyncPlatformStatusBadge,
  normalizeWechatsyncPlatform,
  summarizeWechatsyncPlatformResponse,
} from '../../services/wechatsync-results.js';
import {
  describeWechatsyncConnectionState,
  renderWechatsyncConnectionStatusBar,
} from '../connection-status-bar.js';

const MODAL_SELECTED_PLATFORM_IDS = '__wechatMultiPlatformSelectedPlatformIds';
const PLATFORM_MANAGEMENT_LABEL = '管理发布平台';

function isRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function toRecord(value) {
  return isRecord(value) ? value : {};
}

function toRecordList(value) {
  return Array.isArray(value)
    ? value.filter(isRecord).map((item) => ({ ...item }))
    : [];
}

function toText(value) {
  return typeof value === 'string' ? value : '';
}

function asModalElement(element) {
  return element;
}

function getPlatformId(platform) {
  const record = toRecord(platform);
  return toText(record.id || record.platform);
}

function toNormalizedPlatform(value) {
  const record = toRecord(value);
  const id = toText(record.id);
  const name = toText(record.name) || id;
  if (!id) return null;
  return { ...record, id, name };
}

function getModalSelectedPlatformIds(modal, defaultSelectedPlatforms) {
  if (!Array.isArray(modal[MODAL_SELECTED_PLATFORM_IDS])) {
    modal[MODAL_SELECTED_PLATFORM_IDS] = Array.from(defaultSelectedPlatforms);
  }
  return new Set(parseWechatsyncPlatformIds(modal[MODAL_SELECTED_PLATFORM_IDS]));
}

function saveModalSelectedPlatformIds(modal, selectedPlatforms) {
  modal[MODAL_SELECTED_PLATFORM_IDS] = Array.from(selectedPlatforms);
}

/**
 * @param {HTMLElement} parent
 * @param {{
 *   variant: 'empty' | 'inline',
 *   onClick: () => void,
 *   setIcon?: (element: HTMLElement, iconName: string) => void,
 * }} options
 * @returns {HTMLButtonElement}
 */
function renderPlatformManagementButton(parent, { variant, onClick, setIcon }) {
  const button = /** @type {HTMLButtonElement} */ (
    parent.createEl('button', {
      cls: `wechat-multiplatform-manage-button is-${variant}${variant === 'empty' ? ' mod-cta' : ''}`,
      attr: { type: 'button' },
    })
  );
  button.onclick = onClick;
  const iconEl = button.createSpan({
    cls: 'wechat-multiplatform-manage-icon',
    attr: { 'aria-hidden': 'true' },
  });
  if (typeof setIcon === 'function') setIcon(iconEl, 'settings');

  if (variant === 'empty') {
    button.createSpan({ cls: 'wechat-multiplatform-manage-title', text: PLATFORM_MANAGEMENT_LABEL });
    return button;
  }

  button.createSpan({
    cls: 'wechat-multiplatform-manage-title',
    text: PLATFORM_MANAGEMENT_LABEL,
  });
  return button;
}

/**
 * @param {object} options
 * @returns {{ disabled: boolean, isBridgeReady?: boolean, syncButton?: HTMLButtonElement, xModeSelect?: HTMLSelectElement, selectedPlatforms?: Set<string>, updateSyncButtonState?: () => void }}
 */
function renderMultiPlatformModalUI({
  view,
  modal,
  obsidian,
  shouldOpenModal,
  bridgeSettings,
  cachedConnectionRecord,
  publishModalCapabilities,
  proLicense = null,
  initialFreeQuotaLimit,
  getQuotaHintText,
  openPublisherProPage,
  openPublisherGuidePage,
  isMobile = false,
}) {
  const { Notice, setIcon } = obsidian;
  const asElement = asModalElement;

  if (!bridgeSettings.enabled) {
    const enablePanel = asElement(modal.contentEl.createDiv({ cls: 'wechat-multiplatform-enable-panel' }));
    const enableMessage = asElement(enablePanel.createDiv({ cls: 'wechat-multiplatform-enable-message' }));
    const enableIcon = asElement(enableMessage.createDiv({
      cls: 'wechat-multiplatform-enable-icon',
      attr: { 'aria-hidden': 'true' },
    }));
    if (typeof setIcon === 'function') setIcon(enableIcon, 'plug');
    const enableCopy = asElement(enableMessage.createDiv({ cls: 'wechat-multiplatform-enable-copy' }));
    enableCopy.createEl('h3', { text: '启用浏览器插件发布' });
    enableCopy.createEl('p', {
      text: '连接浏览器插件后，可将文章保存到小红书、知乎、头条等平台的草稿箱。',
    });
    const enableActions = asElement(enablePanel.createDiv({ cls: 'wechat-multiplatform-enable-actions' }));
    const settingsBtn = asElement(enableActions.createEl('button', { text: '去设置', cls: 'mod-cta' }));
    settingsBtn.onclick = () => {
      modal.close();
      if (!view.openPluginSettings()) {
        new Notice('请在设置中打开 Obsidian 发布助手并开启浏览器插件发布');
      }
    };
    const guideBtn = asElement(enableActions.createEl('button', { text: '查看安装教程' }));
    guideBtn.onclick = () => openPublisherGuidePage('install-extension');
    if (shouldOpenModal) modal.open();
    return { disabled: true };
  }

  if (isMobile) {
    const mobileTip = asElement(modal.contentEl.createDiv({
      cls: 'wechat-multiplatform-mobile-tip',
      attr: { role: 'status' },
    }));
    const mobileTipIcon = asElement(mobileTip.createSpan({
      cls: 'wechat-multiplatform-mobile-tip-icon',
      attr: { 'aria-hidden': 'true' },
    }));
    if (typeof setIcon === 'function') setIcon(mobileTipIcon, 'monitor');
    mobileTip.createSpan({
      text: '多平台发布需要配套浏览器插件，请在电脑端使用。',
    });
  }

  const topBar = asElement(modal.contentEl.createDiv({ cls: 'wechat-multiplatform-topbar' }));
  const description = describeWechatsyncConnectionState(cachedConnectionRecord, { variant: 'modal' });
  renderWechatsyncConnectionStatusBar(topBar, description);
  const manageSlot = asElement(topBar.createDiv({ cls: 'wechat-multiplatform-manage-slot' }));
  manageSlot.hidden = true;

  const isProLicensed = publishModalCapabilities.proLicensed === true;
  const proLicenseSource = isRecord(proLicense) && typeof proLicense.source === 'string'
    ? proLicense.source
    : (isProLicensed ? 'live' : 'none');
  const quotaHint = asElement(modal.contentEl.createDiv({
    cls: `wechat-multiplatform-quota-hint ${isProLicensed ? 'is-pro' : 'is-free'}`,
  }));
  if (isProLicensed) {
    quotaHint.createEl('span', {
      text: 'Pro',
      cls: 'wechat-pro-identity-badge wechat-pro-identity-badge-quota',
    });
  } else {
    quotaHint.createEl('span', {
      text: '免费版',
      cls: 'wechat-multiplatform-quota-pill',
    });
  }
  const quotaText = quotaHint.createEl('span', {
    cls: 'wechat-multiplatform-quota-copy',
    text: getQuotaHintText(0, {
      proLicensed: isProLicensed,
      proLicenseSource,
      freeLimit: initialFreeQuotaLimit,
    }),
  });
  if (!isProLicensed) {
    const quotaUpgradeBtn = asElement(quotaHint.createEl('button', {
      text: '升级 Pro',
      cls: 'wechat-multiplatform-quota-link',
    }));
    quotaUpgradeBtn.onclick = () => openPublisherProPage();
  }

  const availablePlatforms = toRecordList(getAvailableWechatsyncPlatforms(bridgeSettings));
  const defaultSelectedPlatforms = new Set(
    parseWechatsyncPlatformIds(bridgeSettings.selectedPlatforms || [])
  );
  const displayedPlatforms = availablePlatforms.filter((platform) => (
    defaultSelectedPlatforms.has(getPlatformId(platform))
  ));
  const isBridgeReady = cachedConnectionRecord.status === 'connected';
  const modalSelectedPlatforms = getModalSelectedPlatformIds(modal, defaultSelectedPlatforms);
  const openPlatformSettings = () => {
    modal.close();
    if (!view.openPluginSettings({ tab: 'multi' })) {
      new Notice('请在设置中打开 Obsidian 发布助手，进入「多平台发布」勾选要发布的平台');
    }
  };

  const platformListEl = asElement(modal.contentEl.createDiv({ cls: 'wechat-multiplatform-list' }));
  const xModeRow = isBridgeReady && publishModalCapabilities.xPublishMode === true && displayedPlatforms.some(platform => getPlatformId(platform) === 'x')
    ? asElement(modal.contentEl.createEl('label', {
      cls: 'wechat-multiplatform-x-mode',
      text: 'X 发布方式',
    }))
    : null;
  const xModeSelect = xModeRow?.createEl('select', { cls: 'dropdown wechat-x-publish-mode' });
  if (xModeSelect) {
    for (const [value, text] of [['auto', '自动选择'], ['thread', '串推 Thread'], ['article', '长文 Articles']]) {
      xModeSelect.createEl('option', { text }).value = value;
    }
    xModeSelect.value = 'auto';
  }
  const selectedPlatforms = new Set();
  console.debug('[Wechatsync] render cached platform state', {
    status: cachedConnectionRecord.status,
    checkedAt: cachedConnectionRecord.checkedAt,
    message: cachedConnectionRecord.message,
    ...summarizeWechatsyncPlatformResponse(cachedConnectionRecord.platforms),
  });

  const btnRow = asElement(modal.contentEl.createDiv({
    cls: 'wechat-modal-buttons wechat-multiplatform-footer',
  }));
  const cancelBtn = asElement(btnRow.createEl('button', { text: '取消' }));
  const syncButton = asElement(btnRow.createEl('button', { text: '发送到浏览器插件', cls: 'mod-cta' }));
  syncButton.disabled = true;
  syncButton.addClass?.('apple-btn-disabled');
  cancelBtn.onclick = () => modal.close();

  const updateQuotaHintText = () => {
    quotaText.textContent = getQuotaHintText(selectedPlatforms.size, {
      proLicensed: isProLicensed,
      proLicenseSource,
      freeLimit: initialFreeQuotaLimit,
    });
    quotaHint.classList.toggle(
      'is-over-limit',
      !isProLicensed && selectedPlatforms.size > initialFreeQuotaLimit
    );
  };

  const updateSyncButtonState = () => {
    if (xModeRow) xModeRow.hidden = !selectedPlatforms.has('x');
    syncButton.disabled = !isBridgeReady || selectedPlatforms.size === 0;
    if (syncButton.disabled) syncButton.addClass?.('apple-btn-disabled');
    else syncButton.removeClass?.('apple-btn-disabled');
    updateQuotaHintText();
  };

  const renderPlatforms = (platforms = []) => {
    platformListEl.empty();
    manageSlot.empty();
    manageSlot.hidden = true;
    selectedPlatforms.clear();
    const normalizedPlatforms = platforms
      .map((platform) => normalizeWechatsyncPlatform(platform))
      .map(toNormalizedPlatform)
      .filter((platform) => platform !== null);

    if (normalizedPlatforms.length === 0) {
      const empty = asElement(platformListEl.createDiv({ cls: 'wechat-multiplatform-state' }));
      if (defaultSelectedPlatforms.size === 0) {
        empty.createEl('div', {
          text: '未选择发布平台',
          cls: 'wechat-multiplatform-state-title',
        });
        empty.createEl('p', {
          text: '在「设置 → 多平台发布」中勾选后，平台会显示在这里。',
        });
        const actions = asElement(empty.createDiv({ cls: 'wechat-multiplatform-state-actions' }));
        renderPlatformManagementButton(actions, {
          variant: 'empty',
          onClick: openPlatformSettings,
          setIcon,
        });
      } else {
        empty.createEl('div', {
          text: '所选平台暂不可用',
          cls: 'wechat-multiplatform-state-title',
        });
        empty.createEl('p', {
          text: '可到「设置 → 多平台发布」重新选择，或稍后重试。',
        });
        const actions = asElement(empty.createDiv({ cls: 'wechat-multiplatform-state-actions' }));
        renderPlatformManagementButton(actions, {
          variant: 'empty',
          onClick: openPlatformSettings,
          setIcon,
        });
      }
      updateSyncButtonState();
      return;
    }

    manageSlot.hidden = false;
    renderPlatformManagementButton(manageSlot, {
      variant: 'inline',
      onClick: openPlatformSettings,
      setIcon,
    });
    for (const platform of normalizedPlatforms) {
      const authBadge = getWechatsyncPlatformStatusBadge(platform, { bridgeConnected: isBridgeReady });
      const isSelected = isBridgeReady && modalSelectedPlatforms.has(platform.id);
      const row = asElement(platformListEl.createDiv({
        cls: `wechat-multiplatform-platform ${isSelected ? `${authBadge.cls} is-selected` : ''} ${!isBridgeReady ? 'is-disabled' : ''}`.trim(),
      }));
      row.setAttribute('title', isSelected ? `${platform.name} · ${authBadge.text}` : platform.name);
      const checkbox = asElement(row.createEl('input'));
      checkbox.type = 'checkbox';
      checkbox.value = platform.id;
      checkbox.checked = isSelected;
      checkbox.disabled = !isBridgeReady;
      if (isSelected) selectedPlatforms.add(platform.id);
      const label = asElement(row.createEl('label', { cls: 'wechat-multiplatform-platform-label' }));
      label.createEl('span', { text: platform.name, cls: 'wechat-multiplatform-platform-name' });
      const statusEl = asElement(label.createEl('span', {
        text: authBadge.text,
        cls: `wechat-multiplatform-platform-status ${authBadge.cls}`,
      }));
      statusEl.setAttribute('title', authBadge.text);
      const setStatusVisible = (visible) => {
        for (const cls of ['is-ok', 'is-error', 'is-unknown', 'is-bridge']) {
          row.removeClass?.(cls);
          row.classList?.remove(cls);
          statusEl.removeClass?.(cls);
          statusEl.classList?.remove(cls);
        }
        statusEl.textContent = authBadge.text;
        if (visible) {
          row.addClass?.(authBadge.cls);
          row.classList?.add(authBadge.cls);
          statusEl.addClass?.(authBadge.cls);
          statusEl.classList?.add(authBadge.cls);
        }
        row.setAttribute('title', visible ? `${platform.name} · ${authBadge.text}` : platform.name);
      };
      label.onclick = () => {
        if (!checkbox.disabled) checkbox.click();
      };
      checkbox.onchange = () => {
        if (checkbox.checked) {
          selectedPlatforms.add(platform.id);
          row.addClass?.('is-selected');
          row.classList?.add('is-selected');
          setStatusVisible(true);
          if (authBadge.status === 'login_required') {
            new Notice(`${platform.name} 上次状态为需登录。请先在浏览器插件打开平台登录页，或继续尝试由插件返回实际结果。`, 8000);
          }
          if (authBadge.status === 'unknown') {
            new Notice(`${platform.name} 此前未检测，发布结果以浏览器插件实际执行为准。`, 6000);
          }
        } else {
          selectedPlatforms.delete(platform.id);
          row.removeClass?.('is-selected');
          row.classList?.remove('is-selected');
          setStatusVisible(false);
        }
        saveModalSelectedPlatformIds(modal, selectedPlatforms);
        updateSyncButtonState();
      };
    }
    updateSyncButtonState();
  };

  renderPlatforms(displayedPlatforms);
  return {
    disabled: false,
    isBridgeReady,
    syncButton,
    xModeSelect,
    selectedPlatforms,
    updateSyncButtonState,
  };
}

export { renderMultiPlatformModalUI };

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- reason: restore unsafe-rule checking after the dynamic modal adapter */
