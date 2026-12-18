/*
## 核心功能

覆盖旧 SVG 公式容器到微信兼容结构的转换，以及宿主 CHTML 的原样保留。

## 输入

接收旧 SVG、CHTML、无 SVG 容器和 MathJax 插件函数。

## 输出

输出 Vitest 断言结果，保护标签分流、assistive MathML 清理和桥接属性。

## 定位

位于 tests/，是公式标签兼容层的单元回归测试。

## 依赖

关键依赖：Vitest、services/math-jax-tags.js。

## 维护规则

- 不在此文件加载真实 MathJax。
- 新增分流规则时必须同时覆盖旧 SVG 与 CHTML。
*/

import { describe, expect, it } from 'vitest';
import { attachMathJaxTagBridge, fixMathJaxTags } from '../services/math-jax-tags.js';

describe('math-jax-tags', () => {
  it('converts legacy inline SVG containers and removes assistive MathML', () => {
    const html = [
      '<mjx-container class="MathJax" jax="SVG">',
      '<mjx-assistive-mml>hidden formula</mjx-assistive-mml>',
      '<svg style="vertical-align: -0.5ex; top: 1px"><path data-c="1D465"/></svg>',
      '</mjx-container>',
    ].join('');

    const output = fixMathJaxTags(html);

    expect(output).toContain('<span data-owc-math="inline"');
    expect(output).toContain('translateY(-0.12em)');
    expect(output).not.toContain('mjx-assistive-mml');
    expect(output).not.toContain('hidden formula');
    expect(output).toContain('max-width:300vw !important');
    expect(output).toContain('vertical-align:middle');
    expect(output).toContain('transform: translateY(1px)');
  });

  it('converts legacy block SVG containers to sections', () => {
    const html = [
      '<mjx-container display="true" jax="SVG">',
      '<svg><path data-c="1D465"/></svg>',
      '</mjx-container>',
    ].join('');

    const output = fixMathJaxTags(html);

    expect(output).toContain('<section data-owc-math="block"');
    expect(output).toContain('max-width:100%');
    expect(output).toContain('margin:1em auto');
  });

  it('preserves CHTML containers and their assistive MathML', () => {
    const html = [
      '<mjx-container class="MathJax" jax="CHTML">',
      '<mjx-math><mjx-mi class="mjx-i"><mjx-c class="mjx-c1D465"></mjx-c></mjx-mi></mjx-math>',
      '<mjx-assistive-mml>accessible text</mjx-assistive-mml>',
      '</mjx-container>',
    ].join('');

    expect(fixMathJaxTags(html)).toBe(html);
  });

  it('preserves containers without an SVG fallback marker', () => {
    const html = '<mjx-container class="MathJax"><mjx-math></mjx-math></mjx-container>';
    expect(fixMathJaxTags(html)).toBe(html);
  });

  it('keeps the MathJax plugin callable while attaching the tag bridge', () => {
    const plugin = () => {};
    const attached = attachMathJaxTagBridge(plugin);

    expect(typeof attached).toBe('function');
    expect(attached.fixMathJaxTags).toBe(fixMathJaxTags);
    expect(() => Reflect.apply(attachMathJaxTagBridge, undefined, [{}])).toThrow(TypeError);
  });
});
