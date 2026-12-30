/*
## 核心功能

卡片发布弹窗动作层：冻结发布上下文、组装默认值、驱动弹窗状态机、
调用卡片发布桥接与草稿编排；图文先渲染再一次性入队，结果展示复用文章模式多平台的浏览器任务回执。

## 输入

AppleStyleView、公众号账号列表、当前卡片预览上下文、用户在弹窗中编辑后的标题/配文/页选择。

## 输出

`cardPublishActionMethods`：`showCardPublishModal()`、`startCardPublish()`、
`closeCardPublishModal()`；由 AppleStyleView 统一组装。

## 定位

位于 views/publish-modal/，是卡片发布 UI 与 services/ 编排之间的动作层；
DOM 在 card-publish-content.js，渲染/捕获在 views/converter/card-publish-bridge.js。

## 依赖

`../apple-style-view-shared.js`、`./card-publish-content.js`、
`../../services/card-publish-model.js`、`../../services/card-publish-draft.js`、
`../converter/card-publish-bridge.js`。

## 维护规则

- 只创建草稿，不调用 freepublish/submit；成功文案必须写“已创建草稿”。
- 发布页选择只存在于弹窗和本次 attempt，绝不调用 applyCardPageSelection。
- 图文先完成逐页渲染/压缩再一次性入队；入队后关闭卡片弹窗并展示浏览器任务回执，不保留待核对重投门槛。
- draft/add 进行中关闭弹窗必须进入 uncertain；其余运行阶段关闭视为取消并 abort。
- 同一 sourcePath + layoutKey 上次为 uncertain 时，重新打开先要求用户确认草稿箱。
*/

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: AppleStyleView 方法组与 Obsidian Modal 以动态运行时形状组合 */

import {
  Notice,
  WechatAPI,
  createObsidianModal,
  getObsidianRequestUrl,
  isMobileClient,
  toReadableError,
} from '../apple-style-view-shared.js';
import {
  getEffectiveObsidianPublisherPolicy,
  isEdgeReviewPending,
  readCachedObsidianPublisherPolicy,
} from '../../services/obsidian-publisher-policy.js';
import {
  buildCardPublishDefaults,
  validateCardPublishInput,
} from '../../services/card-publish-model.js';
import {
  CardPublishError,
  createCardPublishDraftSession,
} from '../../services/card-publish-draft.js';
import { renderCardPublishContent } from './card-publish-content.js';
import {
  CARD_IMAGE_NOTE_MAX_TOTAL_BYTES,
  CARD_IMAGE_NOTE_MAX_TRANSPORT_BYTES,
  createCardImageNoteAssets,
  encodeCardImageNoteImage,
  formatCardImageNoteHint,
  getCardImageNoteTransportBytes,
  getCardImageNoteThemeId,
  validateCardImageNoteInput,
} from '../../services/card-image-note.js';
import { normalizeMultiPlatformSyncSettings } from '../../services/wechatsync-settings.js';

const RUNNING_STATES = new Set(['preparing', 'capturing', 'optimizing', 'uploading', 'creatingDraft']);

/**
 * @param {unknown} view
 * @returns {any}
 */
