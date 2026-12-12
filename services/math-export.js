/*
## 核心功能

把宿主 MathJax CHTML 与旧 SVG 公式按导出目标转换成 PNG，供复制、草稿和
多平台 Bridge 使用。

## 输入

接收包含 `mjx-container` / 旧 `[data-owc-math]` 容器的 DOM、捕获函数、
缓存、资源预算与可选的已有 assets。

## 输出

输出 `findMathRoots`、`prepareMathContainersForCapture`、
`convertMathContainersToDataUrls`、`convertMathContainersToBridgeAssets`、
`assertNoMathContainers` 与错误契约。

## 定位

位于 services/，只负责“公式 DOM -> PNG -> 目标表示”的转换；不读取设置、
不决定发布渠道，也不写用户笔记。

## 依赖

关键依赖：`./math-capture.js`、`./math-export-error.js`、`./dom-utils.js`、
`./article-image-assets.js`。调用方通过 `pMap` 保证有界并发。

## 维护规则

- 所有公式捕获成功后才替换 DOM；失败不得留下半成品。
- CHTML 与旧 SVG 逐容器处理，不能做全局跳过。
- 多平台 Bridge 只能返回 `assets[]` 与 `asset://<id>`，不得内联 base64。
- 入参 assets 不可变；同 fingerprint 只生成一个 asset。
*/

import {
  DEFAULT_MAX_IMAGE_SIZE_BYTES,
  DEFAULT_MAX_TOTAL_IMAGE_SIZE_BYTES,
} from './article-image-assets.js';
import {
  DEFAULT_MATH_CAPTURE_PADDING,
  DEFAULT_MATH_CAPTURE_TIMEOUT_MS,
  DEFAULT_MATH_FONT_TIMEOUT_MS,
  DEFAULT_MATH_PIXEL_RATIO,
  applyStyles,
  captureMathInfo,
} from './math-capture.js';
import { getActiveDocument, getActiveWindow } from './dom-utils.js';
import { MathExportError } from './math-export-error.js';

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- reason: 本模块跨越宿主 DOM、动态 import 与 Bridge 动态对象边界，运行时类型由结构校验和测试保证 */

export {
  DEFAULT_MATH_PIXEL_RATIO,
  DEFAULT_MATH_CAPTURE_TIMEOUT_MS,
  DEFAULT_MATH_CAPTURE_PADDING,
  DEFAULT_MATH_FONT_TIMEOUT_MS,
};
export { MathExportError };

const MATH_SELECTOR = 'mjx-container, [data-owc-math]';
const MATH_IMAGE_ATTR = 'data-owc-math-image';

/**
 * @param {unknown} value
 * @returns {string}
 */
