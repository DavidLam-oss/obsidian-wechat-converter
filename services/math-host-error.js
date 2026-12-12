/*
## 核心功能

定义宿主 MathJax 不可用错误，并提供“宿主错误重抛、内容错误回退”的统一分流。

## 输入

接收渲染阶段抛出的任意错误与内容级 fallback。

## 输出

输出 `MathHostUnavailableError`、`isMathHostUnavailableError`、`fallbackUnlessMathHostUnavailable`。

## 定位

位于 services/，是纯错误契约模块；不加载 Obsidian、不访问 DOM。

## 依赖

关键依赖：无直接模块导入。

## 维护规则

- 本文件不得引入宿主 API，确保渲染模块可以安全静态导入。
- 只有带 `MATH_HOST_UNAVAILABLE` code 的错误才视为宿主不可用。
*/

const HOST_MATH_UNAVAILABLE_CODE = 'MATH_HOST_UNAVAILABLE';

export class MathHostUnavailableError extends Error {
  /**
   * @param {string} message
   * @param {unknown=} cause
   */
  constructor(message, cause) {
    super(message);
    this.name = 'MathHostUnavailableError';
    this.code = HOST_MATH_UNAVAILABLE_CODE;
    if (cause !== undefined) this.cause = cause;
  }
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isMathHostUnavailableError(error) {
  return Boolean(
    error
    && typeof error === 'object'
    && /** @type {{ code?: unknown }} */ (error).code === HOST_MATH_UNAVAILABLE_CODE
  );
}

/**
 * 宿主错误继续向上抛；内容级错误返回 fallback。
 *
 * @template T
 * @param {unknown} error
 * @param {T} fallback
 * @returns {T}
 */
export function fallbackUnlessMathHostUnavailable(error, fallback) {
  if (isMathHostUnavailableError(error)) throw error;
  return fallback;
}
