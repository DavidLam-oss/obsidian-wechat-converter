/*
## 核心功能

提供测试辅助能力：render runtime。

## 输入

接收 Vitest/jsdom 测试上下文、mock 模块、插件源码路径或渲染 fixture。

## 输出

输出 `bootstrapLegacyRuntime`、`createLegacyConverter`，供 tests/ 下的测试用例复用。

## 定位

位于 tests/helpers/，只服务自动化测试，不参与生产插件运行时。

## 依赖

关键依赖：`fs`、`path`、`../../lib/markdown-it.min.js`、`../../lib/highlight.min.js`、`../../services/markdown-it-math.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 tests/helpers 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

const fs = require('fs');
const path = require('path');
const { getBundledThemeSource } = require('./theme-runtime-source.js');
const { attachMathJaxTagBridge } = require('../../services/math-jax-tags.js');

function ensureDomGlobals() {
  if (typeof window === 'undefined') {
    Object.assign(global, { window: global });
  }
  if (typeof global.require !== 'function') {
    global.require = require;
  }
  if (typeof window.require !== 'function') {
    window.require = require;
  }
}

function bootstrapLegacyRuntime() {
  ensureDomGlobals();

  if (typeof global.markdownit === 'undefined') {
    global.markdownit = require('../../lib/markdown-it.min.js');
  }
  if (typeof global.hljs === 'undefined') {
    global.hljs = require('../../lib/highlight.min.js');
  }
  if (typeof window.markdownit === 'undefined') {
    window.markdownit = global.markdownit;
  }
  if (typeof window.hljs === 'undefined') {
    window.hljs = global.hljs;
  }

  if (!window.AppleTheme) {
    const themeCode = getBundledThemeSource();
    (0, eval)(themeCode);
  }
  if (!window.AppleStyleConverter) {
    const converterCode = fs.readFileSync(path.resolve(__dirname, '../../converter.js'), 'utf8');
    (0, eval)(converterCode);
  }
}

async function ensureHostMathRuntime() {
  ensureDomGlobals();
  if (typeof window.ObsidianWechatMath !== 'function') {
    const mathModule = await import('../../services/markdown-it-math.js');
    const mathPlugin = mathModule.default || mathModule.markdownItMath;
    window.ObsidianWechatMath = mathPlugin;
    global.ObsidianWechatMath = mathPlugin;
  }
  attachMathJaxTagBridge(window.ObsidianWechatMath);
  const { ensureMathJaxLoaded } = await import('../../services/math-renderer.js');
  await ensureMathJaxLoaded();
}

async function createLegacyConverter({
  sourcePath = '',
  themeOptions = {},
} = {}) {
  bootstrapLegacyRuntime();
  await ensureHostMathRuntime();

  const theme = new window.AppleTheme({
    theme: 'wechat',
    themeColor: 'blue',
    fontSize: 3,
    macCodeBlock: true,
    codeLineNumber: true,
    sidePadding: 16,
    coloredHeader: false,
    ...themeOptions,
  });

  const converter = new window.AppleStyleConverter(theme, '', true, null, sourcePath);
  await converter.initMarkdownIt();
  return converter;
}

module.exports = {
  bootstrapLegacyRuntime,
  ensureHostMathRuntime,
  createLegacyConverter,
};
