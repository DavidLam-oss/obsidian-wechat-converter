/*
## 核心功能

定义公式导出链路可识别的错误类型。

## 输入

接收稳定错误码、用户可读消息与可选原始错误。

## 输出

输出 `MathExportError`，供捕获层、导出编排层和调用方共用。

## 定位

位于 services/，只承载错误契约；不依赖 DOM、宿主 API 或任何导出策略。

## 依赖

无。

## 维护规则

- 错误码保持稳定，调用方不得依赖错误文案做分支判断。
*/

export class MathExportError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {unknown=} cause
   */
  constructor(code, message, cause) {
    super(message);
    this.name = 'MathExportError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}
