/*
## 核心功能

卡片发布草稿编排：逐页接收渲染图片、10MB 预检与 JPEG 降级、账号隔离上传、
media_id 收集、newspic 草稿创建，以及 failed / uncertain 错误分类。

## 输入

公众号账号、微信 API、标题/配文、视图上传缓存、页面总数、取消信号和进度回调；
图片由 `card-publish-bridge` 逐页送进 `addImage`。

## 输出

`createCardPublishDraftSession()`：`addImage(item)` / `createDraft()` / `getMediaIds()`；
`CardPublishError` 带 `state`，供 UI 区分普通失败、取消和结果不确定。

## 定位

位于 services/，是卡片发布业务编排层；不依赖 DOM，上传复用贴图解析器，草稿复用 wechat-sync。

## 维护规则

- 不把全部图片 Blob 收进数组；调用方逐页传入，上传完成后由 bridge 释放。
- `draft/add` 业务请求不得自动重试；超时、5xx、解析失败一律标记 uncertain。
- 10MB 是单张永久图片素材上限；超限先同尺寸转 JPEG，最低质量仍超限才阻断。
*/

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- reason: 动态账号、缓存与微信 API 记录以运行时形状持有，上传契约由单测约束 */

import {
  createRenderStickerImageItem,
} from './sticker-image-items.js';
import { resolveStickerMediaId } from './sticker-media-resolver.js';
import { syncStickerDraft } from './wechat-sync.js';
import {
  CARD_PUBLISH_DEFAULT_COVER_CROP_ANCHOR,
  CARD_PUBLISH_MAX_IMAGES,
  CARD_PUBLISH_MAX_IMAGE_BYTES,
  CARD_PUBLISH_MAX_TITLE_LENGTH,
  buildCardPublishCoverInfo,
  getCardPublishPageLabel,
} from './card-publish-model.js';
import {
  CardPublishImageError,
  optimizeCardPublishImage,
} from './card-publish-image.js';

export { CARD_PUBLISH_MAX_IMAGE_BYTES };

/**
 * 卡片发布错误：state 为 failed | canceled | uncertain。
 */
