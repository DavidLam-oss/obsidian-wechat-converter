/*
## 核心功能

覆盖公式展示归一化的 CHTML/SVG 分流、基线与幂等契约。

## 输入

接收 CHTML、旧 SVG 和预渲染占位公式 HTML。

## 输出

输出 Vitest 断言结果，保护 `normalizeMathPresentation()` 与注入后的展示一致性。

## 定位

位于 tests/，是 triplet serializer 公式展示层的单元回归测试。

## 依赖

关键依赖：Vitest、jsdom、services/obsidian-triplet-serializer-parity.js。

## 维护规则

- 每个用例至少连续归一化两次，显式验证幂等。
- CHTML 用例必须验证原始 vertical-align 被保存且不被 middle 覆盖。
*/

import { describe, expect, it } from 'vitest';
import {
  injectPreRenderedMathFormulas,
  normalizeMathPresentation,
} from '../services/obsidian-triplet-serializer-parity.js';

function createContainer(html) {
  const container = document.createElement('div');
  container.innerHTML = html;
  return container;
}

describe('math presentation normalization', () => {
  it('preserves CHTML baseline and stays idempotent', () => {
    const container = createContainer([
      '<p>',
      '<mjx-container class="MathJax" jax="CHTML" style="vertical-align: 2px">',
      '<mjx-math><mjx-mi class="mjx-i"><mjx-c class="mjx-c1D465"></mjx-c></mjx-mi></mjx-math>',
      '</mjx-container>',
      '</p>',
    ].join(''));
    const math = container.querySelector('mjx-container');

    normalizeMathPresentation(container);
    const firstHtml = math.outerHTML;
    normalizeMathPresentation(container);

    expect(math.outerHTML).toBe(firstHtml);
    expect(math.getAttribute('data-owc-math-valign')).toBe('2px');
    expect(math.getAttribute('style')).toContain('display: inline-block');
    expect(math.getAttribute('style')).toContain('margin: 0px 1px');
    expect(math.getAttribute('style')).not.toContain('vertical-align: middle');
    expect(math.getAttribute('style')).not.toContain('translateY');
  });

  it('normalizes block CHTML without adding inline offsets', () => {
    const container = createContainer([
      '<p style="text-align:justify;text-align-last:left;">',
      '<mjx-container jax="CHTML" display="true">',
      '<mjx-math></mjx-math>',
      '</mjx-container>',
      '</p>',
    ].join(''));
    const math = container.querySelector('mjx-container');

    normalizeMathPresentation(container);
    normalizeMathPresentation(container);

    expect(math.getAttribute('style')).toContain('width: 100%');
    expect(math.getAttribute('style')).toContain('overflow-x: auto');
    expect(math.getAttribute('style')).toContain('text-align: center');
    expect(math.getAttribute('style')).toContain('text-align-last: auto');
    expect(math.getAttribute('style')).not.toContain('translateY');
  });

  it('keeps legacy SVG normalization idempotent', () => {
    const container = createContainer([
      '<mjx-container jax="SVG">',
      '<svg role="img" style="vertical-align: -0.5ex; top: 1px"><path data-c="1D465"/></svg>',
      '</mjx-container>',
    ].join(''));
    const math = container.querySelector('mjx-container');
    const svg = container.querySelector('svg');

    normalizeMathPresentation(container);
    const firstMathHtml = math.outerHTML;
    const firstSvgHtml = svg.outerHTML;
    normalizeMathPresentation(container);

    expect(math.outerHTML).toBe(firstMathHtml);
    expect(svg.outerHTML).toBe(firstSvgHtml);
    expect(svg.getAttribute('style')).toContain('display:inline-block');
    expect(svg.getAttribute('style')).toContain('vertical-align:middle');
  });

  it('normalizes injected pre-rendered CHTML once', () => {
    const html = '<p>__OWC_MATH_TEST__</p>';
    const rendered = [
      '<mjx-container jax="CHTML" display="true" style="vertical-align: 3px">',
      '<mjx-math></mjx-math>',
      '</mjx-container>',
    ].join('');

    const formula = { placeholder: '__OWC_MATH_TEST__', rendered, isBlock: true };
    const output = injectPreRenderedMathFormulas(html, [formula]);
    const container = createContainer(output);
    const math = container.querySelector('mjx-container');

    expect(math.getAttribute('data-owc-math-valign')).toBe('3px');
    expect(math.getAttribute('style')).toContain('width: 100%');
    expect(math.getAttribute('data-owc-math-normalized')).toBe('1');
  });
});
