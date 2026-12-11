/*
## 核心功能

卡片发布桥接：冻结发布上下文，一次 renderCardPages、按页序 capturePage，
为每页生成 CardPublishImageItem；另提供弹窗内复用的封面预览会话。

## 输入

AppleStyleView 的卡片预览 outcome / 会话 / 排版设置，以及发布选中的 pageIds、AbortSignal、
逐页回调（上传层）和进度回调。

## 输出

`createCardPublishBridge()` 纯生命周期工厂；`cardPublishBridgeMethods` 供 AppleStyleView 组装：
`createCardPublishContext()`、`runCardPublishBridge()`、`openCardPublishCoverPreview()`。

## 定位

位于 views/converter/，只负责卡片渲染与捕获；上传/草稿编排在 services/card-publish-draft.js。

## 依赖

`../../services/card-document.js`、`card-render-engine.js`、`card-resources.js`、
`card-cover-model.js`、`card-themes.js`、`./card-export-bridge.js`（页序单一事实）。

## 维护规则

- 不调用 `createCardCaptureCallback`、`collectCardExportInput` 或 `createCardExporter`。
- `renderCardPages` 只调用一次；`result.detach()` / `releasePageStyle` 只在 finally 执行。
- 每页 capture 后立即交给 onPage；返回后把 Blob 引用置空，不积攒全量 Blob 数组。
- 封面预览会话只排版一次，切换首图时复用同一 render result 重新捕获。
*/

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- reason: 视图方法组跨模块组合，预览 outcome/会话字段以动态结构持有 */

import { createCardDocument } from '../../services/card-document.js';
import { deriveCoverFields, isCoverUsable } from '../../services/card-cover-model.js';
import {
  appendCoverImageRef,
  createCardResourcePool,
  createCardResourceSession,
  createInlineSnapshotResolver,
} from '../../services/card-resources.js';
import {
  CAPTURE_LIBRARY_IDS,
  RATIO_PRESETS,
  capturePage,
  computeCardPixelSize,
  releasePageStyle,
  renderCardPages,
} from '../../services/card-render-engine.js';
import { DEFAULT_CARD_THEME_ID, getCardTheme } from '../../services/card-themes.js';
import { listCardExportPageIds } from './card-export-bridge.js';

