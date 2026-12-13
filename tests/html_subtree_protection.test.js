/*
## 核心功能

覆盖 HTML 子树占位与恢复 helper 的嵌套、无命中和占位清理行为。

## 输入

接收 HTML 字符串、选择器、占位前缀和 marker 属性。

## 输出

输出 Vitest 断言结果，保护自定义主题与自定义 CSS 共用的保护契约。

## 定位

位于 tests/，是 DOM 后处理保护层的单元回归测试。

## 依赖

关键依赖：Vitest、jsdom、services/html-subtree-protection.js。

## 维护规则

- 不测试 juice 或具体主题样式，只测试占位与恢复。
- 恢复后不得残留内部 marker。
*/

import { describe, expect, it } from 'vitest';
import { protectHtmlSubtrees } from '../services/html-subtree-protection.js';

describe('html-subtree-protection', () => {
  it('protects the outermost matching subtree and restores it', () => {
    const html = [
      '<div class="owc-engagement-card" id="outer">',
      '<p>outer</p>',
      '<div class="owc-engagement-card" id="inner">inner</div>',
      '</div>',
      '<p id="after">after</p>',
    ].join('');

    const protection = protectHtmlSubtrees(html, {
      selector: '.owc-engagement-card',
      tokenPrefix: 'test-protected',
      markerAttribute: 'data-test-protected',
    });

    expect(protection.html).toContain('data-test-protected="test-protected-0"');
    expect(protection.html.match(/data-test-protected=/g)).toHaveLength(1);
    expect(protection.html).not.toContain('id="inner"');

    const restored = protection.restore(protection.html);
    expect(restored).toContain('id="outer"');
    expect(restored).toContain('id="inner"');
    expect(restored).toContain('id="after"');
    expect(restored).not.toContain('data-test-protected');
  });

  it('returns the original HTML when no subtree matches', () => {
    const html = '<p>plain</p>';
    const protection = protectHtmlSubtrees(html, {
      selector: '.missing',
      markerAttribute: 'data-test-protected',
    });

    expect(protection.html).toBe(html);
    expect(protection.restore(html)).toBe(html);
  });

  it('short-circuits absent simple tag selectors before DOM parsing', () => {
    const html = '<p>plain</p>';
    const protection = protectHtmlSubtrees(html, {
      selector: 'mjx-container',
      markerAttribute: 'data-test-protected',
    });

    expect(protection.html).toBe(html);
    expect(protection.restore(html)).toBe(html);
  });

  it('fails open for empty input or missing selector', () => {
    expect(protectHtmlSubtrees('', { selector: 'p' }).html).toBe('');
    const html = '<p>plain</p>';
    expect(protectHtmlSubtrees(html).html).toBe(html);
  });
});
