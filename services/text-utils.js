/*
## 核心功能

共享文本度量工具：按 Unicode 码点计数，避免 emoji 与组合字符被 String.length 误算。

## 输入

任意可转换为字符串的文本值。

## 输出

`countCodePoints(value)`：码点数量。

## 定位

位于 services/，供卡片发布、贴图状态等文本限制共用；不依赖 DOM、Obsidian 或网络。

## 依赖

无。

## 维护规则

- 所有面向用户的字数上限校验与计数显示都必须使用码点计数，不直接使用 String.length。
*/

/**
 * 按 Unicode 码点计数。
 * @param {unknown} value
 * @returns {number}
 */
export function countCodePoints(value) {
  return Array.from(String(value == null ? '' : value)).length;
}