function viewState(view) {
  return /** @type {any} */ (view);
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isAbortError(error) {
  return Boolean(error && typeof error === 'object' && /** @type {{name?:string}} */ (error).name === 'AbortError');
}

/**
 * @param {Record<string, any>} context
 * @returns {string}
 */
function getUncertainKey(context) {
  const sourceKey = String(context?.sourcePathKey || context?.sourcePath || '');
  return `${sourceKey}::${String(context?.layoutKey || '')}`;
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function readableMessage(error) {
  const readable = toReadableError(error);
  return String(readable?.message || '未知错误');
}

/**
 * @param {string} reason
 * @returns {string}
 */
function contextFailureMessage(reason) {
  if (reason === 'version-changed') return '卡片内容或排版已更新，请等预览重新排版完成后再发布';
  if (reason === 'no-pages') return '当前卡片没有可发布的页面';
  return '卡片预览还没有就绪，请等待排版完成后再发布';
}

/** @type {CardPublishActionMethodsContract & ThisType<AppleStyleViewContract>} */
export const cardPublishActionMethods = {
/**
 * 单页卡片图片的小红书图文编码入口；单测可覆盖。
 * @param {Blob} blob
 * @param {Parameters<typeof encodeCardImageNoteImage>[1]} options
 */
encodeCardImageNotePage(blob, options) {
  return encodeCardImageNoteImage(blob, options);
},
isCardImageNoteSupported() {
  if (isMobileClient(this.app)) return false;
  const settings = normalizeMultiPlatformSyncSettings(this.plugin?.settings?.multiPlatformSync);
  const bridge = this.plugin?.getWechatSyncBridgeService?.();
  const client = bridge?.getActiveClientDescriptor?.();
  return settings.enabled === true && Boolean(client)
    && client?.status !== 'disconnected'
    && client?.capabilities?.xiaohongshuImageNote === true;
},

/** @param {{ forRetry?: boolean }} [options] @returns {string} */
getCardImageNoteHint(options = {}) {
  const forRetry = options?.forRetry === true;
  if (isMobileClient(this.app)) return formatCardImageNoteHint({ mobile: true, forRetry });
  const settings = normalizeMultiPlatformSyncSettings(this.plugin?.settings?.multiPlatformSync);
  const client = this.plugin?.getWechatSyncBridgeService?.()?.getActiveClientDescriptor?.();
  const policy = readCachedObsidianPublisherPolicy(this.plugin);
  return formatCardImageNoteHint({
    forRetry,
    enabled: settings.enabled === true,
    client,
    edgeReviewPending: isEdgeReviewPending(policy, client),
    edgePendingVersion: typeof policy?.edgePendingExtensionVersion === 'string' ? policy.edgePendingExtensionVersion : '',
  });
},

async sendCardImageNote(values = {}, context, pageIds, controller, attempt) {
  if (isMobileClient(this.app)) {
    const message = '移动端无法连接配套浏览器插件。请在电脑端 Obsidian 和浏览器中使用小红书图文发布。';
    controller?.setFailed?.(message);
    new Notice(message, 10000);
    return;
  }
  const state = viewState(this);
  if (state.cardPublishAttempt !== attempt || attempt?.settling) return;
  const bridge = this.plugin?.getWechatSyncBridgeService?.();
  if (!bridge || typeof bridge.enqueueSyncArticle !== 'function') {
    controller?.setFailed?.('浏览器插件连接不可用，请检查连接后重试。');
    return;
  }
  if (!this.isCardImageNoteSupported()) {
    controller?.setFailed?.(this.getCardImageNoteHint({ forRetry: true }) || '当前配套浏览器插件版本不支持小红书图文消息，请升级到最新版本后重试。');
    return;
  }
  const startingClient = bridge.getActiveClientDescriptor?.();
  const startingConnectionId = String(startingClient?.connectionId || startingClient?.extensionInstanceId || '');
  attempt.settling = true;
  attempt.modalClosed = false;
  attempt.target = 'xiaohongshu';
  attempt.status = 'preparing';
  const abortController = new AbortController();
  attempt.abortController = abortController;
  attempt.title = '';
  /** @type {any} */
  let outcome = null;
  try {
    const input = validateCardImageNoteInput({ title: values.title, desc: values.content, images: pageIds });
    attempt.title = input.title;
    const assets = [];
    let totalBytes = 0;
    let encodedBytes = 0;
    controller?.setProgress?.({ stage: 'preparing', current: 0, total: input.images.length });
    await this.runCardPublishBridge(context, {
      pageIds: input.images.map(String),
      signal: abortController.signal,
      onProgress: (event) => {
        if (event?.stage === 'capturing') {
          controller?.setProgress?.({
            stage: 'capturing',
            current: event.current,
            total: event.total,
          });
          return;
        }
        controller?.setProgress?.(event);
      },
      onPage: async item => {
        if (abortController.signal.aborted) throw Object.assign(new Error('已取消图文投递'), { name: 'AbortError' });
        const encoded = await this.encodeCardImageNotePage(item.blob, {
          imageCount: input.images.length,
          ordinal: item.ordinal,
          themeId: getCardImageNoteThemeId(context),
          document: this.containerEl?.ownerDocument,
          signal: abortController.signal,
        });
        const pageBytes = Number(encoded?.finalBytes || encoded?.blob?.size || 0);
        if (totalBytes + pageBytes > CARD_IMAGE_NOTE_MAX_TOTAL_BYTES) {
          throw new Error('本次卡片图片总大小超过 24 MiB，请减少页面后重试');
        }
        const currentAsset = (await createCardImageNoteAssets([{
          blob: encoded.blob,
          width: encoded.width || item.width,
          height: encoded.height || item.height,
        }], {
          blobToBase64: blob => this.blobToBase64(blob),
        }))[0];
        const index = item.ordinal - 1;
        currentAsset.id = `card-${String(index + 1).padStart(2, '0')}`;
        currentAsset.filename = `card-${String(index + 1).padStart(2, '0')}.${currentAsset.mimeType === 'image/png' ? 'png' : 'jpg'}`;
        totalBytes += currentAsset.size;
        encodedBytes += currentAsset.base64.length;
        if (encodedBytes > CARD_IMAGE_NOTE_MAX_TRANSPORT_BYTES) {
          throw new Error('本次卡片图片请求超过本地安全上限 36 MiB，请减少页面后重试');
        }
        assets.push(currentAsset);
      },
    });
    if (abortController.signal.aborted) throw Object.assign(new Error('已取消图文投递'), { name: 'AbortError' });
    this.assertCardPublishLayoutCurrent(context);
    if (assets.length !== pageIds.length) throw new Error('卡片页未完整捕获，未投递图文草稿');
    if (totalBytes > CARD_IMAGE_NOTE_MAX_TOTAL_BYTES) {
      throw new Error('本次卡片图片总大小超过 24 MiB，请减少页面后重试');
    }
    const requestBytes = getCardImageNoteTransportBytes(assets, { title: input.title, desc: input.desc });
    if (requestBytes > CARD_IMAGE_NOTE_MAX_TRANSPORT_BYTES) {
      throw new Error(`图片请求约 ${(requestBytes / 1024 / 1024).toFixed(1)} MiB，超过本地安全上限 ${CARD_IMAGE_NOTE_MAX_TRANSPORT_BYTES / 1024 / 1024} MiB。请减页后重试。`);
    }
    if (!this.isCardImageNoteSupported()) throw new Error('当前连接的浏览器插件已改变或不再支持图文草稿；未投递，请刷新后重试。');
    const currentBridge = this.plugin.getWechatSyncBridgeService();
    const currentClient = currentBridge?.getActiveClientDescriptor?.();
    const currentConnectionId = String(currentClient?.connectionId || currentClient?.extensionInstanceId || '');
    if (currentBridge !== bridge || !startingConnectionId || currentConnectionId !== startingConnectionId) {
      throw new Error('浏览器插件连接已变更，未投递图文草稿；请确认当前浏览器后重试。');
    }
    attempt.status = 'enqueuing';
    controller?.setProgress?.({ stage: 'enqueuing', current: assets.length, total: assets.length });
    try {
      const receipt = await bridge.enqueueSyncArticle({
        platforms: ['xiaohongshu'],
        source: 'obsidian',
        publishFormat: 'image_note',
        title: input.title,
        desc: input.desc,
        assets,
        cover: `asset://${assets[0].id}`,
        timeoutMs: 120000,
      });
      const result = receipt && typeof receipt === 'object' ? /** @type {Record<string, unknown>} */ (receipt) : {};
      if (result.accepted === false) {
        outcome = { kind: 'rejected', result };
      } else {
        const acceptedSyncId = typeof result?.syncId === 'string' ? result.syncId.trim() : '';
        if (result?.accepted !== true || !acceptedSyncId) {
          outcome = {
            kind: 'incomplete',
            error: Object.assign(
              new Error('未收到完整的任务回执，请查看浏览器插件任务或小红书草稿箱后再决定是否重新发布。'),
              { state: 'uncertain' },
            ),
          };
        } else {
          outcome = { kind: 'accepted', result, syncId: acceptedSyncId, title: input.title };
        }
      }
    } catch (error) {
      outcome = { kind: 'enqueue-failed', error };
    }
  } catch (error) {
    outcome = { kind: error?.name === 'AbortError' ? 'canceled' : 'local-failed', error };
  } finally {
    attempt.settling = false;
    attempt.abortController = null;
  }

  if (!outcome) return;
  const staleOrClosed = attempt.modalClosed === true || state.cardPublishAttempt !== attempt;
  if (outcome.kind === 'canceled') {
    attempt.status = 'canceled';
    if (!staleOrClosed) controller?.setCanceled?.('已取消图文投递，未提交到浏览器插件。');
    return;
  }
  if (outcome.kind === 'local-failed') {
    attempt.status = 'failed';
    const message = readableMessage(outcome.error);
    if (staleOrClosed) new Notice(`小红书图文任务：${message}`, 10000);
    else controller?.setFailed?.(message);
    return;
  }
  if (outcome.kind === 'accepted') {
    attempt.status = 'accepted';
    try {
      const currentSettings = normalizeMultiPlatformSyncSettings(this.plugin.settings.multiPlatformSync);
      const recentTasks = Array.isArray(currentSettings.recentTasks)
        ? currentSettings.recentTasks
        : [];
      this.plugin.settings.multiPlatformSync = normalizeMultiPlatformSyncSettings({
        ...currentSettings,
        recentTasks: [{ syncId: outcome.syncId, title: outcome.title, platforms: ['xiaohongshu'], createdAt: Date.now() }, ...recentTasks].slice(0, 10),
      });
      const saved = await this.plugin.saveSettings();
      if (saved?.success === false) throw new Error('保存最近任务失败');
    } catch {
      new Notice('图文任务已投递，但记录本地最近任务失败；请在浏览器插件任务中查看结果。', 8000);
    }
    const taskSnapshot = typeof this.getWechatsyncTaskSnapshot === 'function'
      ? await this.getWechatsyncTaskSnapshot(bridge, outcome.syncId)
      : null;
    if (state.cardPublishAttempt === attempt) this.closeCardPublishModal();
    if (staleOrClosed) {
      new Notice('小红书图文任务已交给浏览器插件，请在浏览器插件任务窗口查看结果。', 10000);
      return;
    }
    this.showWechatsyncEnqueueAcceptedModal({
      syncId: outcome.syncId,
      title: outcome.title,
      platforms: ['xiaohongshu'],
      task: taskSnapshot,
      quotaResult: outcome.result,
      publishFormat: 'image_note',
    });
    return;
  }
  if (outcome.kind === 'rejected') {
    attempt.status = 'rejected';
    if (state.cardPublishAttempt === attempt) this.closeCardPublishModal();
    if (staleOrClosed) {
      const reason = typeof outcome.result?.message === 'string' && outcome.result.message.trim()
        ? outcome.result.message.trim()
        : '免费版今日平台额度不足，未投递小红书图文任务。';
      new Notice(reason, 10000);
      return;
    }
    this.showMultiPlatformQuotaBlockedModal({
      quotaResult: outcome.result,
      requestedPlatformIds: ['xiaohongshu'],
    });
    return;
  }
  attempt.status = 'failed';
  const error = outcome.error || new Error('浏览器插件没有接受图文任务');
  const message = readableMessage(error);
  if (state.cardPublishAttempt === attempt) this.closeCardPublishModal();
  new Notice(`发送到浏览器插件失败：${message}`, 10000);
  if (staleOrClosed) return;
  this.showMultiPlatformSyncResultModal({
    requestedPlatformIds: ['xiaohongshu'],
    fatalError: error,
    retryLabel: '重新发布',
    onRetry: () => {
      if (this.previewMode !== 'card') {
        new Notice('请回到卡片模式后重新发布。', 8000);
        return;
      }
      this.showCardPublishModal({ target: 'xiaohongshu' });
    },
  });
}
,

/**
 * 打开卡片专用发布弹窗。卡片模式只从这里进入，不经过文章 HTML 拦截。
 * @param {{ modal?: ModalLike, target?: 'xiaohongshu' | 'wechat' }} [options]
 * @returns {unknown}
 */
showCardPublishModal(options = {}) {
  const state = viewState(this);
  if (this.previewMode !== 'card') return null;

  const previous = state.cardPublishAttempt;
  if (previous?.settling === true) {
    new Notice('上一次卡片发布仍在进行，请稍候再试');
    return null;
  }
  if (state.cardPublishModal) {
    state.cardPublishModal.close?.();
    state.cardPublishModal = null;
    state.cardPublishController = null;
  }

  const created = this.createCardPublishContext();
  if (created.ok === false) {
    new Notice(contextFailureMessage(created.reason));
    return null;
  }
  const context = created.context;
  const accounts = Array.isArray(this.plugin?.settings?.wechatAccounts)
    ? this.plugin.settings.wechatAccounts
    : [];
  const defaults = buildCardPublishDefaults({
    markdown: context.markdown,
    sourcePath: context.sourcePath,
    cardDoc: context.cardDoc,
  });
  const inheritedSelection = this.getCardPageSelection();
  const initialSelection = inheritedSelection || context.allPageIds;
  const uncertainKey = getUncertainKey(context);
  const initialUncertain = String(state.cardPublishUncertainLayoutKey || '') === uncertainKey;

  const modal = options.modal || createObsidianModal(this.app);
  modal.titleEl?.setText?.('发布卡片');
  modal.contentEl?.empty?.();
  modal.contentEl?.addClass?.('icard-publish-modal-content');
  modal.modalEl?.addClass?.('icard-publish-modal');
  modal.modalEl?.addClass?.('wechat-publish-shell');

  const controller = renderCardPublishContent(this, {
    modal,
    target: options.target,
    accounts,
    context,
    defaults,
    initialSelection,
    initialUncertain,
    onSubmit: (values, nextController) => this.startCardPublish(values, nextController, context),
  });

  const attempt = {
    layoutKey: context.layoutKey,
    uncertainKey,
    status: initialUncertain ? 'uncertain' : 'idle',
    modalClosed: false,
    settling: false,
    abortController: null,
  };
  state.cardPublishModal = modal;
  state.cardPublishController = controller;
  state.cardPublishAttempt = attempt;

  modal.onClose = () => {
    this.handleCardPublishModalClose(attempt);
  };
  if (!options.modal) modal.open();
  if (!isMobileClient(this.app) && !this.isCardImageNoteSupported()) {
    const activeClient = this.plugin?.getWechatSyncBridgeService?.()?.getActiveClientDescriptor?.();
    const requestUrl = this.plugin?.obsidianApi?.requestUrl || getObsidianRequestUrl();
    if (String(activeClient?.browserName || '').trim().toLowerCase() === 'edge'
      && typeof requestUrl === 'function') {
      const requestUrlCompat = /** @type {(options: Record<string, unknown>) => Promise<unknown>} */ (/** @type {unknown} */ (requestUrl));
      void getEffectiveObsidianPublisherPolicy(this.plugin, { requestUrl: requestUrlCompat })
        .then((result) => {
          if (result.source === 'network' && state.cardPublishAttempt === attempt && !attempt.modalClosed) {
            controller.refreshTargetHint?.();
          }
        })
        .catch(() => {
          // 策略刷新失败时保留已有提示文案。
        });
    }
  }
  return controller;
}
,

/**
 * 关闭卡片发布弹窗。关闭语义由 handleCardPublishModalClose 统一判断。
 */
closeCardPublishModal() {
  const state = viewState(this);
  state.cardPublishModal?.close?.();
}
,

/**
 * 为卡片发布创建微信 API；单测可覆盖此方法注入替身。
 * @param {Record<string, any>} account
 * @returns {any}
 */
createCardPublishApi(account) {
  return new WechatAPI(
    account.appId,
    account.appSecret,
    this.plugin?.settings?.proxyUrl,
    this.plugin?.settings?.clientId,
  );
}
,

/**
 * 提交一次卡片发布。调用方已通过弹窗校验，这里再做一次纯数据校验。
 * @param {{ accountId?: string, title?: string, content?: string, selectedPageIds?: string[], target?: 'xiaohongshu' | 'wechat' }} values
 * @param {any} controller
 * @param {Record<string, any>} [frozenContext]
 * @returns {Promise<void>}
 */
async startCardPublish(values = {}, controller = null, frozenContext = null) {
  const state = viewState(this);
  const attempt = state.cardPublishAttempt;
  if (attempt?.settling === true) {
    new Notice('上一次卡片发布仍在进行，请稍候再试');
    return;
  }

  let context = frozenContext && typeof frozenContext === 'object' ? frozenContext : null;
  if (!context) {
    const created = this.createCardPublishContext();
    context = created.ok ? created.context : null;
    if (created.ok === false) {
      const message = contextFailureMessage(created.reason);
      new Notice(message);
      controller?.setFailed?.(message);
      return;
    }
  }
  if (!context) {
    const message = '卡片预览已更新，请重新打开发布弹窗';
    new Notice(message);
    controller?.setFailed?.(message);
    return;
  }

  if (values.target === 'xiaohongshu') {
    if (isMobileClient(this.app)) {
      const message = '移动端无法连接配套浏览器插件。请在电脑端 Obsidian 和浏览器中使用小红书图文发布。';
      controller?.setFailed?.(message);
      new Notice(message, 10000);
      return;
    }
    if (!this.isCardImageNoteSupported()) {
      controller?.setFailed?.(this.getCardImageNoteHint({ forRetry: true }) || '当前配套浏览器插件版本不支持小红书图文消息，请升级到最新版本后重试。');
      return;
    }
    const allPageIds = Array.isArray(context.allPageIds) ? context.allPageIds.map(String) : [];
    const requestedPageIds = Array.isArray(values.selectedPageIds) ? values.selectedPageIds.map(String) : [];
    const imagePageIds = allPageIds.filter((pageId) => requestedPageIds.includes(pageId));
    let imageInput;
    try {
      imageInput = validateCardImageNoteInput({
        title: values.title,
        desc: values.content,
        images: imagePageIds,
      });
    } catch (error) {
      controller?.setFailed?.(readableMessage(error));
      return;
    }
    if (imageInput.images.length !== requestedPageIds.length) {
      controller?.setFailed?.('选择的卡片页面已不存在，请重新打开发布弹窗。');
      return;
    }
    let imageAttempt = attempt;
    if (!imageAttempt || typeof imageAttempt !== 'object') {
      imageAttempt = {
        layoutKey: context.layoutKey,
        uncertainKey: getUncertainKey(context),
        status: 'idle',
        modalClosed: false,
        settling: false,
        abortController: null,
      };
      state.cardPublishAttempt = imageAttempt;
    }
    return this.sendCardImageNote(values, context, imagePageIds, controller, imageAttempt);
  }

  const validation = validateCardPublishInput({
    title: values.title,
    content: values.content,
    selectedPageIds: values.selectedPageIds,
    allPageIds: context.allPageIds,
  });
  if (!validation.ok) {
    const message = validation.errors.title || validation.errors.content || validation.errors.pages;
    controller?.setFailed?.(message);
    return;
  }

  const accounts = Array.isArray(this.plugin?.settings?.wechatAccounts)
    ? this.plugin.settings.wechatAccounts
    : [];
  const account = accounts.find((item) => item.id === values.accountId)
    || accounts.find((item) => item.id === this.plugin?.settings?.defaultAccountId)
    || accounts[0];
  if (!account) {
    this.promptConfigureWechatAccount();
    controller?.setFailed?.('尚未配置微信公众号账号');
    return;
  }

  if (!(state.cardPublishUploadCache instanceof Map)) {
    state.cardPublishUploadCache = new Map();
  }

  const activeAttempt = attempt && typeof attempt === 'object'
    ? attempt
    : {
        layoutKey: context.layoutKey,
        uncertainKey: getUncertainKey(context),
        status: 'idle',
        modalClosed: false,
        settling: false,
        abortController: null,
      };
  state.cardPublishAttempt = activeAttempt;
  activeAttempt.layoutKey = context.layoutKey;
  activeAttempt.uncertainKey = getUncertainKey(context);
  activeAttempt.modalClosed = false;
  activeAttempt.target = 'wechat';
  activeAttempt.settling = true;

  const abortController = new AbortController();
  activeAttempt.abortController = abortController;
  activeAttempt.status = 'preparing';
  state.cardPublishUncertainLayoutKey = '';

  const pageIds = validation.pageIds;
  controller?.setProgress?.({ stage: 'preparing', current: 0, total: pageIds.length });

  try {
    const api = this.createCardPublishApi(account);
    const draftSession = createCardPublishDraftSession({
      account,
      api,
      title: String(values.title || '').trim(),
      content: String(values.content || '').trim(),
      cache: state.cardPublishUploadCache,
      expectedTotal: pageIds.length,
      signal: abortController.signal,
      document: this.containerEl?.ownerDocument
        || (typeof window !== 'undefined' ? window.document : null),
      onProgress: (event) => {
        if (event?.stage === 'optimizing' || event?.stage === 'uploading') {
          activeAttempt.status = event.stage;
        }
        controller?.setProgress?.(event);
      },
    });

    await this.runCardPublishBridge(context, {
      pageIds,
      signal: abortController.signal,
      onProgress: (event) => {
        if (event?.stage === 'preparing' || event?.stage === 'capturing') {
          activeAttempt.status = event.stage;
        }
        controller?.setProgress?.(event);
      },
      onPage: (item) => draftSession.addImage(item),
    });

    if (abortController.signal.aborted) {
      throw new CardPublishError('已取消创建草稿', { state: 'canceled' });
    }
    this.assertCardPublishLayoutCurrent(context);

    activeAttempt.status = 'creatingDraft';
    controller?.setProgress?.({
      stage: 'creatingDraft',
      current: pageIds.length,
      total: pageIds.length,
    });
    await draftSession.createDraft();
    const optimizations = typeof draftSession.getImageOptimizations === 'function'
      ? draftSession.getImageOptimizations()
      : [];

    activeAttempt.status = 'success';
    state.cardPublishUncertainLayoutKey = '';
    if (activeAttempt.modalClosed) {
      new Notice('已创建微信图片消息草稿，请到公众号后台草稿箱查看');
    } else {
      const successMessage = controller?.setSuccess?.(optimizations)
        || '已创建微信图片消息草稿，请到公众号后台草稿箱检查并发布。';
      new Notice(successMessage, 6000);
      state.cardPublishModal?.close?.();
    }
  } catch (error) {
    const errorState = error && typeof error === 'object' && 'state' in error
      ? String(/** @type {{state?:unknown}} */ (error).state || '')
      : '';
    const canceled = isAbortError(error) || errorState === 'canceled';
    const uncertain = errorState === 'uncertain';
    const message = readableMessage(error);

    if (canceled) {
      activeAttempt.status = 'canceled';
      if (activeAttempt.modalClosed) {
        new Notice('已取消本次卡片发布，不会创建草稿');
      } else {
        controller?.setCanceled?.('已取消创建草稿。');
      }
    } else if (uncertain) {
      activeAttempt.status = 'uncertain';
      state.cardPublishUncertainLayoutKey = activeAttempt.uncertainKey;
      if (activeAttempt.modalClosed) {
        new Notice(`草稿创建结果不确定：${message}。请先到公众号草稿箱确认。`, 12000);
      } else {
        controller?.setUncertain?.(`草稿创建结果不确定：${message}`);
      }
    } else {
      activeAttempt.status = 'failed';
      state.cardPublishUncertainLayoutKey = '';
      if (activeAttempt.modalClosed) {
        new Notice(`卡片发布失败：${message}`, 10000);
      } else {
        controller?.setFailed?.(message);
      }
    }
  } finally {
    activeAttempt.settling = false;
    activeAttempt.abortController = null;
  }
}
,

/**
 * 在 draft/add 前再次核对版本，禁止旧截图配新标题。
 * @param {Record<string, any>} context
 */
assertCardPublishLayoutCurrent(context) {
  const session = typeof this.getCardSettingsSession === 'function'
    ? this.getCardSettingsSession()
    : null;
  const currentSourcePath = session && typeof session.getSourcePath === 'function'
    ? String(session.getSourcePath() || '')
    : String(this.cardPreviewPendingInput?.sourcePath || '');
  const pendingSourcePath = String(this.cardPreviewPendingInput?.sourcePath || '');
  const pendingSourceKey = String(this.cardPreviewPendingInput?.sourcePathKey || '');
  const frozenSourcePath = String(context.sourcePath || '');
  if (
    (pendingSourcePath && frozenSourcePath && pendingSourcePath !== frozenSourcePath)
    || (pendingSourceKey && frozenSourcePath && pendingSourceKey !== frozenSourcePath)
    || (currentSourcePath && frozenSourcePath && currentSourcePath !== frozenSourcePath)
  ) {
    throw new CardPublishError('当前笔记已切换，已停止创建草稿。请重新打开卡片发布。', {
      state: 'failed',
    });
  }
  const currentLayoutKey = session && typeof session.currentLayoutKey === 'function'
    ? String(session.currentLayoutKey() || '')
    : '';
  if (!currentLayoutKey || currentLayoutKey !== String(context.layoutKey || '')) {
    throw new CardPublishError('卡片内容或排版已更新，已停止创建草稿。请重新打开预览后再发布。', {
      state: 'failed',
    });
  }
}
,

/**
 * 弹窗关闭统一语义：捕获/上传阶段 abort；创建草稿阶段只能标记 uncertain；
 * 图文已入队后继续等待回执并展示结果弹窗，不恢复待核对门槛。
 * @param {Record<string, any>} attempt
 */
handleCardPublishModalClose(attempt) {
  const state = viewState(this);
  if (!attempt || state.cardPublishAttempt !== attempt) return;
  attempt.modalClosed = true;
  state.cardPublishModal = null;
  state.cardPublishController = null;

  if (attempt.status === 'creatingDraft') {
    attempt.status = 'uncertain';
    state.cardPublishUncertainLayoutKey = attempt.uncertainKey;
    new Notice('草稿创建请求已发出，关闭弹窗不代表取消。请先到公众号草稿箱确认，避免重复创建。', 12000);
    return;
  }
  if (attempt.status === 'enqueuing') {
    new Notice('小红书图文任务正在发送，关闭弹窗不代表取消。请稍后在浏览器插件任务或小红书草稿箱查看结果。', 12000);
    return;
  }
  if (RUNNING_STATES.has(attempt.status)) {
    attempt.abortController?.abort?.();
    attempt.status = 'canceled';
    new Notice(attempt.target === 'xiaohongshu'
      ? '已取消本次小红书图文投递，未发送到浏览器插件'
      : '已取消本次卡片发布，不会创建草稿');
  }
}
,
};

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: resume typed linting after card publish action */