/** 卡片发布固定 3x 捕获，避免公众号放大查看时文字过软。 */
export const CARD_PUBLISH_CAPTURE_SCALE = 3;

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
 * Blob 内容哈希：优先 SHA-256；测试/受限运行时退回 FNV-1a + 字节长度。
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
async function defaultHashBlob(blob) {
  const buffer = await blob.arrayBuffer();
  const cryptoApi = typeof window !== 'undefined' ? window.crypto : null;
  const subtle = cryptoApi && cryptoApi.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    const digest = await subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }
  const bytes = new Uint8Array(buffer);
  let hash = 2166136261;
  for (let index = 0; index < bytes.length; index += 1) {
    hash ^= bytes[index];
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16)}-${bytes.length}`;
}

/**
 * @param {string} sourcePath
 * @param {string} layoutKey
 * @param {string} pageId
 * @param {string} contentHash
 * @returns {string}
 */
function buildFingerprint(sourcePath, layoutKey, pageId, contentHash) {
  return `card::${String(sourcePath || '')}::${String(layoutKey || '')}::${String(pageId || '')}::${String(contentHash || '')}`;
}

/**
 * 创建可测试的发布桥接。默认依赖均来自生产模块，测试可注入替身。
 * @param {{
 *   app?: unknown, document?: Document,
 *   deps?: Record<string, any>,
 * }} [options]
 */
export function createCardPublishBridge(options = {}) {
  const bridgeOptions = options;
  const deps = options.deps || {};
  const renderPages = deps.renderCardPages || renderCardPages;
  const capture = deps.capturePage || capturePage;
  const releaseStyle = deps.releasePageStyle || releasePageStyle;
  const createDocument = deps.createCardDocument || createCardDocument;
  const createResourceSession = deps.createCardResourceSession || createCardResourceSession;
  const createResourcePool = deps.createCardResourcePool || createCardResourcePool;
  const appendCover = deps.appendCoverImageRef || appendCoverImageRef;
  const createResolver = deps.createInlineSnapshotResolver || createInlineSnapshotResolver;
  const hashBlob = deps.hashBlob || defaultHashBlob;
  const getTheme = deps.getCardTheme || getCardTheme;
  const ratios = deps.RATIO_PRESETS || RATIO_PRESETS;
  const captureLibraries = deps.CAPTURE_LIBRARY_IDS || CAPTURE_LIBRARY_IDS;
  const computeSize = deps.computeCardPixelSize || computeCardPixelSize;

  /**
   * @returns {Error & { name: string }}
   */
  function abortError() {
    return Object.assign(new Error('publish canceled'), { name: 'AbortError' });
  }

  /**
   * @param {Record<string, any>} result
   * @param {string} pageId
   * @returns {HTMLElement | null}
   */
  function getPageTarget(result, pageId) {
    if (pageId === 'cover') return result?.coverPage || null;
    const match = /^page-(\d+)$/.exec(pageId);
    return match ? result?.pages?.[Number(match[1]) - 1] || null : null;
  }

  /**
   * 一次资源准备 + 一次 renderCardPages。调用方负责最终 dispose。
   * @param {Record<string, any>} context
   * @param {{ signal?: AbortSignal, total?: number, onProgress?: (event: Record<string, any>) => void }} [options]
   */
  async function prepare(context, options = {}) {
    const signal = options.signal;
    if (signal?.aborted) throw abortError();
    options.onProgress?.({ stage: 'preparing', current: 0, total: Number(options.total) || 0 });

    const cardDoc = createDocument(String(context.markdown || ''));
    const imageRefs = [];
    for (const block of cardDoc.blocks || []) {
      for (const image of block.images || []) imageRefs.push(image);
    }
    const coverFields = context.coverFields && typeof context.coverFields === 'object'
      ? context.coverFields
      : context.settings?.coverEnabled === true
        ? deriveCoverFields({
            markdown: String(context.markdown || ''),
            sourcePath: String(context.sourcePath || ''),
            defaults: context.aiDefaults || {},
          })
        : null;
    appendCover(imageRefs, coverFields?.coverImage);

    const resourceSession = createResourceSession();
    const pool = createResourcePool({
      app: bridgeOptions.app,
      sourcePath: String(context.sourcePath || ''),
      session: resourceSession,
    });
    let resources = null;
    let result = null;
    let disposed = false;
    const ownerDoc = bridgeOptions.document || (typeof window !== 'undefined' ? window.document : undefined);
    const styleConsumer = {};
    const styleId = `icard-theme-style-publish-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    const dispose = () => {
      if (disposed) return;
      disposed = true;
      try {
        result?.detach?.();
      } catch {
        // 已 detach 或节点已释放：保持 dispose 幂等
      }
      try {
        releaseStyle(ownerDoc, styleConsumer, styleId);
      } catch {
        // 样式节点可能已被宿主清理
      }
      try {
        resources?.release?.();
      } catch {
        // 资源快照可能已最终释放
      }
      try {
        resourceSession.reset?.();
      } catch {
        // 预算重置失败不影响发布结果
      }
    };

    try {
      resources = await pool.prepare(imageRefs, { mode: 'export', signal });
      if (signal?.aborted) throw abortError();
      await pool.waitForFonts(ownerDoc, { signal });
      if (signal?.aborted) throw abortError();
      if (resources.hasBlockingFailures) {
        const failed = (resources.diagnostics || [])
          .filter((diagnostic) => diagnostic.status !== 'filtered')
          .map((diagnostic) => diagnostic.ref)
          .filter(Boolean);
        throw new Error(`卡片图片资源准备失败${failed.length ? `：${failed.join('、')}` : ''}`);
      }

      const settings = context.settings || {};
      const theme = getTheme(String(settings.themeId || DEFAULT_CARD_THEME_ID));
      const size = ratios[String(settings.ratioId || '3:4')] || ratios['3:4'];
      const typography = {
        fontSize: Number(settings.fontSize),
        lineHeight: Number(settings.lineHeight),
        pagePadding: Number(settings.pagePadding),
      };
      result = await renderPages(cardDoc, {
        theme,
        size,
        typography,
        resolveImageSrc: createResolver(resources),
        resources,
        document: ownerDoc,
        styleConsumer,
        styleId,
        pageNumberEnabled: settings.pageNumberEnabled !== false,
        watermarkText: String(settings.watermarkText || ''),
        cover: coverFields && isCoverUsable(coverFields) ? { fields: coverFields } : undefined,
      });
      if (!result || !result.ok || !Array.isArray(result.pages)) {
        throw new Error('卡片排版失败，无法创建发布图片');
      }

      return {
        result,
        size,
        pixelSize: computeSize(size, CARD_PUBLISH_CAPTURE_SCALE),
        dispose,
      };
    } catch (error) {
      dispose();
      if (signal?.aborted && !isAbortError(error)) throw abortError();
      throw error;
    }
  }

  /**
   * @param {HTMLElement} target
   * @param {number} pixelRatio
   * @param {AbortSignal | undefined} signal
   * @returns {Promise<Blob>}
   */
  async function captureTarget(target, pixelRatio, signal) {
    const blob = await capture(target, {
      library: captureLibraries[0],
      pixelRatio,
      signal,
    });
    if (signal?.aborted) throw abortError();
    return blob;
  }

  /**
   * @param {Record<string, any>} context
   * @param {{
   *   pageIds: string[],
   *   signal?: AbortSignal,
   *   onPage: (item: any) => Promise<void>|void,
   *   onProgress?: (event: Record<string, any>) => void,
   * }} runOptions
   */
  async function run(context, runOptions) {
    const pageIds = Array.isArray(runOptions?.pageIds) ? runOptions.pageIds.map(String) : [];
    if (pageIds.length === 0) throw new Error('没有选择要发布的卡片页');
    const signal = runOptions?.signal;
    const onPage = runOptions?.onPage;
    if (typeof onPage !== 'function') throw new Error('卡片发布缺少逐页上传回调');
    if (signal?.aborted) throw abortError();

    const renderSession = await prepare(context, {
      signal,
      total: pageIds.length,
      onProgress: runOptions.onProgress,
    });
    try {
      let count = 0;
      for (let index = 0; index < pageIds.length; index += 1) {
        if (signal?.aborted) throw abortError();
        const pageId = pageIds[index];
        runOptions.onProgress?.({
          stage: 'capturing',
          current: index + 1,
          total: pageIds.length,
          pageId,
        });
        const target = getPageTarget(renderSession.result, pageId);
        if (!(target instanceof HTMLElement)) {
          throw new Error(pageId === 'cover'
            ? '封面页未渲染，无法发布'
            : `第 ${pageId} 页未渲染，无法发布`);
        }
        const blob = await captureTarget(target, CARD_PUBLISH_CAPTURE_SCALE, signal);
        const contentHash = await hashBlob(blob);
        const item = {
          pageId,
          ordinal: index + 1,
          blob,
          bytes: blob.size,
          width: renderSession.pixelSize.width,
          height: renderSession.pixelSize.height,
          fingerprint: buildFingerprint(context.sourcePath, context.layoutKey, pageId, contentHash),
          isCover: index === 0,
        };
        try {
          await onPage(item);
        } finally {
          // 上传层使用 Blob 后立即断开引用；不把整批 Blob 留在桥接层。
          item.blob = null;
        }
        count += 1;
      }
      return { ok: true, count };
    } catch (error) {
      if (signal?.aborted && !isAbortError(error)) throw abortError();
      throw error;
    } finally {
      renderSession.dispose();
    }
  }

  /**
   * 打开一次可复用的封面预览渲染会话：只排版一次，按需捕获任意已选页。
   * 调用方必须在弹窗关闭或提交时 dispose。
   * @param {Record<string, any>} context
   * @param {{ signal?: AbortSignal }} [openOptions]
   */
  async function openPreview(context, openOptions = {}) {
    const signal = openOptions.signal;
    const pageCount = Array.isArray(context.allPageIds) ? context.allPageIds.length : 0;
    const renderSession = await prepare(context, { signal, total: pageCount });
    let disposed = false;

    return {
      pixelSize: renderSession.pixelSize,
      /**
       * @param {string} pageId
       * @param {{ pixelRatio?: number, signal?: AbortSignal }} [captureOptions]
       * @returns {Promise<{ blob: Blob, width: number, height: number, pageId: string }>}
       */
      async capturePage(pageId, captureOptions = {}) {
        if (disposed) throw new Error('封面预览已释放');
        const target = getPageTarget(renderSession.result, pageId);
        if (!(target instanceof HTMLElement)) {
          throw new Error(pageId === 'cover' ? '封面页未渲染' : `第 ${pageId} 页未渲染`);
        }
        const pixelRatio = Number(captureOptions.pixelRatio) > 0
          ? Number(captureOptions.pixelRatio)
          : 1;
        const blob = await captureTarget(target, pixelRatio, captureOptions.signal || signal);
        const size = computeSize(renderSession.size, pixelRatio);
        return { blob, width: size.width, height: size.height, pageId };
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        renderSession.dispose();
      },
    };
  }

  return { run, openPreview };
}