function toText(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * @param {unknown} root
 * @returns {root is Element}
 */
function isElementLike(root) {
  return Boolean(root)
    && typeof root === 'object'
    && typeof root['querySelector'] === 'function'
    && typeof root['querySelectorAll'] === 'function';
}

/**
 * @param {unknown} htmlOrRoot
 * @returns {boolean}
 */
export function containsMathContainers(htmlOrRoot) {
  if (typeof htmlOrRoot === 'string') {
    return /<mjx-container\b|\bdata-owc-math\s*=/i.test(htmlOrRoot);
  }
  if (!isElementLike(htmlOrRoot)) return false;
  return Boolean(htmlOrRoot.querySelector(MATH_SELECTOR));
}

/**
 * @param {string} html
 */
export function assertNoMathContainers(html) {
  if (containsMathContainers(String(html || ''))) {
    throw new MathExportError(
      'math_html_residue',
      '公式导出失败：导出结果仍残留公式容器，请重试或检查公式内容。',
    );
  }
}

/**
 * @param {Element} element
 * @returns {string}
 */
function readMathTex(element) {
  const tex = toText(element.getAttribute('data-owc-math-tex')).trim();
  if (tex) return tex;
  return toText(element.getAttribute('aria-label')).trim();
}

/**
 * @param {Element} element
 * @returns {string}
 */
function readMathValign(element) {
  const saved = toText(element.getAttribute('data-owc-math-valign')).trim();
  if (isSafeVerticalAlign(saved)) return saved;
  const win = getActiveWindow();
  try {
    const computed = win?.getComputedStyle?.(element)?.verticalAlign || '';
    if (isSafeVerticalAlign(computed)) return computed;
  } catch {
    // 继续使用兜底值
  }
  return 'middle';
}

/**
 * @param {Element} element
 * @returns {boolean}
 */
function inferBlockMath(element) {
  const displayAttr = [
    element.getAttribute('data-owc-math-display'),
    element.getAttribute('data-owc-math'),
    element.getAttribute('display'),
  ].map((value) => toText(value).trim().toLowerCase()).find(Boolean) || '';
  if (displayAttr === 'block' || displayAttr === 'true') return true;
  const style = toText(element.getAttribute('style'));
  if (/(?:^|;)\s*display\s*:\s*block(?:\s*!important)?\s*(?:;|$)/i.test(style)) return true;
  if (/(?:^|;)\s*display\s*:\s*(?:inline|inline-block)(?:\s*!important)?\s*(?:;|$)/i.test(style)) {
    return false;
  }
  return false;
}

/**
 * CHTML 判定采用保守策略：明确 CHTML / 含 mjx-math / 不含 SVG 都按 CHTML。
 * 只有 jax=SVG 且确实含 SVG 的容器才走旧 SVG 栅格化。
 *
 * @param {Element} element
 * @returns {boolean}
 */
function isChtmlContainer(element) {
  const jax = toText(element.getAttribute('jax')).trim().toLowerCase();
  if (jax === 'chtml') return true;
  if (element.querySelector('mjx-math')) return true;
  return !element.querySelector('svg');
}

/**
 * @param {Element} element
 * @param {boolean} isBlock
 * @param {string} valign
 * @param {'chtml'|'svg'} kind
 * @returns {{ element: Element, kind: 'chtml'|'svg', isBlock: boolean, tex: string, valign: string }}
 */
function createMathInfo(element, kind, isBlock = inferBlockMath(element), valign = readMathValign(element)) {
  return {
    element,
    kind,
    isBlock,
    tex: readMathTex(element),
    valign,
  };
}

/**
 * 找出本次需要转换的公式，CHTML 与旧 SVG 逐容器返回。
 *
 * @param {Element | Document | null | undefined} root
 * @returns {Array<{ element: Element, kind: 'chtml'|'svg', isBlock: boolean, tex: string, valign: string }>}
 */
export function findMathRoots(root) {
  if (!isElementLike(root)) return [];
  /** @type {Array<{ element: Element, kind: 'chtml'|'svg', isBlock: boolean, tex: string, valign: string }>} */
  const results = [];
  root.querySelectorAll(MATH_SELECTOR).forEach((element) => {
    const parentMath = element.parentElement?.closest?.(MATH_SELECTOR);
    if (parentMath) return;
    if (element.tagName?.toLowerCase() === 'mjx-container') {
      results.push(createMathInfo(element, isChtmlContainer(element) ? 'chtml' : 'svg'));
      return;
    }
    const hasSvg = element.tagName?.toLowerCase() === 'svg' || Boolean(element.querySelector?.('svg'));
    if (!hasSvg) return;
    results.push(createMathInfo(element, 'svg'));
  });
  return results;
}

/**
 * 记录展示模式与基线，幂等；真正的宽度/溢出重置在单次捕获内完成。
 *
 * @param {Element | Document | null | undefined} root
 */
export function prepareMathContainersForCapture(root) {
  if (!isElementLike(root)) return;
  findMathRoots(root).forEach(({ element, isBlock, valign }) => {
    if (!element.hasAttribute('data-owc-math-display')) {
      element.setAttribute('data-owc-math-display', isBlock ? 'block' : 'inline');
    }
    if (!element.hasAttribute('data-owc-math-valign') && !isBlock) {
      element.setAttribute('data-owc-math-valign', valign);
    }
  });
}

/**
 * @param {string} value
 * @returns {string}
 */
function hashText(value) {
  let hash = 0x811c9dc5;
  const source = String(value || '');
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * @param {{ kind: string, isBlock: boolean, tex: string, element: Element }} info
 * @param {Record<string, unknown>} options
 * @returns {string}
 */
function buildFingerprint(info, options) {
  const win = getActiveWindow();
  const doc = getActiveDocument();
  const mathVersion = toText(win?.['MathJax']?.['version']);
  const chtmlStyles = toText(doc?.getElementById?.('MJX-CHTML-styles')?.textContent);
  return hashText([
    info.kind,
    info.isBlock ? 'block' : 'inline',
    info.tex,
    info.element.getAttribute('style') || '',
    info.element.getAttribute('jax') || '',
    info.element.getAttribute('display') || '',
    toText(options.width),
    mathVersion,
    chtmlStyles.length,
    toText(options.cacheContext),
  ].join('|'));
}

/**
 * @param {Element} element
 */
function isOnlyMathChild(element) {
  const parent = element.parentElement;
  if (!parent || parent.tagName?.toLowerCase() !== 'p') return false;
  return Array.from(parent.childNodes).every((node) => {
    if (node === element) return true;
    if (node.nodeType === 3) return !/\S/.test(node.textContent || '');
    return false;
  });
}

/**
 * @param {string} value
 * @param {number} max
 */
function truncate(value, max) {
  const chars = Array.from(String(value || ''));
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('');
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function isSafeVerticalAlign(value) {
  return /^(?:baseline|sub|super|middle|top|text-top|bottom|text-bottom|[-+]?(?:\d*\.)?\d+(?:px|pt|em|rem|ex|ch|%)?)$/i.test(value);
}

/**
 * @param {string} value
 * @returns {string}
 */
function safeVerticalAlign(value) {
  return isSafeVerticalAlign(value) ? value : 'middle';
}

/**
 * @param {{ element: Element, kind: 'chtml'|'svg', isBlock: boolean, tex: string, valign: string }} info
 * @param {string} src
 * @param {{ width: number, height: number }} size
 * @param {string} fingerprint
 */
function replaceMathRoot(info, src, size, fingerprint) {
  const doc = getActiveDocument();
  if (!doc) {
    throw new MathExportError('math_capture_unavailable', '公式导出失败：当前文档不可用。');
  }
  const width = Math.max(1, Math.round(Number(size.width) || 0));
  const height = Math.max(1, Math.round(Number(size.height) || 0));
  const img = doc.createElement('img');
  img.setAttribute('src', src);
  img.setAttribute('alt', truncate(info.tex || `公式 ${fingerprint.slice(0, 8)}`, 80));
  img.setAttribute('role', 'img');
  img.setAttribute('width', String(width));
  img.setAttribute('height', String(height));
  img.setAttribute(MATH_IMAGE_ATTR, '1');
  img.setAttribute('data-owc-math-fingerprint', fingerprint);
  img.className = 'math-formula-image';

  if (info.isBlock) {
    const wrapper = doc.createElement('section');
    applyStyles(wrapper, {
      display: 'block',
      width: '100%',
      margin: '1em auto',
      textAlign: 'center',
      maxWidth: '100%',
    });
    applyStyles(img, {
      display: 'block',
      maxWidth: '100%',
      height: 'auto',
      margin: '0 auto',
    });
    wrapper.appendChild(img);
    if (isOnlyMathChild(info.element)) {
      info.element.parentElement.replaceWith(wrapper);
    } else {
      info.element.replaceWith(wrapper);
    }
    return;
  }

  applyStyles(img, {
    display: 'inline-block',
    verticalAlign: safeVerticalAlign(info.valign),
    maxWidth: '100%',
    height: 'auto',
    margin: '0 1px',
  });
  info.element.replaceWith(img);
}

/**
 * @template T
 * @param {T[]} items
 * @param {(item: T) => Promise<void>} mapper
 * @param {number} concurrency
 */
async function defaultPMap(items, mapper, concurrency = 3) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;
      await mapper(item);
    }
  });
  await Promise.all(workers);
}

