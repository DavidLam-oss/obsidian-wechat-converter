/*
## 核心功能

覆盖 dependency-loader 在宿主 CHTML 与旧 SVG 公式插件之间的模式切换。

## 输入

接收 window 开发开关、运行时全局和动态加载的依赖模块。

## 输出

输出 Vitest 断言结果，保护插件模式选择、桥接挂载和旧模式回退。

## 定位

位于 tests/，是依赖加载层公式路由的集成回归测试。

## 依赖

关键依赖：Vitest、jsdom、services/dependency-loader.js。

## 维护规则

- 本文件会真实加载旧 MathJax bundle，保持单文件顺序执行。
- 每个用例结束后清理 window 上的运行时依赖。
*/

import { afterEach, describe, expect, it } from 'vitest';

function clearRuntime() {
  delete window.__OWC_HOST_MATH_PREVIEW__;
  delete window.ObsidianWechatMath;
  delete window.markdownit;
  delete window.hljs;
  delete window.AppleTheme;
  delete window.AppleStyleConverter;
}

describe('dependency loader math mode', () => {
  afterEach(() => {
    clearRuntime();
  });

  it('loads host math when enabled and returns to legacy when disabled', async () => {
    clearRuntime();
    window.__OWC_HOST_MATH_PREVIEW__ = true;
    const loader = await import('../services/dependency-loader.js');

    await loader.loadRuntimeDependencies();
    const hostPlugin = window.ObsidianWechatMath;
    const hostModule = await import('../services/markdown-it-math.js');

    expect(hostPlugin).toBe(hostModule.markdownItMath);
    expect(typeof hostPlugin.fixMathJaxTags).toBe('function');

    window.__OWC_HOST_MATH_PREVIEW__ = false;
    delete window.ObsidianWechatMath;
    await loader.loadRuntimeDependencies();
    const legacyPlugin = window.ObsidianWechatMath;

    expect(typeof legacyPlugin).toBe('function');
    expect(legacyPlugin).not.toBe(hostPlugin);
    expect(typeof legacyPlugin.fixMathJaxTags).toBe('function');
  });
});
