import {
  CardPublishImageError,
  encodeCardImageAsJpeg,
} from './card-publish-image.js';
import { DEFAULT_CARD_THEME_ID, getCardTheme } from './card-themes.js';

export const CARD_IMAGE_NOTE_MAX_IMAGES = 18;
export const CARD_IMAGE_NOTE_MAX_TITLE_LENGTH = 20;
export const CARD_IMAGE_NOTE_MAX_DESC_LENGTH = 1000;
export const CARD_IMAGE_NOTE_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const CARD_IMAGE_NOTE_MAX_TOTAL_BYTES = 24 * 1024 * 1024;
export const CARD_IMAGE_NOTE_MAX_TRANSPORT_BYTES = 36 * 1024 * 1024;
export const CARD_IMAGE_NOTE_JPEG_QUALITIES = Object.freeze([0.92, 0.88, 0.84, 0.8]);
export const CARD_IMAGE_NOTE_JPEG_MIME_TYPE = 'image/jpeg';

/** @typedef {{ blob: Blob, pageId?: string, ordinal?: number, width?: number, height?: number }} CardImageNoteImage */

/** @param {unknown} value */
function getPointLength(value) {
  return Array.from(String(value || '')).length;
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isAbortError(error) {
  return Boolean(error && typeof error === 'object' && /** @type {{name?:string}} */ (error).name === 'AbortError');
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function formatMiB(bytes) {
  const mib = Number(bytes) / 1024 / 1024;
  return `${mib.toFixed(mib >= 10 ? 1 : 2).replace(/\.?0+$/, '')} MiB`;
}

/**
 * 给定最终页数时，单页预算必须同时满足单图 10 MiB 和整批 24 MiB。
 * @param {unknown} imageCount
 * @returns {number}
 */
export function getCardImageNotePageBudget(imageCount) {
  const count = Number(imageCount);
  if (!Number.isSafeInteger(count) || count < 1 || count > CARD_IMAGE_NOTE_MAX_IMAGES) {
    throw new Error(`请选择 1 至 ${CARD_IMAGE_NOTE_MAX_IMAGES} 张卡片`);
  }
  return Math.min(
    CARD_IMAGE_NOTE_MAX_IMAGE_BYTES,
    Math.floor(CARD_IMAGE_NOTE_MAX_TOTAL_BYTES / count),
  );
}

/**
 * JPEG 无透明通道；优先取主题底色，渐变取首个颜色，保证透明区域不露黑/白边。
 * @param {unknown} themeId
 * @returns {string}
 */
export function getCardImageNoteBackgroundColor(themeId) {
  const background = String(
    getCardTheme(String(themeId || DEFAULT_CARD_THEME_ID)).tokens.background || '',
  ).trim();
  if (background && !/(?:gradient|url)\s*\(/i.test(background)) return background;
  const match = background.match(/#[0-9a-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\)/i);
  return match?.[0] || '#ffffff';
}

/**
 * @param {unknown} context
 * @returns {string}
 */
export function getCardImageNoteThemeId(context) {
  const settings = context && typeof context === 'object'
    ? /** @type {{ settings?: unknown }} */ (context).settings
    : null;
  const themeId = settings && typeof settings === 'object'
    ? /** @type {{ themeId?: unknown }} */ (settings).themeId
    : '';
  return typeof themeId === 'string' ? themeId : '';
}

/**
 * 小红书图文专用：保持 3x 捕获尺寸，先按整批预算逐页转为高质量 JPEG。
 * @param {Blob} blob
 * @param {{
 *   imageCount: number,
 *   ordinal: number,
 *   themeId?: string,
 *   document?: Document,
 *   signal?: AbortSignal,
 *   encodeJpeg?: typeof encodeCardImageAsJpeg,
 * }} options
 * @returns {Promise<{
 *   blob: Blob,
 *   originalBytes: number,
 *   finalBytes: number,
 *   width: number,
 *   height: number,
 *   quality: number | null,
 *   mimeType: string,
 *   optimized: boolean,
 *   pageBudget: number,
 * }>}
 */
export async function encodeCardImageNoteImage(blob, options) {
  const imageCount = Number(options?.imageCount);
  const ordinal = Number(options?.ordinal);
  const pageBudget = getCardImageNotePageBudget(imageCount);
  if (!Number.isSafeInteger(ordinal) || ordinal < 1 || ordinal > imageCount) {
    throw new Error(`第 ${String(options?.ordinal ?? '')} 张卡片序号无效`);
  }
  const encodeJpeg = options?.encodeJpeg || encodeCardImageAsJpeg;
  try {
    const encoded = await encodeJpeg(blob, {
      maxBytes: pageBudget,
      document: options?.document,
      signal: options?.signal,
      backgroundColor: getCardImageNoteBackgroundColor(options?.themeId),
      qualities: CARD_IMAGE_NOTE_JPEG_QUALITIES,
    });
    if (!encoded?.blob || encoded.mimeType !== CARD_IMAGE_NOTE_JPEG_MIME_TYPE) {
      throw new CardPublishImageError('小红书卡片未生成有效 JPEG', {
        code: 'invalid-jpeg-output',
      });
    }
    return { ...encoded, pageBudget };
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (error instanceof CardPublishImageError && error.code === 'image-too-large-after-compression') {
      throw new CardPublishImageError(
        `第 ${ordinal} 张卡片压缩到最低 JPEG 质量后仍超过单页预算 ${formatMiB(pageBudget)}`
          + `（实际约 ${formatMiB(error.finalBytes)}）`,
        {
          code: error.code,
          cause: error,
          originalBytes: error.originalBytes,
          finalBytes: error.finalBytes,
          maxBytes: pageBudget,
        },
      );
    }
    const message = error instanceof Error ? error.message : String(error || '未知错误');
    throw new CardPublishImageError(`第 ${ordinal} 张卡片图片处理失败：${message}`, {
      code: error instanceof CardPublishImageError ? error.code : 'image-optimization-failed',
      cause: error,
      originalBytes: error instanceof CardPublishImageError ? error.originalBytes : Number(blob?.size) || 0,
      finalBytes: error instanceof CardPublishImageError ? error.finalBytes : 0,
      maxBytes: pageBudget,
    });
  }
}

/** @param {unknown} input */
export function validateCardImageNoteInput(input = {}) {
  const source = input && typeof input === 'object' ? /** @type {Record<string, unknown>} */ (input) : {};
  const title = typeof source.title === 'string' ? source.title.trim() : '';
  const desc = typeof source.desc === 'string' ? source.desc.trim() : '';
  const images = Array.isArray(source.images) ? /** @type {CardImageNoteImage[]} */ (source.images) : [];
  if (!title || getPointLength(title) > CARD_IMAGE_NOTE_MAX_TITLE_LENGTH) {
    throw new Error(`标题需为 1 至 ${CARD_IMAGE_NOTE_MAX_TITLE_LENGTH} 字`);
  }
  if (getPointLength(desc) > CARD_IMAGE_NOTE_MAX_DESC_LENGTH) {
    throw new Error(`配文不得超过 ${CARD_IMAGE_NOTE_MAX_DESC_LENGTH} 字`);
  }
  if (!images.length || images.length > CARD_IMAGE_NOTE_MAX_IMAGES) {
    throw new Error(`请选择 1 至 ${CARD_IMAGE_NOTE_MAX_IMAGES} 张卡片`);
  }
  return { title, desc, images };
}

/** @param {Blob} blob @returns {Promise<string>} */
async function encodeBlob(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

/**
 * @param {CardImageNoteImage[]} images
 * @param {{ blobToBase64?: (blob: Blob) => Promise<string> }} [options]
 * @returns {Promise<Array<{ id: string, filename: string, mimeType: string, size: number, width: number, height: number, base64: string }>>}
 */
export async function createCardImageNoteAssets(images, { blobToBase64 = encodeBlob } = {}) {
  const source = Array.isArray(images) ? images : [];
  if (!source.length || source.length > CARD_IMAGE_NOTE_MAX_IMAGES) {
    throw new Error(`请选择 1 至 ${CARD_IMAGE_NOTE_MAX_IMAGES} 张卡片`);
  }
  let totalBytes = 0;
  const assets = [];
  for (let index = 0; index < source.length; index += 1) {
    const image = source[index];
    const blob = image.blob;
    const mimeType = String(blob?.type || '').toLowerCase();
    if (!blob || !Number.isSafeInteger(blob.size) || blob.size <= 0 || !['image/png', 'image/jpeg'].includes(mimeType)) {
      throw new Error(`第 ${index + 1} 页不是有效的 PNG/JPEG 图片`);
    }
    if (blob.size > CARD_IMAGE_NOTE_MAX_IMAGE_BYTES) {
      throw new Error(`第 ${index + 1} 页超过单图 10 MiB 限制`);
    }
    totalBytes += blob.size;
    if (totalBytes > CARD_IMAGE_NOTE_MAX_TOTAL_BYTES) {
      throw new Error('本次卡片图片总量超过 24 MiB，请减少页面后重试');
    }
    const base64 = String(await blobToBase64(blob) || '');
    if (base64.length !== Math.ceil(blob.size / 3) * 4) {
      throw new Error(`第 ${index + 1} 页图片编码不完整`);
    }
    const extension = mimeType === 'image/png' ? 'png' : 'jpg';
    assets.push({
      id: `card-${String(index + 1).padStart(2, '0')}`,
      filename: `${String(index + 1).padStart(2, '0')}.${extension}`,
      mimeType,
      size: blob.size,
      width: Number(image.width) || 0,
      height: Number(image.height) || 0,
      base64,
    });
  }
  return assets;
}

/** @param {Array<Record<string, unknown>>} assets @param {{title?: string, desc?: string}} [metadata] */
export function getCardImageNoteTransportBytes(assets, metadata = {}) {
  const text = JSON.stringify({
    platforms: ['xiaohongshu'],
    source: 'obsidian',
    article: {
      title: metadata.title || '',
      publishFormat: 'image_note',
      desc: metadata.desc || '',
      cover: `asset://${String(assets[0]?.id || 'card')}`,
      assets,
    },
  });
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(text).length;
  return unescape(encodeURIComponent(text)).length;
}

/**
 * 格式化小红书图文不可用时的面向用户提示文案；支持时返回空字符串。
 * @param {{
 *   mobile?: boolean,
 *   forRetry?: boolean,
 *   enabled?: boolean,
 *   client?: Record<string, unknown> | null,
 *   edgeReviewPending?: boolean,
 *   edgePendingVersion?: string,
 * }} [options]
 * @returns {string}
 */
export function formatCardImageNoteHint(options = {}) {
  const forRetry = options.forRetry === true;
  if (options.mobile === true) {
    return forRetry
      ? '移动端无法连接配套浏览器插件。请在电脑端 Obsidian 和浏览器中使用小红书图文发布。'
      : '移动端无法连接配套浏览器插件。请在电脑端 Obsidian 与浏览器中使用小红书图文发布。微信公众号图片草稿和本地导出仍可使用。';
  }
  const client = options.client;
  if (options.enabled !== true || !client || client.status === 'disconnected') {
    return '尚未连接配套浏览器插件。请先在设置中开启“多平台同步”并确认浏览器扩展已连接。';
  }
  const capabilities = client.capabilities && typeof client.capabilities === 'object'
    ? /** @type {Record<string, unknown>} */ (client.capabilities)
    : null;
  if (capabilities?.xiaohongshuImageNote === true) return '';
  if (options.edgeReviewPending === true) {
    const rawVersion = typeof options.edgePendingVersion === 'string' ? options.edgePendingVersion.trim() : '';
    const versionLabel = rawVersion ? ` v${rawVersion.replace(/^v/i, '')}` : '';
    return `当前 Edge 浏览器扩展版本不支持小红书图文消息。新版本${versionLabel}正在 Edge 商店审核中，通过后会自动更新；请等待更新，暂勿切换其他渠道以免丢失本地记录。`;
  }
  return forRetry
    ? '当前配套浏览器插件版本不支持小红书图文消息，请升级到最新版本后重试。'
    : '当前配套浏览器插件版本不支持小红书图文消息，请升级到最新版本。';
}