/**
 * @param {Element} root
 * @param {number} width
 * @param {() => Promise<T>} task
 * @template T
 * @returns {Promise<T>}
 */
async function withMountedRoot(root, width, task) {
  if (root.isConnected) return task();
  const doc = getActiveDocument();
  if (!doc?.body) {
    throw new MathExportError('math_capture_unavailable', '公式导出失败：当前文档不可用。');
  }
  const mount = doc.createElement('div');
  applyStyles(mount, {
    position: 'fixed',
    left: '-99999px',
    top: '0',
    width: `${Number(width) || 760}px`,
    opacity: '1',
    pointerEvents: 'none',
    overflow: 'visible',
  });
  doc.body.appendChild(mount);
  mount.appendChild(root);
  try {
    return await task();
  } finally {
    if (root.parentElement === mount) mount.removeChild(root);
    mount.remove();
  }
}

/**
 * @param {Blob} blob
 * @param {Record<string, unknown>} options
 * @returns {Promise<string>}
 */
async function blobToDataUrl(blob, options) {
  if (typeof options.blobToDataUrl === 'function') {
    return String(await options.blobToDataUrl(blob) || '');
  }
  const win = getActiveWindow();
  const Reader = win?.FileReader;
  if (typeof Reader !== 'function') {
    throw new MathExportError('math_encode_failed', '公式图片编码失败：FileReader 不可用。');
  }
  const reader = new Reader();
  return new Promise((resolve, reject) => {
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new MathExportError('math_encode_failed', '公式图片编码失败。', reader.error));
    reader.readAsDataURL(blob);
  });
}

