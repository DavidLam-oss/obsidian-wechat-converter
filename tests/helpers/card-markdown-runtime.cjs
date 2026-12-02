/*
## 核心功能

为 jsdom 测试提供与生产环境一致的 markdown-it 运行时全局。

## 输入

Vitest 的 jsdom window。

## 输出

在 `window.markdownit` 缺失时注入项目自带的 markdown-it 构造函数。

## 定位

位于 tests/helpers/，只服务于测试初始化，不进入插件运行时。

## 依赖

`lib/markdown-it.min.js`。
*/

const markdownIt = require('../../lib/markdown-it.min.js');

if (typeof window !== 'undefined' && typeof window.markdownit === 'undefined') {
  window.markdownit = markdownIt;
}

if (typeof global !== 'undefined' && typeof global.markdownit === 'undefined') {
  global.markdownit = markdownIt;
}
