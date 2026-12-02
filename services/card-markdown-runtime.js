/*
## 核心功能

为卡片解析与渲染提供 markdown-it 运行时入口。markdown-it 由依赖加载器在首次预览时注入到
`window.markdownit`，本模块不静态导入它，避免卡片相关模块把 markdown-it 带回插件启动路径。

## 输入

无；读取当前窗口上的 `window.markdownit`。

## 输出

`getCardMarkdownItFactory()` → markdown-it 构造函数。

## 定位

位于 services/，是卡片功能的轻量运行时适配层。

## 依赖

`window.markdownit`（由 `services/dependency-loader.js` 在首次渲染时准备）。

## 维护规则

- 不要在文件顶层静态导入 `../lib/markdown-it.min.js`，否则会重新引入启动开销。
- 如果调用方还没有打开过转换器，应给出明确的运行时未就绪错误，不要静默加载。
*/

/**
 * @returns {new (...args: unknown[]) => unknown}
 */
export function getCardMarkdownItFactory() {
  const factory = typeof window === 'undefined'
    ? undefined
    : /** @type {unknown} */ (window.markdownit);
  if (typeof factory !== 'function') {
    throw new Error('markdown-it runtime is not ready; open the converter once to initialize it');
  }
  return /** @type {new (...args: unknown[]) => unknown} */ (factory);
}
