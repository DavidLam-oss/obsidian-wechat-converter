/*
## 核心功能

把草稿同步 HTML 中的宿主 CHTML 公式捕获为 PNG、上传到微信并替换为图片。

## 输入

接收包含 `mjx-container` 的临时 DOM、微信上传 API、缓存、主题上下文和注入式
捕获函数。

## 输出

输出 `collectChtmlMathRoots`、`buildChtmlMathCacheKey`、
`resolveChtmlMathUpload` 与 `replaceChtmlMathWithImage`。

## 定位

位于 services/，只处理 CHTML 公式的草稿上传与替换；不解析 Markdown、不决定
同步时机，也不处理旧 SVG 的栅格化。

## 依赖

关键依赖：`./math-export.js`、`./math-capture.js`、`./dom-utils.js`。

## 维护规则

- 捕获结果必须是 PNG，且逻辑宽高大于 0；上传 URL 不能为空。
- 缓存键必须包含账号、宽度、展示形态、主题和 MathJax 版本上下文。
- 所有样式只写入导出的 `<img>`，不修改用户笔记。
*/

import { findMathRoots } from './math-export.js';
import { getActiveDocument, getActiveWindow } from './dom-utils.js';

const INLINE_MATH_IMAGE_STYLE = 'display:inline-block; max-width:100%; height:auto; margin:0 1px;';
const BLOCK_MATH_WRAP_STYLE = 'display:block; width:100%; margin:1em auto; text-align:center; max-width:100%;';
const BLOCK_MATH_IMAGE_STYLE = 'display:block; max-width:100%; height:auto; margin:0 auto;';

/**
 * @typedef {{ element: Element, kind: 'chtml', isBlock: boolean, tex: string, valign: string }} ChtmlMathInfo
 * @typedef {{ url: string, width?: string, height?: string }} MathUploadCacheEntry
 * @typedef {{ blob: Blob, width: number, height: number }} MathCaptureResult
 * @typedef {(element: Element, options?: Record<string, unknown>) => Promise<MathCaptureResult>} RasterizeMathContainerLike
 */

/**
 * @param {string} value
 * @returns {boolean}
 */
function isSafeVerticalAlign(value) {
  return /^(?:baseline|sub|super|middle|top|text-top|bottom|text-bottom|[-+]?(?:\d*\.)?\d+(?:px|pt|em|rem|ex|ch|%)?)$/i.test(value);
}

/**
 * @param {ChtmlMathInfo} info
 * @returns {string}
 */
function readVerticalAlign(info) {
  const saved = String(info.element.getAttribute('data-owc-math-valign') || '').trim();
  if (isSafeVerticalAlign(saved)) return saved;
  if (isSafeVerticalAlign(info.valign)) return info.valign;
  return 'middle';
}

/**
 * @param {Element} element
 * @returns {boolean}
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
 * @returns {string}
 */
function truncate(value, max) {
  const chars = Array.from(String(value || ''));
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('');
}

/**
 * @param {string} value
 * @returns {string}
 */
