/*
## 核心功能

卡片发布图片体积处理：提供同尺寸转 JPEG 的通用编码器；微信卡片超过单张 10MB 时
按固定质量序列转 JPEG，不缩小分辨率、不静默丢弃页面，最低质量仍超限则明确失败。

## 输入

PNG Blob、目标上限、可选 Document / AbortSignal，以及测试可注入的解码、Canvas 与签名校验依赖。

## 输出

`encodeCardImageAsJpeg()` / `optimizeCardPublishImage()` →
`{ blob, originalBytes, finalBytes, width, height, quality, mimeType, optimized }`；
失败时抛 `CardPublishImageError`，由草稿编排层补页码与用户文案。

## 定位

位于 services/，只负责单张图片的体积处理；不依赖 Obsidian、界面状态或微信 API。

## 依赖

`./dom-utils.js` 的 active document；`./card-publish-model.js` 的 10MB 上限。

## 维护规则

- `optimizeCardPublishImage` 只在超过微信 10MB 上限时转换；未超限原样返回。
- `encodeCardImageAsJpeg` 供指定输出格式的平台强制转换，可由调用方传入底色与质量序列。
- 不改变像素尺寸；JPEG 绘制前必须填不透明底色，避免透明 PNG 变黑。
- 输出必须校验 JPEG 签名；最低质量仍超限时不得继续上传。
*/

import { CARD_PUBLISH_MAX_IMAGE_BYTES } from './card-publish-model.js';
import { getActiveDocument } from './dom-utils.js';

export const CARD_PUBLISH_JPEG_QUALITIES = Object.freeze([0.92, 0.88, 0.84, 0.8, 0.75]);
export const CARD_PUBLISH_JPEG_MIME_TYPE = 'image/jpeg';
const DEFAULT_JPEG_BACKGROUND = '#ffffff';

