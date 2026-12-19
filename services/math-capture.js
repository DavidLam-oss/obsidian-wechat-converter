/*
## 核心功能

把已渲染的 CHTML / 旧 SVG 公式容器捕获为 PNG Blob。

## 输入

接收宿主中的公式元素、逻辑宽度、捕获倍率、超时、AbortSignal，以及测试注入的
截图或 SVG 栅格化函数。

## 输出

输出一像素比对应的 `{ blob, width, height }`；宽度与高度始终是 CSS 逻辑尺寸。

## 定位

位于 services/，只负责截图边界、字体等待与 DOM 临时布局；不识别导出目标、
不替换公式、不做资源预算。

## 依赖

关键依赖：`./dom-utils.js`、动态加载的 `./card-render-capture.js` 与
`./svg-rasterizer.js`。

## 维护规则

- 截图必须保留 `<mjx-container>` 外壳，不得把裸 `mjx-math` 交给捕获引擎。
- 捕获包装层预留 1–2px padding，最终逻辑尺寸不得包含该 padding。
- 任何临时 DOM / style 修改都必须在 `finally` 中恢复。
- `mjx-merror`、空尺寸和空 Blob 都要明确失败。
*/

import { MathExportError } from './math-export-error.js';
import { getActiveDocument, getActiveWindow } from './dom-utils.js';

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: 截图层跨越宿主 DOM、动态 import 与注入式捕获函数边界，运行时类型由结构校验和测试保证 */

export const DEFAULT_MATH_PIXEL_RATIO = 3;
export const DEFAULT_MATH_CAPTURE_TIMEOUT_MS = 15000;
export const DEFAULT_MATH_CAPTURE_PADDING = 2;
export const DEFAULT_MATH_FONT_TIMEOUT_MS = 2000;

/**
 * @param {Element} element
 * @param {string} selector
 * @returns {boolean}
 */
function hasClosest(element, selector) {
  return typeof element.closest === 'function' && Boolean(element.closest(selector));
}

/**
 * @param {Element} element
 * @param {Record<string, string>} styles
 */
