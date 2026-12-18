/*
## 核心功能

为 CHTML / 旧 SVG 公式生成稳定的缓存身份，避免用截断后的公式源码或弱哈希承担正确性。

## 输入

接收公式根元素、展示形态、导出宽度、截图倍率、主题上下文和可选哈希函数。

## 输出

输出 128 位缓存哈希和可直接用于 Map key / `data-owc-math-fingerprint` 的短字符串。

## 定位

位于 services/，只计算身份，不截图、不上传、不修改活动 DOM。

## 依赖

关键依赖：`./dom-utils.js`。

## 维护规则

- 不能只使用 `data-owc-math-tex`；该属性最多 200 字符，只适合 alt / 诊断。
- fingerprint 必须覆盖完整规范化 DOM、computed 样式、展示形态、导出尺寸和 MathJax 版本上下文。
- 克隆节点上移除易变 `id` / `aria-*`，不能为了计算 fingerprint 修改活动 DOM。
*/

import { getActiveDocument, getActiveWindow } from './dom-utils.js';

const FINGERPRINT_VERSION = 'owc-math-v2';
const COMPUTED_STYLE_PROPERTIES = [
  'color',
  'display',
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontWeight',
  'lineHeight',
  'textAlign',
  'verticalAlign',
];

/**
 * @param {unknown} value
 * @returns {string}
 */
function toText(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 128 位非加密缓存哈希。用于会话内缓存身份，不用于安全签名。
 *
 * @param {unknown} value
 * @returns {string}
 */
export function hashMathSignature(value) {
  const source = String(value || '');
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  let third = 0x85ebca6b;
  let fourth = 0xc2b2ae35;
  for (let index = 0; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x27d4eb2f);
    third = Math.imul(third ^ code, 0x165667b1);
    fourth = Math.imul(fourth ^ code, 0x9e3779b1);
  }
  first = Math.imul(first ^ source.length, 0x01000193);
  second = Math.imul(second ^ source.length, 0x27d4eb2f);
  third = Math.imul(third ^ source.length, 0x165667b1);
  fourth = Math.imul(fourth ^ source.length, 0x9e3779b1);
  return [first, second, third, fourth]
    .map((part) => (part >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

/**
 * @param {Element} element
 * @returns {string}
 */
function normalizeOuterHtml(element) {
  try {
    const clone = /** @type {Element} */ (element.cloneNode(true));
    const nodes = [clone, ...Array.from(clone.querySelectorAll('*'))];
    nodes.forEach((node) => {
      if (typeof node.removeAttribute !== 'function') return;
      node.removeAttribute('id');
      node.removeAttribute('data-owc-math-fingerprint');
      Array.from(node.attributes).forEach((attribute) => {
        if (attribute.name.toLowerCase().startsWith('aria-')) {
          node.removeAttribute(attribute.name);
        }
      });
    });
    return toText(clone.outerHTML);
  } catch {
    return toText(element.outerHTML);
  }
}

/**
 * @param {Window | null} win
 * @param {Element} element
 * @returns {Record<string, string>}
 */
function readComputedStyles(win, element) {
  /** @type {Record<string, string>} */
  const values = {};
  let computed = null;
  try {
    computed = win?.getComputedStyle?.(element) || null;
  } catch {
    computed = null;
  }
  COMPUTED_STYLE_PROPERTIES.forEach((property) => {
    values[property] = toText(computed?.[property]).trim();
  });
  return values;
}

/**
 * @param {Document | null} doc
 * @returns {string}
 */
function readMathJaxStyles(doc) {
  return toText(doc?.getElementById?.('MJX-CHTML-styles')?.textContent);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function toContext(value) {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/**
 * @param {{ element?: Element, kind?: string, isBlock?: boolean, tex?: string, valign?: string }} info
 * @param {Record<string, unknown>} [options={}]
 * @returns {string}
 */
export function buildMathFingerprint(info, options = {}) {
  const element = info?.element;
  if (!element) {
    const fallbackSignature = [
      FINGERPRINT_VERSION,
      toText(info?.kind),
      info?.isBlock ? 'block' : 'inline',
      toText(info?.tex),
      toText(info?.valign),
      toContext(options.width),
      toContext(options.pixelRatio) || '3',
      toContext(options.padding) || '2',
      toContext(options.cacheNamespace),
      toContext(options.cacheContext),
      toContext(options.themeContext),
      toContext(options.accountId),
    ].join('\u0001');
    return hashMathSignature(fallbackSignature);
  }

  const win = getActiveWindow();
  const doc = getActiveDocument();
  const winRecord = /** @type {Window & {MathJax?: unknown} | null} */ (win);
  const mathJax = /** @type {Record<string, unknown> | null} */ (
    winRecord?.['MathJax'] || null
  );
  const computed = readComputedStyles(win, element);
  const styles = readMathJaxStyles(doc);
  const context = [
    toContext(options.cacheNamespace),
    toContext(options.cacheContext),
    toContext(options.themeContext),
    toContext(options.accountId),
  ].join('|');
  const signature = [
    FINGERPRINT_VERSION,
    toText(info.kind),
    info.isBlock ? 'block' : 'inline',
    toText(info.tex),
    normalizeOuterHtml(element),
    ...COMPUTED_STYLE_PROPERTIES.map((property) => computed[property]),
    toText(element.getAttribute('jax')),
    toText(element.getAttribute('display')),
    toText(element.getAttribute('data-owc-math-display')),
    toText(element.getAttribute('data-owc-math-valign')),
    toText(info.valign),
    toText(mathJax?.['version']),
    hashMathSignature(styles),
    toContext(options.width),
    toContext(options.pixelRatio) || '3',
    toContext(options.padding) || '2',
    context,
  ].join('\u0001');

  const hashFn = /** @type {((value: string) => string) | undefined} */ (options.hash);
  const hash = typeof hashFn === 'function'
    ? hashFn(signature)
    : hashMathSignature(signature);
  return toText(hash) || hashMathSignature(signature);
}