export class CardPublishImageError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, cause?: unknown, originalBytes?: number, finalBytes?: number, maxBytes?: number }} [options]
   */
  constructor(message, options = {}) {
    super(message);
    this.name = 'CardPublishImageError';
    this.code = options.code || 'image-optimization-failed';
    this.cause = options.cause;
    this.originalBytes = Number(options.originalBytes) || 0;
    this.finalBytes = Number(options.finalBytes) || 0;
    this.maxBytes = Number(options.maxBytes) || 0;
  }
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function formatByteLimit(bytes) {
  const mib = bytes / 1024 / 1024;
  const fractionDigits = mib >= 10 ? 1 : 2;
  return `${mib.toFixed(fractionDigits).replace(/\.?0+$/, '')} MiB`;
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function normalizeMaxBytes(value, fallback) {
  const maxBytes = Number(value) > 0 ? Number(value) : fallback;
  if (!Number.isFinite(maxBytes) || maxBytes < 1) {
    throw new CardPublishImageError('图片体积上限无效', {
      code: 'invalid-max-bytes',
    });
  }
  return Math.floor(maxBytes);
}

/**
 * @param {unknown} qualities
 * @returns {number[]}
 */
function normalizeJpegQualities(qualities) {
  const source = Array.isArray(qualities) ? qualities : CARD_PUBLISH_JPEG_QUALITIES;
  const normalized = source.map(Number);
  if (!normalized.length || normalized.some((quality) => !Number.isFinite(quality) || quality <= 0 || quality > 1)) {
    throw new CardPublishImageError('JPEG 质量序列无效', {
      code: 'invalid-jpeg-qualities',
    });
  }
  return normalized;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeBackground(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_JPEG_BACKGROUND;
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isAbortError(error) {
  return Boolean(error && typeof error === 'object' && /** @type {{name?:string}} */ (error).name === 'AbortError');
}

/**
 * @param {AbortSignal | undefined} signal
 */
function throwIfAborted(signal) {
  if (signal?.aborted) {
    const error = new Error('image optimization aborted');
    error.name = 'AbortError';
    throw error;
  }
}
/**
 * @param {unknown} blob
 * @returns {boolean}
 */
function isBlobLike(blob) {
  return Boolean(blob && typeof blob === 'object'
    && typeof (/** @type {{size?:unknown}} */ (blob)).size === 'number'
    && typeof (/** @type {{slice?:unknown}} */ (blob)).slice === 'function');
}

/**
 * @param {Blob} blob
 * @param {number} length
 * @returns {Promise<Uint8Array>}
 */
async function readBlobPrefix(blob, length) {
  const sliced = blob.slice(0, length);
  if (typeof sliced.arrayBuffer === 'function') {
    return new Uint8Array(await sliced.arrayBuffer());
  }
  if (typeof Response === 'function') {
    return new Uint8Array(await new Response(sliced).arrayBuffer());
  }
  throw new CardPublishImageError('当前环境无法读取图片字节', {
    code: 'image-read-failed',
  });
}

/**
 * @param {Blob} blob
 * @returns {Promise<void>}
 */
async function assertJpegSignature(blob) {
  const bytes = await readBlobPrefix(blob, 3);
  if (bytes.length !== 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    throw new CardPublishImageError('Canvas 输出的 JPEG 文件签名无效', {
      code: 'invalid-jpeg-signature',
    });
  }
}

/**
 * @param {Blob} blob
 * @param {{ document: Document }} options
 * @returns {Promise<{ image: CanvasImageSource, width: number, height: number, dispose: () => void }>}
 */
async function defaultDecodeImage(blob, options) {
  const doc = options.document;
  const view = doc?.defaultView;
  const urlApi = view?.URL;
  const ImageCtor = view?.Image;
  if (!urlApi || typeof urlApi.createObjectURL !== 'function'
    || typeof urlApi.revokeObjectURL !== 'function' || typeof ImageCtor !== 'function') {
    throw new CardPublishImageError('当前环境缺少图片解码能力', {
      code: 'no-image-decoder',
    });
  }

  const objectUrl = urlApi.createObjectURL(blob);
  const image = new ImageCtor();
  try {
    await new Promise((resolve, reject) => {
      image.onload = () => resolve(undefined);
      image.onerror = () => reject(new CardPublishImageError('卡片图片解码失败', {
        code: 'image-decode-failed',
      }));
      image.src = objectUrl;
    });
    const width = Number(image.naturalWidth || image.width) || 0;
    const height = Number(image.naturalHeight || image.height) || 0;
    if (width <= 0 || height <= 0) {
      throw new CardPublishImageError('无法获取卡片图片尺寸', {
        code: 'image-size-unavailable',
      });
    }
    return {
      image,
      width,
      height,
      dispose: () => {
        try {
          image.src = '';
        } catch {
          // 图片已释放
        }
        urlApi.revokeObjectURL(objectUrl);
      },
    };
  } catch (error) {
    urlApi.revokeObjectURL(objectUrl);
    throw error;
  }
}

/**
 * @param {Document} doc
 * @param {number} width
 * @param {number} height
 * @returns {{ canvas: HTMLCanvasElement, context: CanvasRenderingContext2D }}
 */
function defaultCreateCanvas(doc, width, height) {
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new CardPublishImageError('无法创建 Canvas 2D 上下文', {
      code: 'no-canvas-context',
    });
  }
  return { canvas, context };
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {string} mimeType
 * @param {number} quality
 * @returns {Promise<Blob>}
 */
function defaultCanvasToBlob(canvas, mimeType, quality) {
  if (typeof canvas?.toBlob !== 'function') {
    return Promise.reject(new CardPublishImageError('当前环境不支持 Canvas 图片转换', {
      code: 'no-canvas-to-blob',
    }));
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new CardPublishImageError('Canvas 未生成图片数据', {
          code: 'empty-canvas-output',
        }));
        return;
      }
      resolve(blob);
    }, mimeType, quality);
  });
}

/**
 * @param {Blob} blob
 * @param {{
 *   maxBytes?: number,
 *   document?: Document,
 *   signal?: AbortSignal,
 *   backgroundColor?: string,
 *   qualities?: readonly number[],
 *   decodeImage?: (blob: Blob, options: { document: Document }) => Promise<{ image: CanvasImageSource, width: number, height: number, dispose?: () => void }>,
 *   createCanvas?: (document: Document, width: number, height: number) => { canvas: HTMLCanvasElement, context: CanvasRenderingContext2D },
 *   canvasToBlob?: (canvas: HTMLCanvasElement, mimeType: string, quality: number) => Promise<Blob>,
 *   assertJpegSignature?: (blob: Blob) => Promise<void>,
 * }} [options]
 * @returns {Promise<{
 *   blob: Blob,
 *   originalBytes: number,
 *   finalBytes: number,
 *   width: number,
 *   height: number,
 *   quality: number | null,
 *   mimeType: string,
 *   optimized: boolean,
 * }>}
 */