export function applyStyles(element, styles) {
  if (typeof element['setCssStyles'] === 'function') {
    element['setCssStyles'](styles);
    return;
  }
  for (const [property, value] of Object.entries(styles)) {
    /** @type {HTMLElement | SVGElement} */ (element).style.setProperty(property.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`), value);
  }
}

/**
 * @param {Element} element
 * @param {string} styleText
 */
function setStyleText(element, styleText) {
  const value = String(styleText || '').trim();
  if (value) {
    /** @type {HTMLElement | SVGElement} */ (element).style.cssText = value;
  } else {
    element.removeAttribute('style');
  }
}

/**
 * @param {number} timeoutMs
 * @returns {Promise<void>}
 */
async function waitForFonts(timeoutMs) {
  const doc = getActiveDocument();
  const fonts = doc?.fonts;
  if (!fonts || typeof fonts.ready?.then !== 'function') return;
  const win = getActiveWindow();
  const setTimer = (callback, delay) => (
    typeof win?.setTimeout === 'function'
      ? win.setTimeout(callback, delay)
      : window.setTimeout(callback, delay)
  );
  const clearTimer = (timer) => {
    if (typeof win?.clearTimeout === 'function') {
      win.clearTimeout(timer);
      return;
    }
    window.clearTimeout(timer);
  };
  await new Promise((resolve) => {
    /** @type {number | null} */
    let timer = null;
    const finish = () => {
      if (timer !== null) clearTimer(timer);
      resolve();
    };
    timer = setTimer(finish, timeoutMs);
    Promise.resolve(fonts.ready).then(finish, finish);
  });
}

/**
 * @param {Element} element
 * @returns {{ width: number, height: number, left: number, top: number }}
 */
function measureVisibleBounds(element) {
  const win = getActiveWindow();
  /** @type {Array<{ left: number, top: number, right: number, bottom: number }>} */
  const rects = [];
  const pushRect = (rect) => {
    const width = Number(rect?.width) || 0;
    const height = Number(rect?.height) || 0;
    if (width <= 0 || height <= 0) return;
    rects.push({
      left: Number(rect.left) || 0,
      top: Number(rect.top) || 0,
      right: (Number(rect.left) || 0) + width,
      bottom: (Number(rect.top) || 0) + height,
    });
  };

  pushRect(element.getBoundingClientRect());
  element.querySelectorAll('*').forEach((node) => {
    if (node.tagName?.toLowerCase() === 'mjx-assistive-mml') return;
    if (hasClosest(node, 'mjx-assistive-mml')) return;
    let computed;
    try {
      computed = win?.getComputedStyle?.(node);
    } catch {
      computed = null;
    }
    if (computed && (computed.display === 'none' || computed.visibility === 'hidden' || computed.opacity === '0')) {
      return;
    }
    pushRect(node.getBoundingClientRect());
  });

  if (!rects.length) return { width: 0, height: 0, left: 0, top: 0 };
  const left = Math.min(...rects.map((rect) => rect.left));
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.right));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  return { width: right - left, height: bottom - top, left, top };
}

/**
 * @param {Element} element
 * @param {Record<string, unknown>} options
 * @returns {Promise<{ blob: Blob, width: number, height: number }>}
 */
async function captureChtmlMath(element, options) {
  const doc = getActiveDocument();
  const parent = element.parentElement;
  if (!doc || !parent) {
    throw new MathExportError('math_capture_unavailable', '公式截图失败：当前文档不可用。');
  }
  if (element.querySelector('mjx-merror, [data-mjx-error]')) {
    throw new MathExportError('math_render_error', '公式渲染包含错误，无法导出。请检查 TeX 语法。');
  }

  const originalStyle = element.getAttribute('style') || '';
  const nextSibling = element.nextSibling;
  /** @type {HTMLElement | null} */
  let wrapper = null;
  try {
    await waitForFonts(Number(options.fontTimeoutMs) || DEFAULT_MATH_FONT_TIMEOUT_MS);
    setStyleText(
      element,
      `${originalStyle}${originalStyle.trim().endsWith(';') || !originalStyle.trim() ? '' : ';'}display:inline-block;width:auto;max-width:none;overflow:visible;margin:0;transform:none;`,
    );
    // 强制一次布局，避免读到重置前的旧尺寸。
    void element.getBoundingClientRect();
    const elementRect = element.getBoundingClientRect();
    const bounds = measureVisibleBounds(element);
    if (!(bounds.width > 0) || !(bounds.height > 0)) {
      throw new MathExportError('math_capture_empty', '公式截图为空，请检查公式是否已渲染。');
    }

    const padding = Math.max(1, Number(options.padding) || DEFAULT_MATH_CAPTURE_PADDING);
    const offsetX = Math.max(0, (Number(elementRect.left) || 0) - bounds.left);
    const offsetY = Math.max(0, (Number(elementRect.top) || 0) - bounds.top);
    wrapper = doc.createElement('div');
    applyStyles(wrapper, {
      position: 'fixed',
      left: '-99999px',
      top: '0',
      width: `${Math.ceil(bounds.width + padding * 2)}px`,
      height: `${Math.ceil(bounds.height + padding * 2)}px`,
      padding: `${padding}px`,
      boxSizing: 'border-box',
      overflow: 'visible',
      pointerEvents: 'none',
      zIndex: '-1',
      background: 'transparent',
    });
    parent.insertBefore(wrapper, element);
    wrapper.appendChild(element);
    setStyleText(
      element,
      `${originalStyle}${originalStyle.trim().endsWith(';') || !originalStyle.trim() ? '' : ';'}display:inline-block;width:${Math.ceil(elementRect.width)}px;height:${Math.ceil(elementRect.height)}px;max-width:none;overflow:visible;margin:0;transform:none;position:relative;left:${offsetX}px;top:${offsetY}px;`,
    );

    const capture = typeof options.captureMath === 'function'
      ? options.captureMath
      : async (target, captureOptions) => {
        const { capturePage } = await import('./card-render-capture.js');
        return capturePage(target, captureOptions);
      };
    const blob = await capture(wrapper, {
      library: 'modern-screenshot',
      pixelRatio: Number(options.pixelRatio) || DEFAULT_MATH_PIXEL_RATIO,
      timeoutMs: Number(options.timeoutMs) || DEFAULT_MATH_CAPTURE_TIMEOUT_MS,
      signal: options.signal,
    });
    if (!blob || typeof blob.size === 'number' && blob.size <= 0) {
      throw new MathExportError('math_capture_empty', '公式截图为空，请稍后重试。');
    }
    return {
      blob,
      width: bounds.width,
      height: bounds.height,
    };
  } finally {
    if (wrapper) {
      if (element.parentElement === wrapper) {
        if (nextSibling && nextSibling.parentNode === parent) {
          parent.insertBefore(element, nextSibling);
        } else {
          parent.appendChild(element);
        }
      }
      wrapper.remove();
    }
    setStyleText(element, originalStyle);
  }
}

/**
 * @param {Element} element
 * @param {Record<string, unknown>} options
 * @returns {Promise<{ blob: Blob, width: number, height: number }>}
 */
async function captureSvgMath(element, options) {
  const svg = element.tagName?.toLowerCase() === 'svg'
    ? element
    : element.querySelector('svg');
  if (!svg) {
    throw new MathExportError('math_svg_missing', '公式 SVG 不存在，无法导出。');
  }
  const rasterize = typeof options.rasterizeSvg === 'function'
    ? options.rasterizeSvg
    : async (target, scale) => {
      const { rasterizeSvgToPngBlob } = await import('./svg-rasterizer.js');
      return rasterizeSvgToPngBlob(target, { scale });
    };
  const result = await rasterize(svg, Number(options.pixelRatio) || DEFAULT_MATH_PIXEL_RATIO);
  if (!result?.blob || (typeof result.blob.size === 'number' && result.blob.size <= 0)) {
    throw new MathExportError('math_capture_empty', '公式截图为空，请稍后重试。');
  }
  const width = Number(result.width) || 0;
  const height = Number(result.height) || 0;
  if (!(width > 0) || !(height > 0)) {
    throw new MathExportError('math_capture_empty', '公式尺寸无效，无法导出。');
  }
  return { blob: result.blob, width, height };
}

/**
 * @param {{ element: Element, kind: 'chtml'|'svg' }} info
 * @param {Record<string, unknown>} options
 * @returns {Promise<{ blob: Blob, width: number, height: number }>}
 */
export async function captureMathInfo(info, options) {
  const result = info.kind === 'svg'
    ? await captureSvgMath(info.element, options)
    : await captureChtmlMath(info.element, options);
  if (!(Number(result.width) > 0) || !(Number(result.height) > 0)) {
    throw new MathExportError('math_capture_empty', '公式尺寸无效，无法导出。');
  }
  return result;
}

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: 结束截图层动态对象边界豁免 */
