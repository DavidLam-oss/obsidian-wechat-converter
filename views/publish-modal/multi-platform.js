/*
## 核心功能

调用共享投递服务并展示回执，按当前浏览器插件能力和最终目标传递 X 发布方式。

## 输入

接收视图状态、账号设置、文章元数据、同步结果和用户在弹窗中的操作。

## 输出

输出 `showMultiPlatformPublishModal`，用于微信、飞书或多平台发布流程的 UI 编排。

## 定位

位于 views/publish-modal/，负责发布弹窗 UI 层；API 调用委托 services/。

## 依赖

关键依赖：`../../services/wechatsync-results.js`、`../../services/wechatsync-bridge.js`、`../../services/wechatsync-settings.js`、`../connection-status-bar.js`、`../../services/markdown-utils.js`、`../../services/article-image-assets.js`、`../../services/obsidian-publisher-policy.js`、`../../services/dom-utils.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 views/publish-modal 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

// views/publish-modal/multi-platform.js
//
// Renders the「其他平台发布」publish modal. Extracted from input.js
// (originally AppleStyleView.showMultiPlatformSyncModal, ~318 lines).
//
// Public API:
//   showMultiPlatformPublishModal(view, options)
// where `view` is the AppleStyleView instance. The function still relies
// heavily on view.* methods for content preparation (prepareHtmlForWechatsyncArticle,
// getPublishContextFile, getFrontmatterPublishMeta, etc.) and for
// follow-up modals (showWechatsyncEnqueueAcceptedModal, showMultiPlatformSyncResultModal),
// so the view stays the orchestrator — this module only owns the UI shell.

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- reason: JS module crosses dynamic Obsidian/Bridge response boundaries without strict TypeScript declarations */

import {
  isWechatSyncConnectionFailure,
  normalizeWechatSyncResponseResults,
  updateCachedPlatformsAfterSync,
} from '../../services/wechatsync-results.js';

import {
  normalizeWechatSyncCapabilities,
  normalizeMultiPlatformConnection,
  normalizeMultiPlatformSyncSettings,
  normalizeWechatSyncRecentTasks,
  resolveWechatSyncProLicense,
} from '../../services/wechatsync-settings.js';
import { dispatchArticle } from '../../services/multi-platform-dispatch.js';
import { getActiveWindowValue } from '../../services/dom-utils.js';
import {
  getQuotaHintText,
  mergePolicyCapabilityDetails,
  resolveInitialFreeQuotaLimit,
} from './multi-platform-policy.js';

import { renderMultiPlatformModalUI } from './multi-platform-modal-ui.js';

/** @type {WeakMap<object, { closed: boolean }>} */
const modalCloseStateMap = new WeakMap();
import {
  toRecord,
  toRecordList,
  toText,
  toReadableError,
  toTaskResults,
  getRecentTaskPlatforms,
  toUnknownList,
} from './multi-platform-data.js';



/**
 * @typedef {{ id?: string, filename: string, mimeType: string, size: number, base64: string, source?: Record<string, unknown> }} BridgeAssetLike
 * @typedef {{ cachedAt: number, asset: BridgeAssetLike }} MaterialCoverCacheEntryLike
 * @typedef {{ requestUrl?: (options: Record<string, unknown>) => Promise<unknown>, obsidianApi?: Partial<ObsidianApiLike> | typeof import('obsidian'), modal?: PublishModalLike }} PublishModalOptionsLike
 * @typedef {{ isMobile?: boolean }} PlatformLike
 * @typedef {{ Modal: new (app: unknown) => ModalLike, Notice: new (message: string, timeout?: number) => NoticeLike, Platform?: PlatformLike, requestUrl?: (options: import('obsidian').RequestUrlParam & Record<string, unknown>) => Promise<unknown>, setIcon?: (element: HTMLElement, iconName: string) => void }} ObsidianApiLike
 * @typedef {{ hide: () => void, setMessage?: (message: string) => void }} NoticeLike
 * @typedef {ModalLike} PublishModalLike
 * @typedef {{ status?: string, checkedAt?: number, message?: string, platforms?: unknown, capabilities?: unknown }} ConnectionLike
 * @typedef {WechatsyncQuotaResultLike & { syncId?: string, requestId?: string, accepted?: boolean, maxPlatforms?: number }} EnqueueResultLike
 * @typedef {{ health?: (options?: Record<string, unknown>) => Promise<unknown>, getActiveClientDescriptor?: () => unknown, getStatus?: () => unknown, enqueueSyncArticle?: (payload: Record<string, unknown>) => Promise<unknown>, sendArticle?: (payload: Record<string, unknown>) => Promise<unknown> }} BridgeLike
 * @typedef {{ settings: { multiPlatformSync?: unknown }, obsidianApi?: Partial<ObsidianApiLike> | typeof import('obsidian'), getWechatSyncBridgeService: () => BridgeLike, saveSettings: () => Promise<unknown> }} PluginLike
 * @typedef {{ path: string, basename: string }} FileLike
 * @typedef {{ title?: string, cover?: string }} PublishMetaLike
 * @typedef {{ markdown: string, assets: BridgeAssetLike[], cover?: string, firstImageSrc?: string, warnings?: unknown[] }} ResolvedImagesLike
 * @typedef {AppleStyleViewContract} PublishViewLike
 */

