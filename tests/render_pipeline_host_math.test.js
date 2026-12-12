/*
## 核心功能

覆盖预览管线在开发开关下的宿主 MathJax 预加载与批次刷新。

## 输入

接收 Markdown、渲染上下文、开发开关和宿主 API mock。

## 输出

输出 Vitest 断言结果，保护“有公式才加载、每批只 flush 一次”的契约。

## 定位

位于 tests/，是 render pipeline 公式接线的单元回归测试。

## 依赖

关键依赖：Vitest、obsidian mock、services/render-pipeline.js、services/math-renderer.js。

## 维护规则

- 每个用例都要重置宿主加载状态和 window 开关。
- 不测试真实 Chromium 渲染。
*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { obsidianApi } from '../services/obsidian-compat.js';
import { resetMathRendererForTests } from '../services/math-renderer.js';
import { NativeRenderPipeline } from '../services/render-pipeline.js';

const ORIGINAL_HOST_API = {
  loadMathJax: obsidianApi.loadMathJax,
  renderMath: obsidianApi.renderMath,
  finishRenderMath: obsidianApi.finishRenderMath,
};

describe('render pipeline host math', () => {
  beforeEach(() => {
    resetMathRendererForTests();
    Object.assign(obsidianApi, ORIGINAL_HOST_API);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(obsidianApi, ORIGINAL_HOST_API);
    resetMathRendererForTests();
    delete window.__OWC_HOST_MATH_PREVIEW__;
  });

  it('loads before rendering and flushes once after rendering', async () => {
    window.__OWC_HOST_MATH_PREVIEW__ = true;
    const loadMathJax = vi.spyOn(obsidianApi, 'loadMathJax').mockResolvedValue(undefined);
    const finishRenderMath = vi.spyOn(obsidianApi, 'finishRenderMath').mockResolvedValue(undefined);
    let loadedBeforeRender = false;
    const nativeRenderer = vi.fn(async () => {
      loadedBeforeRender = loadMathJax.mock.calls.length === 1;
      return '<section><mjx-container jax="CHTML"></mjx-container></section>';
    });
    const pipeline = new NativeRenderPipeline({ nativeRenderer });

    const html = await pipeline.renderForPreview('Energy $E=mc^2$');

    expect(html).toContain('mjx-container');
    expect(loadedBeforeRender).toBe(true);
    expect(loadMathJax).toHaveBeenCalledTimes(1);
    expect(finishRenderMath).toHaveBeenCalledTimes(1);
  });

  it('does not touch the host when the markdown has no dollar sign', async () => {
    window.__OWC_HOST_MATH_PREVIEW__ = true;
    const loadMathJax = vi.spyOn(obsidianApi, 'loadMathJax');
    const finishRenderMath = vi.spyOn(obsidianApi, 'finishRenderMath');
    const pipeline = new NativeRenderPipeline({
      nativeRenderer: async () => '<section>plain</section>',
    });

    await pipeline.renderForPreview('plain text');

    expect(loadMathJax).not.toHaveBeenCalled();
    expect(finishRenderMath).not.toHaveBeenCalled();
  });

  it('keeps the legacy path untouched when the switch is off', async () => {
    const loadMathJax = vi.spyOn(obsidianApi, 'loadMathJax');
    const finishRenderMath = vi.spyOn(obsidianApi, 'finishRenderMath');
    const pipeline = new NativeRenderPipeline({
      nativeRenderer: async () => '<section>$x$</section>',
    });

    await pipeline.renderForPreview('$x$');

    expect(loadMathJax).not.toHaveBeenCalled();
    expect(finishRenderMath).not.toHaveBeenCalled();
  });
});