/**
 * @param {Blob} blob
 * @param {Record<string, unknown>} options
 * @returns {Promise<string>}
 */
async function blobToBase64(blob, options) {
  if (typeof options.blobToBase64 === 'function') {
    return String(await options.blobToBase64(blob) || '');
  }
  const dataUrl = await blobToDataUrl(blob, options);
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : '';
}

/**
 * 转换成复制/直连多平台使用的 data URL。DOM 只在全部捕获成功后替换。
 *
 * @param {Element} root
 * @param {Record<string, unknown>} [options]
 * @returns {Promise<{ converted: number }>}
 */
export async function convertMathContainersToDataUrls(root, options = {}) {
  if (!isElementLike(root)) return { converted: 0 };
  const roots = findMathRoots(root).map((info, index) => ({ info, index }));
  if (!roots.length) return { converted: 0 };
  return withMountedRoot(root, Number(options.width) || 760, async () => {
    prepareMathContainersForCapture(root);
    const pMap = typeof options.pMap === 'function' ? options.pMap : defaultPMap;
    const dataUrlCache = options.dataUrlCache instanceof Map ? options.dataUrlCache : null;
    /** @type {Map<string, Promise<{ blob: Blob, width: number, height: number, dataUrl: string }>>} */
    const inflight = new Map();
    /** @type {Array<{ info: ReturnType<typeof createMathInfo>, result: { width: number, height: number, dataUrl: string }, index: number }>} */
    const completed = [];
    await pMap(roots, async ({ info, index: itemIndex }) => {
      const fingerprint = buildFingerprint(info, options);
      const cached = dataUrlCache?.get(fingerprint);
      if (cached?.dataUrl) {
        completed.push({ info, result: cached, index: itemIndex });
        return;
      }
      if (!inflight.has(fingerprint)) {
        inflight.set(fingerprint, (async () => {
          const result = await captureMathInfo(info, options);
          const dataUrl = await blobToDataUrl(result.blob, options);
          if (!dataUrl.startsWith('data:image/png;base64,')) {
            throw new MathExportError('math_encode_failed', '公式图片编码失败。');
          }
          const value = { ...result, dataUrl };
          if (dataUrlCache) {
            dataUrlCache.set(fingerprint, {
              dataUrl,
              width: result.width,
              height: result.height,
            });
          }
          return value;
        })());
      }
      const result = await inflight.get(fingerprint);
      completed.push({ info, result, index: itemIndex });
    }, 3);
    completed.sort((left, right) => left.index - right.index);
    for (const { info, result } of completed) {
      replaceMathRoot(info, result.dataUrl, result, buildFingerprint(info, options));
    }
    return { converted: completed.length };
  });
}

/**
 * 转换成 Bridge assets，正文只写 `asset://<id>`。入参 assets 不被修改。
 *
 * @param {Element} root
 * @param {Record<string, unknown>} [options]
 * @returns {Promise<{ assets: unknown[], mathAssets: unknown[], converted: number }>}
 */