/** @type {CardPublishBridgeMethodsContract & ThisType<AppleStyleViewContract>} */
export const cardPublishBridgeMethods = {
  /**
   * 冻结发布上下文。版本不匹配时返回明确 reason，不拿旧预览发布。
   * @returns {{ ok: true, context: Record<string, any> } | { ok: false, reason: string }}
   */
  createCardPublishContext() {
    const state = viewState(this);
    const outcome = state.cardPreviewOutcome;
    const pending = state.cardPreviewPendingInput;
    const session = typeof state.getCardSettingsSession === 'function'
      ? state.getCardSettingsSession()
      : null;
    if (!outcome || outcome.ok !== true || !pending || !session) {
      return { ok: false, reason: 'not-ready' };
    }
    const outcomeSourcePath = String(outcome.sourcePath || '');
    if (outcomeSourcePath && outcomeSourcePath !== String(pending.sourcePath || '')) {
      return { ok: false, reason: 'version-changed' };
    }
    const layoutKey = typeof session.currentLayoutKey === 'function'
      ? String(session.currentLayoutKey() || '')
      : '';
    if (!layoutKey || String(outcome.layoutKey || '') !== layoutKey) {
      return { ok: false, reason: 'version-changed' };
    }
    const settings = typeof state.getCurrentCardLayoutSettings === 'function'
      ? state.getCurrentCardLayoutSettings()
      : {};
    const allPageIds = listCardExportPageIds(outcome);
    if (allPageIds.length === 0) return { ok: false, reason: 'no-pages' };
    const coverFields = settings.coverEnabled === true && typeof session.getCoverFields === 'function'
      ? session.getCoverFields()
      : null;
    const ownerDoc = state.containerEl?.ownerDocument || (typeof window !== 'undefined' ? window.document : undefined);
    return {
      ok: true,
      context: {
        markdown: String(pending.markdown || ''),
        sourcePath: String(pending.sourcePath || ''),
        sourcePathKey: String(pending.sourcePathKey || ''),
        layoutKey,
        settings,
        coverFields,
        aiDefaults: state.plugin?.settings?.ai || {},
        allPageIds,
        hasCover: allPageIds[0] === 'cover',
        pageCount: allPageIds.filter((pageId) => pageId !== 'cover').length,
        cardDoc: outcome.cardDoc || null,
        app: state.app,
        document: ownerDoc,
      },
    };
  },

  /**
   * 生产桥接入口：由 AppleStyleView 注入 app / ownerDocument。
   * @param {Record<string, any>} context
   * @param {{ pageIds: string[], signal?: AbortSignal, onPage: Function, onProgress?: Function }} options
   */
  async runCardPublishBridge(context, options) {
    const state = viewState(this);
    const bridge = createCardPublishBridge({
      app: state.app,
      document: state.containerEl?.ownerDocument || (typeof window !== 'undefined' ? window.document : undefined),
    });
    return bridge.run(context, options);
  },

  /**
   * 打开一次封面预览会话，只排版一次；弹窗关闭或提交时由 action 释放。
   * @param {Record<string, any>} context
   * @param {{ signal?: AbortSignal }} [options]
   */
  async openCardPublishCoverPreview(context, options = {}) {
    const state = viewState(this);
    const bridge = createCardPublishBridge({
      app: state.app,
      document: state.containerEl?.ownerDocument || (typeof window !== 'undefined' ? window.document : undefined),
    });
    return bridge.openPreview(context, options);
  },
};

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- reason: resume typed linting after view bridge */
