/*
## 核心功能

卡片发布弹窗动作层：冻结发布上下文、组装默认值、驱动弹窗状态机、管理封面预览会话、
调用卡片发布桥接与草稿编排，并处理关闭/取消、版本校验、failed / canceled / uncertain 语义。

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
`../../services/card-render-engine.js`、`../converter/card-publish-bridge.js`。

## 维护规则

- 只创建草稿，不调用 freepublish/submit；成功文案必须写“已创建草稿”。
- 发布页选择只存在于弹窗和本次 attempt，绝不调用 applyCardPageSelection。
- draft/add 进行中关闭弹窗必须进入 uncertain；其余运行阶段关闭视为取消并 abort。
- 同一 sourcePath + layoutKey 上次为 uncertain 时，重新打开先要求用户确认草稿箱。
*/

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: AppleStyleView 方法组与 Obsidian Modal 以动态运行时形状组合 */

import {
  Notice,
  WechatAPI,
  createObsidianModal,
  isMobileClient,
  toReadableError,
} from '../apple-style-view-shared.js';
import {
  buildCardPublishDefaults,
  validateCardPublishInput,
} from '../../services/card-publish-model.js';
import {
  CardPublishError,
  createCardPublishDraftSession,
} from '../../services/card-publish-draft.js';
import {
  RATIO_PRESETS,
  computeCardPixelSize,
} from '../../services/card-render-engine.js';
import { CARD_PUBLISH_CAPTURE_SCALE } from '../converter/card-publish-bridge.js';
import { renderCardPublishContent } from './card-publish-content.js';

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
 * @returns {{ ratioLabel: string, pixelLabel: string, totalPages: number }}
 */