export async function convertMathContainersToBridgeAssets(root, options = {}) {
  const existingAssets = Array.isArray(options.assets) ? options.assets : [];
  if (!isElementLike(root)) return { assets: existingAssets.slice(), mathAssets: [], converted: 0 };
  const roots = findMathRoots(root).map((info, index) => ({ info, index }));
  if (!roots.length) return { assets: existingAssets.slice(), mathAssets: [], converted: 0 };
  return withMountedRoot(root, Number(options.width) || 760, async () => {
    prepareMathContainersForCapture(root);
    const pMap = typeof options.pMap === 'function' ? options.pMap : defaultPMap;
    /** @type {Map<string, Promise<{ blob: Blob, width: number, height: number, base64: string }>>} */
    const captured = new Map();
    /** @type {Array<{ info: ReturnType<typeof createMathInfo>, fingerprint: string, index: number }>} */
    const completed = [];
    await pMap(roots, async ({ info, index: itemIndex }) => {
      const fingerprint = buildFingerprint(info, options);
      if (!captured.has(fingerprint)) {
        captured.set(fingerprint, (async () => {
          const result = await captureMathInfo(info, options);
          const base64 = await blobToBase64(result.blob, options);
          if (!base64) throw new MathExportError('math_encode_failed', '公式图片编码失败。');
          return { ...result, base64 };
        })());
      }
      await captured.get(fingerprint);
      completed.push({ info, fingerprint, index: itemIndex });
    }, 3);
    completed.sort((left, right) => left.index - right.index);

    const maxImageSize = Number(options.maxImageSizeBytes) || DEFAULT_MAX_IMAGE_SIZE_BYTES;
    const maxTotalSize = Number(options.maxTotalImageSizeBytes) || DEFAULT_MAX_TOTAL_IMAGE_SIZE_BYTES;
    const usedIds = new Set(existingAssets.map((asset) => toText(asset?.id)).filter(Boolean));
    /** @type {Map<string, Record<string, unknown>>} */
    const assetByFingerprint = new Map();
    for (const asset of existingAssets) {
      const fingerprint = toText(asset?.source?.mathFingerprint);
      if (fingerprint && !assetByFingerprint.has(fingerprint)) assetByFingerprint.set(fingerprint, asset);
    }
    /** @type {Record<string, unknown>[]} */
    const mathAssets = [];
    let nextId = 1;
    for (const { fingerprint } of completed) {
      if (assetByFingerprint.has(fingerprint)) continue;
      const result = await captured.get(fingerprint);
      let id = '';
      do {
        id = `math-${nextId}`;
        nextId += 1;
      } while (usedIds.has(id));
      usedIds.add(id);
      const asset = {
        id,
        filename: `${id}.png`,
        mimeType: 'image/png',
        size: result.blob.size,
        base64: result.base64,
        source: {
          kind: 'math-formula',
          originalSrc: `math:${fingerprint}`,
          notePath: toText(options.notePath),
          vaultRelativePath: '',
          resourceSrc: '',
          mathFingerprint: fingerprint,
        },
      };
      if (asset.size > maxImageSize) {
        throw new MathExportError('math_asset_too_large', `公式图片超过单张上限（${Math.round(maxImageSize / 1024)} KB）。`);
      }
      assetByFingerprint.set(fingerprint, asset);
      mathAssets.push(asset);
    }
    const existingBytes = existingAssets.reduce((sum, asset) => sum + (Number(asset?.size) || 0), 0);
    const mathBytes = mathAssets.reduce((sum, asset) => sum + (Number(asset?.size) || 0), 0);
    if (existingBytes + mathBytes > maxTotalSize) {
      throw new MathExportError(
        'math_assets_too_large',
        `公式图片使文章资源总量超过 ${Math.round(maxTotalSize / 1024 / 1024)} MB，无法发送。`,
      );
    }

    /** @type {Array<{ info: ReturnType<typeof createMathInfo>, asset: Record<string, unknown>, fingerprint: string, width: number, height: number, index: number }>} */
    const replacements = [];
    for (const { info, fingerprint, index } of completed) {
      const asset = assetByFingerprint.get(fingerprint);
      if (!asset) continue;
      const result = await captured.get(fingerprint);
      replacements.push({ info, asset, fingerprint, width: result.width, height: result.height, index });
    }
    replacements.sort((left, right) => left.index - right.index);
    for (const { info, asset, fingerprint, width, height } of replacements) {
      replaceMathRoot(info, `asset://${toText(asset.id)}`, { width, height }, fingerprint);
    }
    return {
      assets: [...existingAssets, ...mathAssets],
      mathAssets,
      converted: replacements.length,
    };
  });
}

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- reason: 结束宿主 DOM 与动态对象边界豁免 */