/**
 * @param {unknown} target
 * @param {string} methodName
 * @param {unknown[]} [args]
 * @returns {boolean | null}
 */
function callBooleanMethod(target, methodName, args = []) {
  const method = toRecord(target)[methodName];
  if (typeof method !== 'function') return null;
  const methodFn = /** @type {(...methodArgs: unknown[]) => unknown} */ (method);
  return methodFn.apply(target, args) === true;
}

/**
 * @param {unknown} app
 * @param {PlatformLike | null} [platformApi]
 * @returns {boolean}
 */
function isMobileClient(app, platformApi = null) {
  if (typeof platformApi?.isMobile === 'boolean') return platformApi.isMobile;
  return toRecord(app).isMobile === true;
}

/**
 * @param {unknown} view
 * @returns {boolean}
 */
function openPublisherProPage(view) {
  const openedProPage = callBooleanMethod(view, 'openPublisherProPage');
  if (openedProPage !== null) return openedProPage;
  const openedExternalUrl = callBooleanMethod(view, 'openExternalUrl', [
    'https://xiaoweibox.top/obsidian-publisher/pro/?utm_source=obsidian-plugin&utm_medium=modal&utm_campaign=pro-upgrade',
  ]);
  if (openedExternalUrl !== null) return openedExternalUrl;
  return false;
}

/**
 * @param {unknown} view
 * @param {string} [section]
 * @returns {boolean}
 */
function openPublisherGuidePage(view, section = 'install-extension') {
  const openedGuidePage = callBooleanMethod(view, 'openPublisherGuidePage', [section]);
  if (openedGuidePage !== null) return openedGuidePage;
  const hash = section === 'bridge' ? 'bridge' : 'install-extension';
  const campaign = hash === 'bridge' ? 'bridge-guide' : 'extension-guide';
  const openedExternalUrl = callBooleanMethod(view, 'openExternalUrl', [
    `https://xiaoweibox.top/obsidian-publisher/guide/?from=obsidian-plugin&utm_source=obsidian-plugin&utm_medium=modal&utm_campaign=${campaign}#${hash}`,
  ]);
  if (openedExternalUrl !== null) return openedExternalUrl;
  return false;
}



/**
 * Merge runtime bridge client records on top of persisted settings records
 * keyed by `extensionInstanceId`, so fresher runtime license state wins
 * while offline persisted Pro snapshots survive when the bridge has no record.
 * @param {Array<Record<string, unknown>>} [bridgeClients]
 * @param {Array<Record<string, unknown>>} [settingsClients]
 * @returns {Array<Record<string, unknown>>}
 */
function mergeClientRegistries(bridgeClients = [], settingsClients = []) {
  if (!bridgeClients.length) return settingsClients;
  if (!settingsClients.length) return bridgeClients;
  /** @type {Map<string, Record<string, unknown>>} */
  const byId = new Map();
  for (const client of settingsClients) {
    const id = toText(client.extensionInstanceId).trim();
    if (id) byId.set(id, client);
  }
  for (const client of bridgeClients) {
    const id = toText(client.extensionInstanceId).trim();
    if (id) byId.set(id, client);
  }
  return Array.from(byId.values());
}

/**
 * @param {Record<string, unknown>} clientRecord
 * @returns {number | null}
 */
function getPositiveObservedAt(clientRecord) {
  const observedAt = Number(toRecord(clientRecord.license).observedAt);
  return Number.isFinite(observedAt) && observedAt > 0 ? observedAt : null;
}

/**
 * Resolve modal capabilities and Pro license state using the same
 * `resolveWechatSyncProLicense` offline cache rule as the settings tab.
 * Live client license state always overrides cached snapshots.
 * @param {PublishViewLike} view
 * @param {ConnectionLike} [cachedConnection]
 * @param {Record<string, unknown>} [bridgeSettings]
 * @returns {Promise<{ capabilities: Record<string, unknown>, proLicense: { pro: boolean, source: 'live' | 'cached' | 'none', observedAt: number | null, staleAfter: number | null } }>}
 */