export async function encodeCardImageAsJpeg(blob, options = {}) {
  if (!isBlobLike(blob)) {
    throw new CardPublishImageError('卡片图片缺失或无效', {
      code: 'invalid-image',
    });
  }
  const originalBytes = Number(blob.size) || 0;
  const maxBytes = normalizeMaxBytes(options.maxBytes, CARD_PUBLISH_MAX_IMAGE_BYTES);
  const qualities = normalizeJpegQualities(options.qualities);
  const backgroundColor = normalizeBackground(options.backgroundColor);
  throwIfAborted(options.signal);
  const doc = options.document || getActiveDocument();
  if (!doc) {
    throw new CardPublishImageError('当前环境缺少图片压缩能力', {
      code: 'no-document',
      originalBytes,
    });
  }

  const decodeImage = options.decodeImage || defaultDecodeImage;
  const createCanvas = options.createCanvas || defaultCreateCanvas;
  const canvasToBlob = options.canvasToBlob || defaultCanvasToBlob;
  const verifySignature = options.assertJpegSignature || assertJpegSignature;
  let decoded = null;

  try {
    decoded = await decodeImage(blob, { document: doc });
    throwIfAborted(options.signal);
    const width = Number(decoded?.width) || 0;
    const height = Number(decoded?.height) || 0;
    if (!decoded?.image || width <= 0 || height <= 0) {
      throw new CardPublishImageError('无法解码卡片图片尺寸', {
        code: 'image-size-unavailable',
        originalBytes,
      });
    }

    const { canvas, context } = createCanvas(doc, width, height);
    if (!context || typeof context.drawImage !== 'function') {
      throw new CardPublishImageError('无法绘制卡片图片', {
        code: 'no-canvas-context',
        originalBytes,
      });
    }
    context.fillStyle = backgroundColor;
    context.fillRect(0, 0, width, height);
    context.drawImage(decoded.image, 0, 0, width, height);

    /** @type {Blob | null} */
    let lastBlob = null;
    for (const quality of qualities) {
      throwIfAborted(options.signal);
      const output = await canvasToBlob(canvas, CARD_PUBLISH_JPEG_MIME_TYPE, quality);
      throwIfAborted(options.signal);
      if (!output || typeof output.size !== 'number') {
        throw new CardPublishImageError('Canvas 未生成有效 JPEG', {
          code: 'empty-canvas-output',
          originalBytes,
        });
      }
      const mimeType = String(output.type || '').toLowerCase();
      if (mimeType && mimeType !== CARD_PUBLISH_JPEG_MIME_TYPE) {
        throw new CardPublishImageError(`Canvas 输出格式错误：预期 JPEG，实际 ${mimeType}`, {
          code: 'invalid-jpeg-mime',
          originalBytes,
        });
      }
      await verifySignature(output);
      lastBlob = output;
      if (output.size <= maxBytes) {
        return {
          blob: output,
          originalBytes,
          finalBytes: output.size,
          width,
          height,
          quality,
          mimeType: CARD_PUBLISH_JPEG_MIME_TYPE,
          optimized: true,
        };
      }
    }

    throw new CardPublishImageError(`压缩到最低 JPEG 质量后仍超过单张 ${formatByteLimit(maxBytes)} 限制`, {
      code: 'image-too-large-after-compression',
      originalBytes,
      finalBytes: lastBlob?.size || 0,
      maxBytes,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (error instanceof CardPublishImageError) throw error;
    const message = error instanceof Error ? error.message : String(error || '未知错误');
    throw new CardPublishImageError(`图片体积处理失败：${message}`, {
      code: 'image-optimization-failed',
      cause: error,
      originalBytes,
      maxBytes,
    });
  } finally {
    try {
      decoded?.dispose?.();
    } catch {
      // 图片节点可能已被宿主释放
    }
  }
}

/**
 * 微信卡片图片超过单张上限时，按固定质量序列同尺寸转 JPEG；未超限原样返回。
 * @param {Blob} blob
 * @param {Parameters<typeof encodeCardImageAsJpeg>[1]} [options]
 */
export async function optimizeCardPublishImage(blob, options = {}) {
  if (!isBlobLike(blob)) {
    throw new CardPublishImageError('卡片图片缺失或无效', {
      code: 'invalid-image',
    });
  }
  const originalBytes = Number(blob.size) || 0;
  const maxBytes = normalizeMaxBytes(options.maxBytes, CARD_PUBLISH_MAX_IMAGE_BYTES);
  if (originalBytes <= maxBytes) {
    return {
      blob,
      originalBytes,
      finalBytes: originalBytes,
      width: 0,
      height: 0,
      quality: null,
      mimeType: String(blob.type || ''),
      optimized: false,
    };
  }
  return encodeCardImageAsJpeg(blob, {
    ...options,
    maxBytes,
    backgroundColor: DEFAULT_JPEG_BACKGROUND,
    qualities: CARD_PUBLISH_JPEG_QUALITIES,
  });
}