export class CardPublishError extends Error {
  /**
   * @param {string} message
   * @param {{ state?: 'failed'|'canceled'|'uncertain', pageId?: string, cause?: unknown }} [options]
   */
  constructor(message, options = {}) {
    super(message);
    this.name = 'CardPublishError';
    this.state = options.state || 'failed';
    this.pageId = options.pageId || '';
    this.cause = options.cause;
  }
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isAbortError(error) {
  return Boolean(error && typeof error === 'object' && /** @type {{name?:string}} */ (error).name === 'AbortError');
}

/**
 * 微信明确返回业务错误时是 failed；网络超时 / 5xx / 响应解析失败是 uncertain。
 * `createDraft` 的格式为 `创建草稿失败: <errmsg> (<errcode>)`；`N/A` 表示没有明确错误码。
 * @param {unknown} error
 * @returns {boolean}
 */
export function isExplicitDraftFailure(error) {
  const record = /** @type {{isFatal?:boolean, message?:string, state?:string}} */ (error || {});
  if (record.state === 'failed') return true;
  if (record.isFatal) return true;
  const message = String(record.message || '');
  if (!message) return false;
  if (/(?:标题|配文|文案).*(?:不能为空|不能超过)/u.test(message)) return true;
  if (/(?:至少需要|最多支持)/u.test(message)) return true;
  if (/(?:创建草稿失败|微信API报错):/u.test(message)) {
    return /\((?!N\/A)\d+\)/u.test(message);
  }
  return false;
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function formatBytes(bytes) {
  return `${(Number(bytes || 0) / (1024 * 1024)).toFixed(1)}MB`;
}

/**
 * @param {unknown} error
 * @returns {CardPublishError}
 */
function toDraftError(error) {
  if (error instanceof CardPublishError) return error;
  if (isAbortError(error)) {
    return new CardPublishError('已取消创建草稿', { state: 'canceled', cause: error });
  }
  const message = error instanceof Error ? error.message : String(error || '未知错误');
  if (isExplicitDraftFailure(error)) {
    return new CardPublishError(`创建草稿失败：${message}`, { state: 'failed', cause: error });
  }
  return new CardPublishError(
    `草稿创建结果不确定：${message}。请先到公众号草稿箱确认，避免重复创建。`,
    { state: 'uncertain', cause: error },
  );
}

/**
 * 创建一次卡片发布草稿会话。调用方逐页 `addImage`，最后 `createDraft`。
 * @param {{
 *   account: object,
 *   api: import('./wechat-sync.js').StickerApiLike & { uploadCover: (blob: unknown) => Promise<{ media_id?: unknown }> },
 *   title: string,
 *   content: string,
 *   cache?: Map<string, string>,
 *   expectedTotal?: number,
 *   signal?: AbortSignal,
 *   document?: Document,
 *   coverCropAnchor?: 'top'|'center'|'bottom',
 *   imageOptimizer?: typeof optimizeCardPublishImage,
 *   onProgress?: (event: { stage: 'optimizing'|'uploading', current: number, total: number, pageId: string, ordinal: number, bytes?: number }) => void,
 * }} options
 */
export function createCardPublishDraftSession(options) {
  const {
    account,
    api,
    title,
    content,
    cache = new Map(),
    expectedTotal = 0,
    signal,
    document: activeDocument = null,
    coverCropAnchor = CARD_PUBLISH_DEFAULT_COVER_CROP_ANCHOR,
    imageOptimizer = optimizeCardPublishImage,
    onProgress,
  } = options;

  /** @type {string[]} */
  const mediaIds = [];
  /** @type {Map<string, string>} */
  const mediaIdByFingerprint = new Map();
  /** @type {Array<Record<string, any>>} */
  const imageOptimizations = [];
  let firstImageWidth = 0;
  let firstImageHeight = 0;

  /**
   * @param {unknown} error
   * @param {{ ordinal:number, pageId:string, pageLabel:string }} item
   * @returns {CardPublishError}
   */
  function toImageError(error, item) {
    if (error instanceof CardPublishError) return error;
    if (isAbortError(error)) {
      return new CardPublishError('已取消创建草稿', { state: 'canceled', cause: error });
    }
    const message = error instanceof Error ? error.message : String(error || '未知错误');
    if (error instanceof CardPublishImageError && error.code === 'image-too-large-after-compression') {
      return new CardPublishError(
        `第 ${item.ordinal} 张（${item.pageLabel}）压缩到最低 JPEG 质量后仍超过微信单张 10MB 限制`
          + `（最终约 ${formatBytes(error.finalBytes)}）`,
        { state: 'failed', pageId: item.pageId, cause: error },
      );
    }
    return new CardPublishError(
      `第 ${item.ordinal} 张（${item.pageLabel}）图片体积处理失败：${message}`,
      { state: 'failed', pageId: item.pageId, cause: error },
    );
  }

  return {
    /**
     * 接收一页渲染图；上传成功后才进入 mediaIds。
     * @param {{ pageId: string, ordinal: number, blob: Blob, fingerprint: string, width?: number, height?: number }} item
     * @returns {Promise<string>}
     */
    async addImage(item) {
      if (signal?.aborted) {
        throw new CardPublishError('已取消创建草稿', { state: 'canceled' });
      }
      if (!item || !item.blob || typeof item.blob.size !== 'number') {
        throw new CardPublishError('卡片图片缺失或无效', { state: 'failed', pageId: item?.pageId });
      }
      if (mediaIds.length >= CARD_PUBLISH_MAX_IMAGES) {
        throw new CardPublishError(`最多支持 ${CARD_PUBLISH_MAX_IMAGES} 张图片`, { state: 'failed' });
      }
      const pageLabel = getCardPublishPageLabel(item.pageId);
      const previous = mediaIdByFingerprint.get(item.fingerprint);
      if (previous) return previous;

      const needsOptimization = item.blob.size > CARD_PUBLISH_MAX_IMAGE_BYTES;
      if (needsOptimization) {
        onProgress?.({
          stage: 'optimizing',
          current: item.ordinal,
          total: expectedTotal || item.ordinal,
          pageId: item.pageId,
          ordinal: item.ordinal,
          bytes: item.blob.size,
        });
      }

      /** @type {Record<string, any>} */
      let optimized;
      try {
        optimized = needsOptimization
          ? await imageOptimizer(item.blob, {
              maxBytes: CARD_PUBLISH_MAX_IMAGE_BYTES,
              document: activeDocument,
              signal,
            })
          : {
              blob: item.blob,
              originalBytes: item.blob.size,
              finalBytes: item.blob.size,
              width: Number(item.width) || 0,
              height: Number(item.height) || 0,
              quality: null,
              mimeType: item.blob.type || '',
              optimized: false,
            };
      } catch (error) {
        throw toImageError(error, { ordinal: item.ordinal, pageId: item.pageId, pageLabel });
      }
      if (!optimized || !optimized.blob || typeof optimized.blob.size !== 'number') {
        throw new CardPublishError(`第 ${item.ordinal} 张（${pageLabel}）图片体积处理失败：缺少输出文件`, {
          state: 'failed',
          pageId: item.pageId,
        });
      }
      if (optimized.blob.size > CARD_PUBLISH_MAX_IMAGE_BYTES) {
        throw new CardPublishError(
          `第 ${item.ordinal} 张（${pageLabel}）超过微信单张 10MB 限制（约 ${formatBytes(optimized.blob.size)}）`,
          { state: 'failed', pageId: item.pageId },
        );
      }

      const optimizationTag = optimized.optimized
        ? `jpeg-q${optimized.quality}`
        : 'orig';
      const stickerItem = createRenderStickerImageItem({
        blob: optimized.blob,
        fingerprint: `${item.fingerprint}::${optimizationTag}`,
        name: pageLabel,
      });
      if (!stickerItem) {
        throw new CardPublishError(`第 ${item.ordinal} 张（${pageLabel}）缺少可上传内容`, {
          state: 'failed',
          pageId: item.pageId,
        });
      }

      const current = mediaIds.length + 1;
      onProgress?.({
        stage: 'uploading',
        current,
        total: expectedTotal || current,
        pageId: item.pageId,
        ordinal: item.ordinal,
      });
      const mediaId = await resolveStickerMediaId({
        item: stickerItem,
        account,
        api,
        srcToBlob: async () => {
          throw new Error('卡片渲染图片只支持 Blob 上传');
        },
        cache,
        index: item.ordinal,
      });
      if (mediaIds.length === 0) {
        firstImageWidth = Number(item.width || optimized.width) || 0;
        firstImageHeight = Number(item.height || optimized.height) || 0;
      }
      mediaIds.push(mediaId);
      mediaIdByFingerprint.set(item.fingerprint, mediaId);
      imageOptimizations.push({
        pageId: item.pageId,
        ordinal: item.ordinal,
        originalBytes: Number(optimized.originalBytes) || item.blob.size,
        finalBytes: Number(optimized.finalBytes) || optimized.blob.size,
        width: Number(optimized.width || item.width) || 0,
        height: Number(optimized.height || item.height) || 0,
        quality: optimized.optimized ? optimized.quality : null,
        mimeType: optimized.mimeType || optimized.blob.type || '',
        optimized: optimized.optimized === true,
      });
      return mediaId;
    },

    /**
     * 创建 newspic 草稿。图片必须已全部上传成功。
     * @returns {Promise<{ mediaId: string }>}
     */
    async createDraft() {
      if (signal?.aborted) {
        throw new CardPublishError('已取消创建草稿', { state: 'canceled' });
      }
      if (mediaIds.length === 0) {
        throw new CardPublishError('至少需要 1 张图片才能创建草稿', { state: 'failed' });
      }
      const coverInfo = buildCardPublishCoverInfo({
        width: firstImageWidth,
        height: firstImageHeight,
        anchor: coverCropAnchor,
      });
      try {
        const result = await syncStickerDraft({
          account,
          api,
          title,
          content,
          imageMediaIds: [...mediaIds],
          coverInfo,
          maxTitleLength: CARD_PUBLISH_MAX_TITLE_LENGTH,
          titleLabel: '微信卡片标题',
          contentLabel: '微信卡片配文',
        });
        if (!result || typeof result.mediaId !== 'string' || !result.mediaId) {
          throw new CardPublishError('草稿创建结果不确定：接口未返回 media_id。请先到公众号草稿箱确认。', {
            state: 'uncertain',
          });
        }
        return result;
      } catch (error) {
        throw toDraftError(error);
      }
    },

    /** @returns {string[]} */
    getMediaIds() {
      return [...mediaIds];
    },

    /** @returns {number} */
    getImageCount() {
      return mediaIds.length;
    },

    /** @returns {Array<Record<string, any>>} */
    getImageOptimizations() {
      return imageOptimizations.map((entry) => ({ ...entry }));
    },

    /** @returns {{ crop_percent_list: Array<Record<string, string>> } | null} */
    getCoverInfo() {
      return buildCardPublishCoverInfo({
        width: firstImageWidth,
        height: firstImageHeight,
        anchor: coverCropAnchor,
      });
    },
  };
}

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- reason: resume typed linting after card publish draft orchestration */
