/*
## 核心功能

覆盖 services/math-renderer.js 的宿主 MathJax 加载、失败重试和渲染契约。

## 输入

接收 Obsidian mock API、开发开关和被模拟的加载/渲染结果。

## 输出

输出 Vitest 断言结果，保护宿主 API 缺失时的 fail-fast 与无公式路径不误伤。

## 定位

位于 tests/，是宿主公式适配层的单元回归测试。

## 依赖

关键依赖：Vitest、obsidian mock、services/math-renderer.js。

## 维护规则

- 每个用例必须重置模块级加载状态。
- 不依赖真实 Obsidian 进程。
*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { obsidianApi } from '../services/obsidian-compat.js';
import {
  MathHostUnavailableError,
  ensureMathJaxLoaded,
  finishMathRender,
  isHostMathAvailable,
  isHostMathPreviewEnabled,
  renderMathHtml,
  resetMathRendererForTests,
} from '../services/math-renderer.js';

const ORIGINAL_HOST_API = {
  loadMathJax: obsidianApi.loadMathJax,
  renderMath: obsidianApi.renderMath,
  finishRenderMath: obsidianApi.finishRenderMath,
};

describe('math-renderer', () => {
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

  it('deduplicates concurrent loadMathJax calls', async () => {
    const loadMathJax = vi.spyOn(obsidianApi, 'loadMathJax').mockResolvedValue(undefined);

    await Promise.all([ensureMathJaxLoaded(), ensureMathJaxLoaded()]);
    await ensureMathJaxLoaded();

    expect(loadMathJax).toHaveBeenCalledTimes(1);
    expect(isHostMathAvailable()).toBe(true);
  });

  it('records load failure without throwing, reports host unavailable, and retries later', async () => {
    let attempts = 0;
    vi.spyOn(obsidianApi, 'loadMathJax').mockImplementation(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('load failed');
    });

    await expect(ensureMathJaxLoaded()).resolves.toBeUndefined();
    expect(() => renderMathHtml('x', false)).toThrow(MathHostUnavailableError);

    await ensureMathJaxLoaded();
    expect(() => renderMathHtml('x', false)).not.toThrow(/MATH_HOST_UNAVAILABLE/);
    expect(attempts).toBe(2);
  });

  it('fails fast when renderMath is unavailable', async () => {
    obsidianApi.renderMath = undefined;
    await ensureMathJaxLoaded();

    expect(() => renderMathHtml('x', false)).toThrow(MathHostUnavailableError);
  });

  it('does not wrap content-level renderMath errors as host errors', async () => {
    vi.spyOn(obsidianApi, 'renderMath').mockImplementation(() => {
      throw new Error('bad tex');
    });
    await ensureMathJaxLoaded();

    expect(() => renderMathHtml('\\frac{', false)).toThrow('bad tex');
    expect(() => renderMathHtml('\\frac{', false)).not.toThrow(MathHostUnavailableError);
  });

  it('returns CHTML outerHTML and calls finishRenderMath once per batch', async () => {
    const finishRenderMath = vi.spyOn(obsidianApi, 'finishRenderMath');
    await ensureMathJaxLoaded();

    const html = renderMathHtml('E=mc^2', false);
    await finishMathRender();

    expect(html).toContain('<mjx-container');
    expect(html).toContain('jax="CHTML"');
    expect(finishRenderMath).toHaveBeenCalledTimes(1);
  });

  it('reads the development switch only from the active window', () => {
    expect(isHostMathPreviewEnabled()).toBe(false);
    window.__OWC_HOST_MATH_PREVIEW__ = true;
    expect(isHostMathPreviewEnabled()).toBe(true);
  });
});
