/*
## 核心功能

覆盖预览管线默认使用宿主 MathJax 的预加载与批次刷新。

## 输入

接收 Markdown、渲染上下文和宿主 API mock。

## 输出

输出 Vitest 断言结果，保护“有公式才加载、每批只 flush 一次”的契约。

## 定位

位于 tests/，是 render pipeline 公式接线的单元回归测试。

## 依赖

关键依赖：Vitest、obsidian mock、services/render-pipeline.js、services/math-renderer.js。

## 维护规则

- 每个用例都要重置宿主加载状态。
- 不测试真实 Chromium 渲染。
*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { obsidianApi } from '../services/obsidian-compat.js';
import { renderMathHtml, resetMathRendererForTests } from '../services/math-renderer.js';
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
  });

  it('loads before rendering and flushes once after rendering', async () => {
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

  it('normalizes bracket math before host preload and rendering', async () => {
    const loadMathJax = vi.spyOn(obsidianApi, 'loadMathJax').mockResolvedValue(undefined);
    const finishRenderMath = vi.spyOn(obsidianApi, 'finishRenderMath').mockResolvedValue(undefined);
    const nativeRenderer = vi.fn(async () => '<section><mjx-container jax="CHTML"></mjx-container></section>');
    const pipeline = new NativeRenderPipeline({ nativeRenderer });

    await pipeline.renderForPreview('Energy is \\(E=mc^2\\).');

    expect(nativeRenderer).toHaveBeenCalledWith('Energy is $E=mc^2$.', {});
    expect(loadMathJax).toHaveBeenCalledTimes(1);
    expect(finishRenderMath).toHaveBeenCalledTimes(1);
  });

  it('does not touch the host when the markdown has no dollar sign', async () => {
    obsidianApi.loadMathJax = undefined;
    obsidianApi.renderMath = undefined;
    obsidianApi.finishRenderMath = undefined;
    const pipeline = new NativeRenderPipeline({
      nativeRenderer: async () => '<section>plain</section>',
    });

    await expect(pipeline.renderForPreview('plain text')).resolves.toContain('plain');
  });

  it('does not load host math for price text or code samples', async () => {
    const loadMathJax = vi.spyOn(obsidianApi, 'loadMathJax').mockResolvedValue(undefined);
    const finishRenderMath = vi.spyOn(obsidianApi, 'finishRenderMath').mockResolvedValue(undefined);
    const pipeline = new NativeRenderPipeline({
      nativeRenderer: async () => '<section>plain</section>',
    });

    await pipeline.renderForPreview('Price $5 and $10, not math.');
    await pipeline.renderForPreview(['```md', '$x$', '```'].join('\n'));

    expect(loadMathJax).not.toHaveBeenCalled();
    expect(finishRenderMath).not.toHaveBeenCalled();
  });

  it('loads host math for multi-line block formulas', async () => {
    const loadMathJax = vi.spyOn(obsidianApi, 'loadMathJax').mockResolvedValue(undefined);
    const finishRenderMath = vi.spyOn(obsidianApi, 'finishRenderMath').mockResolvedValue(undefined);
    const pipeline = new NativeRenderPipeline({
      nativeRenderer: async () => '<section><mjx-container jax="CHTML"></mjx-container></section>',
    });

    await pipeline.renderForPreview(['$$', 'E=mc^2', '$$'].join('\n'));

    expect(loadMathJax).toHaveBeenCalledTimes(1);
    expect(finishRenderMath).toHaveBeenCalledTimes(1);
  });

  it('loads host math for formulas inside list continuation indentation', async () => {
    const loadMathJax = vi.spyOn(obsidianApi, 'loadMathJax').mockResolvedValue(undefined);
    const finishRenderMath = vi.spyOn(obsidianApi, 'finishRenderMath').mockResolvedValue(undefined);
    const pipeline = new NativeRenderPipeline({
      nativeRenderer: async () => '<section><mjx-container jax="CHTML"></mjx-container></section>',
    });

    await pipeline.renderForPreview('- item\n    $x$');

    expect(loadMathJax).toHaveBeenCalledTimes(1);
    expect(finishRenderMath).toHaveBeenCalledTimes(1);
  });

  it('ignores the removed legacy switch and always uses host math', async () => {
    window.__OWC_HOST_MATH_PREVIEW__ = false;
    const loadMathJax = vi.spyOn(obsidianApi, 'loadMathJax').mockResolvedValue(undefined);
    const finishRenderMath = vi.spyOn(obsidianApi, 'finishRenderMath').mockResolvedValue(undefined);
    const pipeline = new NativeRenderPipeline({
      nativeRenderer: async () => '<section>$x$</section>',
    });

    await pipeline.renderForPreview('$x$');

    expect(loadMathJax).toHaveBeenCalledTimes(1);
    expect(finishRenderMath).toHaveBeenCalledTimes(1);
    delete window.__OWC_HOST_MATH_PREVIEW__;
  });

  it('fails a formula article when the host math API is unavailable', async () => {
    obsidianApi.loadMathJax = undefined;
    obsidianApi.renderMath = undefined;
    obsidianApi.finishRenderMath = undefined;
    const pipeline = new NativeRenderPipeline({
      nativeRenderer: async () => `<section>${renderMathHtml('x', false)}</section>`,
    });

    await expect(pipeline.renderForPreview('$x$')).rejects.toThrow(/loadMathJax|renderMath|宿主 MathJax/);
  });
});
