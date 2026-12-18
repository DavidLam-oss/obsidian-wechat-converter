/*
## 核心功能

覆盖 dependency-loader 始终装载宿主 CHTML 公式插件。

## 输入

接收运行时全局和动态加载的依赖模块。

## 输出

输出 Vitest 断言结果，保护宿主插件选择与桥接挂载。

## 定位

位于 tests/，是依赖加载层公式路由的集成回归测试。

## 依赖

关键依赖：Vitest、jsdom、services/dependency-loader.js。

## 维护规则

- 本文件会真实加载宿主公式插件，保持单文件顺序执行。
- 每个用例结束后清理 window 上的运行时依赖。
*/

import { afterEach, describe, expect, it } from 'vitest';

function clearRuntime() {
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

  it('always loads host math and ignores the removed development flag', async () => {
    clearRuntime();
    window.__OWC_HOST_MATH_PREVIEW__ = false;
    const loader = await import('../services/dependency-loader.js');

    await loader.loadRuntimeDependencies();
    const hostPlugin = window.ObsidianWechatMath;
    const hostModule = await import('../services/markdown-it-math.js');

    expect(hostPlugin).toBe(hostModule.markdownItMath);
    expect(hostPlugin).toHaveProperty('fixMathJaxTags', expect.any(Function));

    delete window.ObsidianWechatMath;
    await loader.loadRuntimeDependencies();
    const reloadedPlugin = window.ObsidianWechatMath;

    expect(reloadedPlugin).toBe(hostPlugin);
    expect(reloadedPlugin).toHaveProperty('fixMathJaxTags', expect.any(Function));
    delete window.__OWC_HOST_MATH_PREVIEW__;
  });
});
