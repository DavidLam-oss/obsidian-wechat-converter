/*
## 核心功能

覆盖 Mermaid 源码识别、渲染状态判断和失败降级提示的 Vitest 测试用例。

## 输入

接收 Mermaid Markdown、模拟的 Obsidian 渲染 DOM、日志函数和断言数据。

## 输出

输出自动化断言结果，保护 Obsidian Mermaid 兼容边界不静默回归。

## 定位

位于 tests/，是 Mermaid 兼容层的回归测试。

## 依赖

关键依赖：Vitest 和被测的 mermaid-render-state 模块。

## 维护规则

- 兼容行为变化时同步更新本文件，避免只改实现不锁契约。
- 保持测试只覆盖状态判断与降级，不复制 Mermaid 实际渲染器的逻辑。
*/

import { describe, it, expect, vi } from 'vitest';

const {
  countMermaidFencesInMarkdown,
  getMermaidRenderState,
  markUnrenderedMermaidDiagrams,
} = require('../services/mermaid-render-state');

describe('Mermaid render state', () => {
  it('should count Mermaid fences across backtick and tilde blocks', () => {
    const markdown = [
      '~~~mermaid',
      'flowchart LR',
      'A-->B',
      '~~~',
      '',
      '```mermaid',
      'graph TD',
      'A-->B',
      '```',
    ].join('\n');

    expect(countMermaidFencesInMarkdown(markdown)).toBe(2);
  });

  it('should ignore Mermaid-looking fences nested inside a larger code fence', () => {
    const markdown = [
      '````markdown',
      '```mermaid',
      'graph TD',
      'A-->B',
      '```',
      '````',
    ].join('\n');

    expect(countMermaidFencesInMarkdown(markdown)).toBe(0);
  });

  it('should replace an unrendered Mermaid code block with a visible fallback', () => {
    const root = document.createElement('div');
    root.innerHTML = [
      '<p>before</p>',
      '<div class="block-language-mermaid"><pre><code class="language-mermaid">graph TD\nA-->B</code></pre></div>',
      '<p>after</p>',
    ].join('');
    const warn = vi.fn();

    const marked = markUnrenderedMermaidDiagrams(root, {
      expectedCount: 1,
      sourcePath: 'notes/diagram.md',
      warn,
    });

    expect(marked).toBe(1);
    expect(root.querySelector('pre')).toBeNull();
    expect(root.querySelectorAll('[data-owc-mermaid-fallback]')).toHaveLength(1);
    expect(root.querySelector('[data-owc-mermaid-fallback]')?.textContent).toContain('Mermaid 图表未能渲染');
    expect(root.textContent).toContain('before');
    expect(root.textContent).toContain('after');
    expect(warn).toHaveBeenCalledWith(
      '[Mermaid] 检测到未完成渲染的图表，已替换为可见降级提示。',
      expect.objectContaining({
        sourcePath: 'notes/diagram.md',
        expectedCount: 1,
        renderedCount: 0,
        fallbackCount: 1,
      })
    );
  });

  it('should treat an empty Mermaid host as unrendered', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div class="mermaid"></div>';

    expect(getMermaidRenderState(root)).toEqual({
      rendered: 0,
      pending: 1,
      unrendered: 1,
    });

    expect(markUnrenderedMermaidDiagrams(root, {
      expectedCount: 1,
      warn: vi.fn(),
    })).toBe(1);
    expect(root.querySelectorAll('[data-owc-mermaid-fallback]')).toHaveLength(1);
  });

  it('should append a fallback when the renderer drops the diagram entirely', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>diagram disappeared</p>';

    expect(markUnrenderedMermaidDiagrams(root, {
      expectedCount: 1,
      warn: vi.fn(),
    })).toBe(1);
    expect(root.querySelectorAll('[data-owc-mermaid-fallback]')).toHaveLength(1);
  });

  it('should not duplicate an existing fallback on repeated checks', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div data-owc-mermaid-fallback="true">fallback</div>';
    const warn = vi.fn();

    expect(markUnrenderedMermaidDiagrams(root, {
      expectedCount: 1,
      warn,
    })).toBe(0);
    expect(root.querySelectorAll('[data-owc-mermaid-fallback]')).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });
});