function buildOutputSummary(context) {
  const ratioId = String(context?.settings?.ratioId || '3:4');
  const size = RATIO_PRESETS[ratioId] || RATIO_PRESETS['3:4'];
  const pixels = computeCardPixelSize(size, CARD_PUBLISH_CAPTURE_SCALE);
  return {
    ratioLabel: ratioId,
    pixelLabel: `${pixels.width} × ${pixels.height}`,
    totalPages: Array.isArray(context?.allPageIds) ? context.allPageIds.length : 0,
  };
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
 * 打开卡片专用发布弹窗。卡片模式只从这里进入，不经过文章 HTML 拦截。
 * @param {{ modal?: any }} [options]
 * @returns {unknown}
 */
showCardPublishModal(options = {}) {
  const state = viewState(this);
  if (this.previewMode !== 'card') return null;

  const previous = state.cardPublishAttempt;
  if (previous?.settling === true) {
    new Notice('上一次卡片发布正在取消，请稍候再试');
    return null;
  }
  if (state.cardPublishModal) {
    state.cardPublishModal.close?.();
    state.cardPublishModal = null;
    state.cardPublishController = null;
  }

  const created = this.createCardPublishContext();
  if (!created.ok) {
    new Notice(contextFailureMessage(created.reason));
    return null;
  }
  const context = created.context;
  const accounts = Array.isArray(this.plugin?.settings?.wechatAccounts)
    ? this.plugin.settings.wechatAccounts
    : [];
  if (accounts.length === 0) {
    this.promptConfigureWechatAccount();
    return null;
  }

  const defaults = buildCardPublishDefaults({
    markdown: context.markdown,
    sourcePath: context.sourcePath,
    cardDoc: context.cardDoc,
  });
  const inheritedSelection = this.getCardPageSelection();
  const initialSelection = inheritedSelection || context.allPageIds;
  const initialPageFeedback = !inheritedSelection && context.allPageIds.length > 20
    ? '未找到有效的自选页，已回落到全部页面；一次最多 20 张，请使用“选择前 20 页”或手动勾选。'
    : '';
  const uncertainKey = getUncertainKey(context);
  const initialUncertain = String(state.cardPublishUncertainLayoutKey || '') === uncertainKey;

  const modal = options.modal || createObsidianModal(this.app);
  modal.titleEl?.setText?.('发到公众号草稿');
  modal.contentEl?.empty?.();
  modal.contentEl?.addClass?.('icard-publish-modal-content');
  modal.modalEl?.addClass?.('icard-publish-modal');
  if (isMobileClient(this.app)) {
    modal.modalEl?.addClass?.('icard-publish-modal-mobile');
  }

  const controller = renderCardPublishContent(this, {
    modal,
    accounts,
    context,
    defaults,
    initialSelection,
    initialPageFeedback,
    outputSummary: buildOutputSummary(context),
    initialUncertain,
    onSubmit: (values, nextController) => this.startCardPublish(values, nextController, context),
    onCoverPageChange: (pageId) => {
      const active = state.cardPublishAttempt;
      if (active && !active.modalClosed) {
        void this.refreshCardPublishCoverPreview(context, controller, active, pageId);
      }
    },
  });

  const attempt = {
    layoutKey: context.layoutKey,
    uncertainKey,
    status: initialUncertain ? 'uncertain' : 'idle',
    modalClosed: false,
    settling: false,
    abortController: null,
    coverPreviewSession: null,
    coverPreviewUrl: '',
    coverPreviewPageId: context.allPageIds[0] || '',
    coverPreviewRequestId: 0,
    coverPreviewAbort: null,
  };
  state.cardPublishModal = modal;
  state.cardPublishController = controller;
  state.cardPublishAttempt = attempt;

  modal.onClose = () => {
    this.handleCardPublishModalClose(attempt);
  };
  if (!options.modal) modal.open();
  void this.startCardPublishCoverPreview(context, controller, attempt);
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
 * 用 ownerDocument 的 URL API 生成封面预览地址；测试可覆盖。
 * @param {Blob} blob
 * @returns {string}
 */
createCardPublishPreviewUrl(blob) {
  const ownerDocument = this.containerEl?.ownerDocument
    || (typeof window !== 'undefined' ? window.document : null);
  const urlApi = ownerDocument?.defaultView?.URL;
  return urlApi && typeof urlApi.createObjectURL === 'function'
    ? urlApi.createObjectURL(blob)
    : '';
}
,

/**
 * @param {string} url
 */
revokeCardPublishPreviewUrl(url) {
  if (!url) return;
  const ownerDocument = this.containerEl?.ownerDocument
    || (typeof window !== 'undefined' ? window.document : null);
  const urlApi = ownerDocument?.defaultView?.URL;
  if (urlApi && typeof urlApi.revokeObjectURL === 'function') {
    urlApi.revokeObjectURL(url);
  }
}
,

/**
 * 启动封面预览。预览只排版一次，之后切换首图只重新捕获，不重复排版。
 * @param {Record<string, any>} context
 * @param {any} controller
 * @param {Record<string, any>} attempt
 * @returns {Promise<void>}
 */
async startCardPublishCoverPreview(context, controller, attempt) {
  await this.refreshCardPublishCoverPreview(context, controller, attempt, attempt?.coverPreviewPageId);
}
,

/**
 * @param {Record<string, any>} context
 * @param {any} controller
 * @param {Record<string, any>} attempt
 * @param {string} [nextPageId]
 * @returns {Promise<void>}
 */
async refreshCardPublishCoverPreview(context, controller, attempt, nextPageId = '') {
  if (!attempt || attempt.modalClosed) return;
  const pageId = String(nextPageId || attempt.coverPreviewPageId || context?.allPageIds?.[0] || '');
  attempt.coverPreviewPageId = pageId;
  if (!pageId || !Array.isArray(context?.allPageIds) || !context.allPageIds.includes(pageId)) {
    controller?.setCoverPreviewMessage?.('尚未选择封面页');
    return;
  }

  const requestId = Number(attempt.coverPreviewRequestId || 0) + 1;
  attempt.coverPreviewRequestId = requestId;
  controller?.setCoverPreviewMessage?.('正在生成封面预览...');

  try {
    let session = attempt.coverPreviewSession;
    if (!session) {
      const abort = new AbortController();
      attempt.coverPreviewAbort?.abort?.();
      attempt.coverPreviewAbort = abort;
      session = await this.openCardPublishCoverPreview(context, { signal: abort.signal });
      if (attempt.modalClosed || requestId !== attempt.coverPreviewRequestId) {
        session?.dispose?.();
        return;
      }
      attempt.coverPreviewSession = session;
    }

    const captured = await session.capturePage(pageId, { pixelRatio: 1 });
    if (attempt.modalClosed || requestId !== attempt.coverPreviewRequestId) return;
    const url = this.createCardPublishPreviewUrl(captured.blob);
    if (!url) {
      controller?.setCoverPreviewMessage?.('封面预览暂不可用，仍会按所选锚点生成裁切信息');
      return;
    }
    if (attempt.coverPreviewUrl) {
      this.revokeCardPublishPreviewUrl(attempt.coverPreviewUrl);
    }
    attempt.coverPreviewUrl = url;
    controller?.setCoverPreview?.({
      url,
      width: captured.width,
      height: captured.height,
    });
  } catch (error) {
    if (attempt.modalClosed || isAbortError(error) || requestId !== attempt.coverPreviewRequestId) return;
    controller?.setCoverPreviewMessage?.(`封面预览暂不可用：${readableMessage(error)}`);
  }
}
,

/**
 * 释放预览排版会话，但保留已生成的 blob URL 供当前弹窗继续显示。
 * @param {Record<string, any>} attempt
 */
releaseCardPublishCoverPreviewSession(attempt) {
  if (!attempt) return;
  attempt.coverPreviewRequestId = Number(attempt.coverPreviewRequestId || 0) + 1;
  attempt.coverPreviewAbort?.abort?.();
  attempt.coverPreviewAbort = null;
  try {
    attempt.coverPreviewSession?.dispose?.();
  } catch {
    // 预览 DOM 可能已被宿主释放
  }
  attempt.coverPreviewSession = null;
}
,

/**
 * 释放预览会话与 blob URL；弹窗关闭时调用。
 * @param {Record<string, any>} attempt
 */
disposeCardPublishCoverPreview(attempt) {
  if (!attempt) return;
  this.releaseCardPublishCoverPreviewSession(attempt);
  if (attempt.coverPreviewUrl) {
    this.revokeCardPublishPreviewUrl(attempt.coverPreviewUrl);
    attempt.coverPreviewUrl = '';
  }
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
 * @param {{ accountId?: string, title?: string, content?: string, selectedPageIds?: string[] }} values
 * @param {any} controller
 * @param {Record<string, any>} [frozenContext]
 * @returns {Promise<void>}
 */
async startCardPublish(values = {}, controller = null, frozenContext = null) {
  const state = viewState(this);
  const attempt = state.cardPublishAttempt;
  if (attempt?.settling === true) {
    new Notice('上一次卡片发布正在取消，请稍候再试');
    return;
  }

  let context = frozenContext && typeof frozenContext === 'object' ? frozenContext : null;
  if (!context) {
    const created = this.createCardPublishContext();
    context = created.ok ? created.context : null;
    if (!created.ok) {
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
  activeAttempt.settling = true;

  const abortController = new AbortController();
  activeAttempt.abortController = abortController;
  activeAttempt.status = 'preparing';
  state.cardPublishUncertainLayoutKey = '';

  const pageIds = validation.pageIds;
  controller?.setProgress?.({ stage: 'preparing', current: 0, total: pageIds.length });
  this.releaseCardPublishCoverPreviewSession(activeAttempt);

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
      coverCropAnchor: values.coverCropAnchor,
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
      controller?.setSuccess?.(optimizations);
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
 * 弹窗关闭统一语义：捕获/上传阶段 abort；创建草稿阶段只能标记 uncertain。
 * @param {Record<string, any>} attempt
 */
handleCardPublishModalClose(attempt) {
  const state = viewState(this);
  if (!attempt || state.cardPublishAttempt !== attempt) return;
  attempt.modalClosed = true;
  state.cardPublishModal = null;
  state.cardPublishController = null;
  this.disposeCardPublishCoverPreview(attempt);

  if (attempt.status === 'creatingDraft') {
    attempt.status = 'uncertain';
    state.cardPublishUncertainLayoutKey = attempt.uncertainKey;
    new Notice('草稿创建请求已发出，关闭弹窗不代表取消。请先到公众号草稿箱确认，避免重复创建。', 12000);
    return;
  }
  if (RUNNING_STATES.has(attempt.status)) {
    attempt.abortController?.abort?.();
    attempt.status = 'canceled';
    new Notice('已取消本次卡片发布，不会创建草稿');
  }
}
,
};

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: resume typed linting after card publish action */