function fallbackHash(value) {
  let hash = 0x811c9dc5;
  const source = String(value || '');
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * 只返回宿主 CHTML 根，旧 SVG 由 wechat-media 的既有分支处理。
 *
 * @param {Element | Document | null | undefined} root
 * @returns {ChtmlMathInfo[]}
 */
export function collectChtmlMathRoots(root) {
  return /** @type {ChtmlMathInfo[]} */ (
    findMathRoots(root).filter((info) => info.kind === 'chtml')
  );
}

/**
 * 缓存键必须隔离账号与最终样式；公式 HTML、MathJax 版本和 CHTML 样式表也参与哈希。
 *
 * @param {ChtmlMathInfo} info
 * @param {Record<string, unknown>} [options]
 * @returns {string}
 */
export function buildChtmlMathCacheKey(info, options = {}) {
  const element = info.element;
  const win = getActiveWindow();
  const doc = getActiveDocument();
  const winRecord = /** @type {Record<string, unknown> | null} */ (win);
  const mathJax = /** @type {Record<string, unknown> | null} */ (
    winRecord?.['MathJax'] || null
  );
  const mathJaxVersion = typeof mathJax?.['version'] === 'string' ? mathJax['version'] : '';
  /** @type {CSSStyleDeclaration | null} */
  let computed = null;
  try {
    computed = win?.getComputedStyle?.(element) || null;
  } catch {
    computed = null;
  }
  const signature = JSON.stringify([
    info.kind,
    info.isBlock ? 'block' : 'inline',
    info.tex,
    element.getAttribute('style') || '',
    element.getAttribute('jax') || '',
    element.getAttribute('display') || '',
    element.getAttribute('data-owc-math-variant') || '',
    computed?.color || '',
    computed?.fontSize || '',
    computed?.fontFamily || '',
    computed?.verticalAlign || '',
    doc?.getElementById?.('MJX-CHTML-styles')?.textContent?.length || 0,
    mathJaxVersion,
    Number(options.width) || 800,
    String(options.cacheNamespace || ''),
    String(options.themeContext || ''),
  ]);
  const simpleHash = /** @type {((value: string) => string) | undefined} */ (options.simpleHash);
  const hash = typeof simpleHash === 'function'
    ? String(simpleHash(signature))
    : fallbackHash(signature);
  return `wechat-math:v1:${String(options.cacheNamespace || '')}:${hash}`;
}

/**
 * @param {Element} element
 * @param {Record<string, unknown>} [captureOptions]
 * @returns {Promise<MathCaptureResult>}
 */
async function defaultRasterizeMathContainer(element, captureOptions = {}) {
  const { captureMathInfo } = await import('./math-capture.js');
  const capture = /** @type {(info: Record<string, unknown>, options: Record<string, unknown>) => Promise<MathCaptureResult>} */ (
    captureMathInfo
  );
  return capture({ element, kind: 'chtml' }, captureOptions);
}

/**
 * 捕获并上传一张 CHTML 公式；命中缓存时直接复用微信 URL。
 *
 * @param {ChtmlMathInfo} info
 * @param {{
 *   api: { uploadImage: (blob: Blob) => Promise<{ url?: string }> },
 *   mathUploadCache?: Map<string, MathUploadCacheEntry>,
 *   simpleHash?: (value: string) => string,
 *   cacheNamespace?: string,
 *   themeContext?: string,
 *   width?: number,
 *   pixelRatio?: number,
 *   timeoutMs?: number,
 *   padding?: number,
 *   fontTimeoutMs?: number,
 *   rasterizeMathContainer?: RasterizeMathContainerLike,
 * }} options
 * @returns {Promise<MathUploadCacheEntry & { cacheKey: string, fromCache: boolean }>}
 */
export async function resolveChtmlMathUpload(info, options) {
  const cacheKey = buildChtmlMathCacheKey(info, options);
  const cache = options.mathUploadCache;
  const cached = cache?.get(cacheKey);
  const cachedUrl = String(cached?.url || '').trim();
  if (cachedUrl) {
    return {
      url: cachedUrl,
      width: cached?.width,
      height: cached?.height,
      cacheKey,
      fromCache: true,
    };
  }

  const configuredRasterize = /** @type {RasterizeMathContainerLike | undefined} */ (
    options.rasterizeMathContainer
  );
  const rasterize = typeof configuredRasterize === 'function'
    ? configuredRasterize
    : defaultRasterizeMathContainer;
  const result = await rasterize(info.element, {
    pixelRatio: Number(options.pixelRatio) || 3,
    timeoutMs: Number(options.timeoutMs) || 15000,
    padding: Number(options.padding) || 2,
    fontTimeoutMs: Number(options.fontTimeoutMs) || 2000,
    width: Number(options.width) || 800,
  });
  if (!result?.blob || (typeof result.blob.size === 'number' && result.blob.size <= 0)) {
    throw new Error('公式截图为空，请稍后重试');
  }
  const width = Number(result.width) || 0;
  const height = Number(result.height) || 0;
  if (!(width > 0) || !(height > 0)) {
    throw new Error('公式尺寸无效，无法同步到微信');
  }

  const uploaded = await options.api.uploadImage(result.blob);
  const url = String(uploaded?.url || '').trim();
  if (!url) {
    throw new Error('公式图片上传失败：微信未返回图片 URL');
  }
  const entry = {
    url,
    width: String(Math.round(width)),
    height: String(Math.round(height)),
  };
  if (cache) cache.set(cacheKey, entry);
  return { ...entry, cacheKey, fromCache: false };
}

/**
 * 把 CHTML 根替换成微信图片；块级公式与行内公式分别保留原有布局语义。
 *
 * @param {ChtmlMathInfo} info
 * @param {{ url: string, width?: string, height?: string, cacheKey?: string }} upload
 * @param {Document | null} [doc]
 */
export function replaceChtmlMathWithImage(info, upload, doc = getActiveDocument()) {
  if (!doc) {
    throw new Error('公式替换失败：当前文档不可用');
  }
  const element = info.element;
  const img = doc.createElement('img');
  img.setAttribute('src', upload.url);
  img.setAttribute('alt', truncate(info.tex || '公式', 80));
  img.setAttribute('role', 'img');
  img.setAttribute('data-owc-math-image', '1');
  if (upload.cacheKey) img.setAttribute('data-owc-math-fingerprint', upload.cacheKey);
  img.className = 'math-formula-image';
  if (upload.width) img.setAttribute('width', upload.width);
  if (upload.height) img.setAttribute('height', upload.height);

  if (info.isBlock) {
    img.setAttribute('style', BLOCK_MATH_IMAGE_STYLE);
    const wrapper = doc.createElement('section');
    wrapper.setAttribute('style', BLOCK_MATH_WRAP_STYLE);
    wrapper.appendChild(img);
    if (isOnlyMathChild(element) && element.parentElement) {
      element.parentElement.replaceWith(wrapper);
    } else {
      element.replaceWith(wrapper);
    }
    return;
  }

  img.setAttribute(
    'style',
    `${INLINE_MATH_IMAGE_STYLE} vertical-align:${readVerticalAlign(info)};`,
  );
  element.replaceWith(img);
}