async function resolvePublishModalCapabilities(view, cachedConnection = {}, bridgeSettings = {}) {
  const cachedCapabilities = normalizeWechatSyncCapabilities(toRecord(cachedConnection.capabilities));
  delete cachedCapabilities.proLicensed;
  delete cachedCapabilities.xPublishMode;
  const bridge = /** @type {BridgeLike} */ (view.plugin.getWechatSyncBridgeService());
  const activeClient = typeof bridge.getActiveClientDescriptor === 'function'
    ? bridge.getActiveClientDescriptor()
    : null;
  const activeClientRecord = toRecord(activeClient);
  if (activeClientRecord.capabilities) {
    const capabilities = mergePolicyCapabilityDetails(
      mergePolicyCapabilityDetails(cachedCapabilities, activeClientRecord.capabilities),
      activeClientRecord
    );
    if (capabilities.proLicensed === true) {
      return {
        capabilities,
        proLicense: {
          pro: true,
          source: 'live',
          observedAt: getPositiveObservedAt(activeClientRecord),
          staleAfter: null,
        },
      };
    }
    if (capabilities.proLicensed === false) {
      return {
        capabilities,
        proLicense: { pro: false, source: 'none', observedAt: null, staleAfter: null },
      };
    }
    const activeId = toText(activeClientRecord.extensionInstanceId).trim();
    const otherClients = toRecordList(bridgeSettings.connectedClients)
      .filter((client) => !activeId || toText(client.extensionInstanceId).trim() !== activeId);
    const proLicense = resolveWechatSyncProLicense({ ...bridgeSettings, connectedClients: otherClients });
    if (proLicense.pro) capabilities.proLicensed = true;
    return { capabilities, proLicense };
  }

  let status = {};
  if (typeof bridge.getStatus === 'function') {
    try {
      status = toRecord(await bridge.getStatus());
    } catch {
      status = {};
    }
  }
  const bridgeClients = toRecordList(status.connectedClients);
  const liveClient = bridgeClients.find((client) => client.status === 'connected' && client.capabilities);
  const liveClientRecord = toRecord(liveClient);
  const capabilities = mergePolicyCapabilityDetails(
    mergePolicyCapabilityDetails(cachedCapabilities, liveClientRecord.capabilities),
    liveClientRecord
  );
  if (capabilities.proLicensed === true) {
    return {
      capabilities,
      proLicense: {
        pro: true,
        source: 'live',
        observedAt: getPositiveObservedAt(liveClientRecord),
        staleAfter: null,
      },
    };
  }
  if (capabilities.proLicensed === false) {
    return {
      capabilities,
      proLicense: { pro: false, source: 'none', observedAt: null, staleAfter: null },
    };
  }
  const mergedClients = mergeClientRegistries(bridgeClients, toRecordList(bridgeSettings.connectedClients));
  const proLicense = resolveWechatSyncProLicense({ ...bridgeSettings, connectedClients: mergedClients });
  if (proLicense.pro) capabilities.proLicensed = true;
  return { capabilities, proLicense };
}

/**
 * @param {PublishViewLike} view
 * @param {PublishModalOptionsLike} [options]
 * @returns {ObsidianApiLike}
 */
function getObsidianApi(view, options = {}) {
  return /** @type {ObsidianApiLike} */ (options.obsidianApi
    || view.plugin.obsidianApi
    || getActiveWindowValue('obsidian')
    || {});
}

/**
 * @param {PublishViewLike} view
 * @param {PublishModalOptionsLike} [options]
 * @returns {Promise<void>}
 */
