/*
## 核心功能

包装 Obsidian 宿主 MathJax API，为预览提供可识别的 CHTML 渲染入口。

## 输入

接收 TeX 源码、display 标志和宿主加载状态。

## 输出

输出 `MathHostUnavailableError`、`isHostMathPreviewEnabled`、`isHostMathAvailable`、`ensureMathJaxLoaded`、`renderMathHtml`、`finishMathRender`，供预览管线和测试使用。

## 定位

位于 services/，只负责宿主 API 契约；不解析 Markdown、不截图、不修改预览 DOM。

## 依赖

关键依赖：`./math-host-error.js`、`./dom-utils.js`；宿主 Obsidian API 在首次调用时解析。

## 维护规则

- `ensureMathJaxLoaded()` 只尝试加载并记录状态，不因 API 缺失直接抛错。
- `renderMathHtml()` 必须在宿主不可用时 fail-fast，不能返回空公式。
- 开发开关只从活动 window 读取，不写入设置或用户数据。
*/

import {
  MathHostUnavailableError,
} from './math-host-error.js';
import { getActiveWindowValue } from './dom-utils.js';

export {
  MathHostUnavailableError,
  isMathHostUnavailableError,
  fallbackUnlessMathHostUnavailable,
} from './math-host-error.js';

const HOST_MATH_PREVIEW_FLAG = '__OWC_HOST_MATH_PREVIEW__';

/** @typedef {'idle'|'loading'|'loaded'|'failed'} HostMathLoadState */

/** @type {HostMathLoadState} */
let loadState = 'idle';
/** @type {Promise<void> | null} */
let loadPromise = null;
/** @type {MathHostUnavailableError | null} */
let loadError = null;
/** @type {Record<string, unknown> | null} */
let hostApi = null;

/**
 * 延迟解析 obsidian 模块，避免纯渲染模块静态加载宿主依赖。
 *
 * @returns {Record<string, unknown> | null}
 */
function getHostObsidianApi() {
  if (hostApi) return hostApi;
  if (typeof require === 'function') {
    const requireFn = /** @type {(specifier: string) => unknown} */ (require);
    hostApi = /** @type {Record<string, unknown>} */ (requireFn('obsidian'));
    return hostApi;
  }
  const activeWindowRequire = getActiveWindowValue('require');
  if (typeof activeWindowRequire === 'function') {
    const requireFn = /** @type {(specifier: string) => unknown} */ (activeWindowRequire);
    hostApi = /** @type {Record<string, unknown>} */ (
      requireFn('obsidian')
    );
  }
  return hostApi;
}

/**
 * @param {string} name
 * @returns {((...args: unknown[]) => unknown) | null}
 */
function getHostFunction(name) {
  const api = getHostObsidianApi();
  return api && typeof api[name] === 'function'
    ? /** @type {(...args: unknown[]) => unknown} */ (api[name])
    : null;
}

/** @returns {boolean} */
export function isHostMathPreviewEnabled() {
  return getActiveWindowValue(HOST_MATH_PREVIEW_FLAG) === true;
}

/** @returns {boolean} */
export function isHostMathAvailable() {
  return Boolean(getHostFunction('loadMathJax'))
    && Boolean(getHostFunction('renderMath'))
    && Boolean(getHostFunction('finishRenderMath'));
}

/**
 * @param {string} message
 * @param {unknown=} cause
 * @returns {MathHostUnavailableError}
 */
function createHostUnavailableError(message, cause) {
  return new MathHostUnavailableError(message, cause);
}

/**
 * 幂等尝试加载宿主 MathJax。失败后保留错误状态，并允许下一次调用重试。
 *
 * @returns {Promise<void>}
 */
export async function ensureMathJaxLoaded() {
  if (loadState === 'loaded') return;

  const loadMathJax = getHostFunction('loadMathJax');
  if (!loadMathJax) {
    loadState = 'failed';
    loadError = createHostUnavailableError('Obsidian 当前版本不支持 loadMathJax');
    return;
  }

  if (!loadPromise) {
    loadState = 'loading';
    loadError = null;
    loadPromise = Promise.resolve()
      .then(() => loadMathJax())
      .then(() => {
        loadState = 'loaded';
      })
      .catch((error) => {
        loadState = 'failed';
        loadError = createHostUnavailableError('Obsidian 宿主 MathJax 加载失败', error);
      })
      .finally(() => {
        loadPromise = null;
      });
  }

  await loadPromise;
}

/**
 * @param {string} tex
 * @param {boolean} display
 * @returns {string}
 */
export function renderMathHtml(tex, display) {
  const renderMath = getHostFunction('renderMath');
  if (!renderMath) {
    throw createHostUnavailableError('Obsidian 当前版本不支持 renderMath');
  }
  if (loadState !== 'loaded') {
    throw loadError || createHostUnavailableError('Obsidian 宿主 MathJax 尚未加载');
  }

  const element = /** @type {Record<string, unknown> | null} */ (
    renderMath(String(tex || ''), Boolean(display))
  );
  const outerHtml = element?.['outerHTML'];
  const html = typeof outerHtml === 'string' ? outerHtml : '';
  if (!html) {
    throw new Error('Obsidian renderMath 未返回可序列化的 DOM 元素');
  }
  return html;
}

/**
 * 在预览批次完成后统一刷新宿主 MathJax 样式。
 *
 * @returns {Promise<void>}
 */
export async function finishMathRender() {
  if (loadState !== 'loaded') return;
  const finishRenderMath = getHostFunction('finishRenderMath');
  if (!finishRenderMath) return;
  try {
    await finishRenderMath();
  } catch (error) {
    throw createHostUnavailableError('Obsidian finishRenderMath 执行失败', error);
  }
}

/** 测试隔离入口，不参与生产调用。 */
export function resetMathRendererForTests() {
  loadState = 'idle';
  loadPromise = null;
  loadError = null;
  hostApi = null;
}
