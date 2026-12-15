export const CARD_IMAGE_NOTE_MAX_IMAGES = 18;
export const CARD_IMAGE_NOTE_MAX_TITLE_LENGTH = 20;
export const CARD_IMAGE_NOTE_MAX_DESC_LENGTH = 1000;
export const CARD_IMAGE_NOTE_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const CARD_IMAGE_NOTE_MAX_TOTAL_BYTES = 24 * 1024 * 1024;
export const CARD_IMAGE_NOTE_MAX_TRANSPORT_BYTES = 36 * 1024 * 1024;

/** @typedef {{ blob: Blob, pageId?: string, ordinal?: number, width?: number, height?: number }} CardImageNoteImage */

/** @param {unknown} value */
function getPointLength(value) {
  return Array.from(String(value || '')).length;
}

/** @param {unknown} input */
export function validateCardImageNoteInput(input = {}) {
  const source = input && typeof input === 'object' ? /** @type {Record<string, unknown>} */ (input) : {};
  const title = typeof source.title === 'string' ? source.title.trim() : '';
  const desc = typeof source.desc === 'string' ? source.desc : '';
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