async function showMultiPlatformPublishModal(view, options = {}) {
  const obsidian = getObsidianApi(view, options);
  const { Notice, Platform } = obsidian;
  if (!view.currentHtml) {
    new Notice(view.getMissingRenderNotice());
    return;
  }

  const modal = options.modal || new obsidian.Modal(view.app);
  const shouldOpenModal = !options.modal;
  const mobileSync = isMobileClient(view.app, Platform);
  const bridgeSettings = normalizeMultiPlatformSyncSettings(toRecord(view.plugin.settings.multiPlatformSync));
  const cachedConnection = bridgeSettings.connection || normalizeMultiPlatformConnection();
  const cachedConnectionRecord = toRecord(cachedConnection);
  const resolvedModalState = bridgeSettings.enabled
    ? await resolvePublishModalCapabilities(view, cachedConnection, bridgeSettings)
    : {
      capabilities: {},
      proLicense: { pro: false, source: 'none', observedAt: null, staleAfter: null },
    };
  view.preparePublishModalShell(modal, { mode: 'multi', mobileSync });

  const { wechatTab, feishuTab } = view.createPublishModeTabs(modal, 'multi');
  wechatTab.onclick = () => {
    view.showSyncModal({ modal });
  };
  if (feishuTab) {
    feishuTab.onclick = () => {
      view.showFeishuSyncModal({ modal });
    };
  }

  const renderModalUi = (publishModalCapabilities, proLicense, initialFreeQuotaLimit) => renderMultiPlatformModalUI({
    view,
    modal,
    obsidian,
    shouldOpenModal,
    bridgeSettings,
    cachedConnectionRecord,
    publishModalCapabilities,
    proLicense,
    initialFreeQuotaLimit,
    getQuotaHintText,
    openPublisherProPage: () => openPublisherProPage(view),
    openPublisherGuidePage: (section) => openPublisherGuidePage(view, section),
    isMobile: mobileSync,
  });
  if (!bridgeSettings.enabled) {
    const disabledModalUi = renderModalUi({}, resolvedModalState.proLicense, 1);
    if (disabledModalUi.disabled) return;
  }
  const { capabilities: publishModalCapabilities, proLicense } = resolvedModalState;
  const initialFreeQuotaLimit = resolveInitialFreeQuotaLimit(bridgeSettings, publishModalCapabilities);
  const modalUi = renderModalUi(publishModalCapabilities, proLicense, initialFreeQuotaLimit);
  if (modalUi.disabled) return;

  const {
    isBridgeReady,
    syncButton: syncBtn,
    xModeSelect,
    selectedPlatforms,
    updateSyncButtonState,
  } = modalUi;

  let closeState = modalCloseStateMap.get(modal);
  if (!closeState) {
    const nextCloseState = { closed: false };
    closeState = nextCloseState;
    modalCloseStateMap.set(modal, nextCloseState);
    const previousOnClose = typeof modal.onClose === 'function'
      ? /** @type {() => void} */ (modal.onClose.bind(modal))
      : null;
    modal.onClose = () => {
      nextCloseState.closed = true;
      previousOnClose?.();
    };
  }
  closeState.closed = false;

  syncBtn.onclick = async () => {
    if (!isBridgeReady) {
      new Notice('请先连接浏览器插件，再发送多平台发布任务。', 8000);
      return;
    }
    if (selectedPlatforms.size === 0) {
      new Notice('请先选择至少一个平台');
      return;
    }

    const notice = new Notice('正在准备并发送到浏览器插件...', 0);
    syncBtn.disabled = true;
    syncBtn.addClass?.('apple-btn-disabled');
    const sendStartedAt = Date.now();
    const requestedPlatformIds = Array.from(selectedPlatforms);
    const mode = xModeSelect?.value;
    const xPublishMode = mode === 'auto' || mode === 'article' || mode === 'thread' ? mode : undefined;
    try {
      const response = await dispatchArticle(view, { requestedPlatformIds, cachedConnection, requestUrl: obsidian.requestUrl, xPublishMode });
      if (response.blocked) {
        notice.hide();
        new Notice(response.blocked, 10000);
        return;
      }
      const { bridge, result, title, detectedCapabilities, usedFallbackSend } = response;
      const currentMultiPlatformSettings = normalizeMultiPlatformSyncSettings(view.plugin.settings.multiPlatformSync);
      const connectionRecord = toRecord(currentMultiPlatformSettings.connection);
      if (result?.accepted === false) {
        const wasClosedBeforeFinish = closeState.closed;
        notice.hide();
        if (!wasClosedBeforeFinish) modal.close();
        view.plugin.settings.multiPlatformSync = normalizeMultiPlatformSyncSettings({
          ...currentMultiPlatformSettings,
          connection: {
            ...connectionRecord,
            status: 'connected',
            checkedAt: Date.now(),
            capabilities: {
              ...toRecord(connectionRecord.capabilities),
              ...detectedCapabilities,
            },
            message: result?.message || '浏览器插件已拒绝本次发布。',
          },
        });
        await view.plugin.saveSettings();
        if (wasClosedBeforeFinish) {
          new Notice(toText(result?.message) || '免费版今日平台额度不足，未发送本次发布任务。', 10000);
          return;
        }
        view.showMultiPlatformQuotaBlockedModal({
          quotaResult: result,
          requestedPlatformIds,
        });
        return;
      }
      if (result?.syncId) notice.setMessage('已投递，正在读取插件任务状态...');
      const taskSnapshot = result?.syncId
        ? await view.getWechatsyncTaskSnapshot(bridge, result.syncId)
        : null;
      const immediateResults = toUnknownList(normalizeWechatSyncResponseResults(result));
      const taskSnapshotRecord = toRecord(taskSnapshot);
      const taskResults = toTaskResults(taskSnapshotRecord.platforms);
      const cachedPlatformsAfterSync = updateCachedPlatformsAfterSync(
        toRecordList(connectionRecord.platforms),
        immediateResults.length ? immediateResults : taskResults
      );
      const wasClosedBeforeFinish = closeState.closed;
      notice.hide();
      if (!wasClosedBeforeFinish) modal.close();
      const nextRecentTasks = result?.syncId
        ? normalizeWechatSyncRecentTasks([
          {
            syncId: result.syncId,
            title,
            platforms: getRecentTaskPlatforms(result, requestedPlatformIds),
            createdAt: Date.now(),
          },
          ...toUnknownList(currentMultiPlatformSettings.recentTasks),
        ])
        : currentMultiPlatformSettings.recentTasks;
      view.plugin.settings.multiPlatformSync = normalizeMultiPlatformSyncSettings({
        ...currentMultiPlatformSettings,
        recentTasks: nextRecentTasks,
        connection: {
          ...connectionRecord,
          status: 'connected',
          checkedAt: Date.now(),
          platforms: cachedPlatformsAfterSync,
          capabilities: {
            ...toRecord(connectionRecord.capabilities),
            ...detectedCapabilities,
          },
          message: '',
        },
      });
      await view.plugin.saveSettings();
      if (wasClosedBeforeFinish) {
        new Notice(result?.syncId
          ? `已发送到浏览器插件（任务 ${result.syncId}），请在浏览器插件任务窗口查看结果。`
          : '已发送到浏览器插件，请在浏览器插件历史记录中查看结果。', 10000);
        return;
      }
      view.showWechatsyncEnqueueAcceptedModal({
        syncId: result?.syncId || '',
        title,
        platforms: requestedPlatformIds,
        task: taskSnapshot,
        usedFallbackSend,
        quotaResult: result,
      });
    } catch (error) {
      notice.hide();
      const readableError = toReadableError(error);
      if (xPublishMode === 'auto' && readableError.message?.includes('无法确认 X 长文权限')) {
        new Notice(readableError.message, 10000);
        xModeSelect?.focus();
        return;
      }
      console.error('[Wechatsync] enqueueSyncArticle failed', {
        elapsedMs: Date.now() - sendStartedAt,
        code: readableError.code,
        message: readableError.message,
        stack: readableError.stack,
        requestedPlatformIds,
      });
      // §4.1: surface EXTENSION_NOT_AUTHENTICATED with a dedicated message
      // so users know the extension is reachable but failed the handshake,
      // rather than reusing the generic "connection failed" copy.
      const displayMessage = readableError.code === 'EXTENSION_NOT_AUTHENTICATED'
        ? '浏览器插件已连接但未通过握手认证。如果你刚刚在浏览器插件设置中重置过令牌，请到本插件的"多平台同步"设置页粘贴新令牌；否则请确认插件已升级到支持安全握手的版本。'
        : (readableError.message || '浏览器插件连接失败');
      if (isWechatSyncConnectionFailure(readableError)) {
        const currentMultiPlatformSettings = normalizeMultiPlatformSyncSettings(view.plugin.settings.multiPlatformSync);
        view.plugin.settings.multiPlatformSync = normalizeMultiPlatformSyncSettings({
          ...currentMultiPlatformSettings,
          connection: {
            ...toRecord(currentMultiPlatformSettings.connection),
            status: 'failed',
            checkedAt: Date.now(),
            message: displayMessage,
          },
        });
        await view.plugin.saveSettings();
      }
      const wasClosedBeforeFinish = closeState.closed;
      if (!wasClosedBeforeFinish) modal.close();
      new Notice(`发送到浏览器插件失败：${displayMessage}`, 10000);
      if (wasClosedBeforeFinish) return;
      view.showMultiPlatformSyncResultModal({
        requestedPlatformIds,
        fatalError: error,
      });
    } finally {
      updateSyncButtonState();
    }
  };

  if (shouldOpenModal) modal.open();
}

export { showMultiPlatformPublishModal };

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- reason: restore unsafe-rule checking after the dynamic publish modal adapter */
