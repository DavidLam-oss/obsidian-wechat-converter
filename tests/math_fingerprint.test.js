/*
## 核心功能

覆盖公式缓存身份对完整 DOM、computed 样式和上下文的变化敏感度。

## 输入

接收 jsdom 中的 CHTML 容器、样式表和不同缓存上下文。

## 输出

输出 Vitest 断言结果，保护长公式前缀碰撞和弱哈希回归。

## 定位

位于 tests/，只测试 `services/math-fingerprint.js`，不触达截图或上传。

## 依赖

关键依赖：Vitest、jsdom。

## 维护规则

- 同一公式必须稳定；不同 DOM / 样式 / 上下文必须分离。
- 不能只用 `data-owc-math-tex` 作为身份；测试必须覆盖 200 字符之后才不同的长公式。
*/

import { afterEach, describe, expect, it } from 'vitest';
import { buildMathFingerprint, hashMathSignature } from '../services/math-fingerprint.js';

const LONG_PREFIX = 'x'.repeat(200);

function createFormula({ tex = 'x', inner = '<mjx-math><mjx-mi>x</mjx-mi></mjx-math>', className = '' } = {}) {
  const element = document.createElement('mjx-container');
  element.setAttribute('jax', 'CHTML');
  element.setAttribute('data-owc-math-tex', tex);
  element.setAttribute('data-owc-math-display', 'inline');
  if (className) element.className = className;
  element.innerHTML = inner;
  document.body.appendChild(element);
  return element;
}

function fingerprint(element, tex = 'x', options = {}) {
  return buildMathFingerprint({
    element,
    kind: 'chtml',
    isBlock: false,
    tex,
    valign: 'baseline',
  }, {
    width: 760,
    pixelRatio: 3,
    padding: 2,
    cacheContext: 'theme-a',
    ...options,
  });
}

afterEach(() => {
  document.body.innerHTML = '';
  document.body.removeAttribute('style');
});

describe('math fingerprint', () => {
  it('separates long formulas that share the truncated 200-character prefix', () => {
    const first = createFormula({
      tex: LONG_PREFIX,
      inner: '<mjx-math><mjx-mi>a</mjx-mi></mjx-math>',
    });
    const second = createFormula({
      tex: LONG_PREFIX,
      inner: '<mjx-math><mjx-mi>b</mjx-mi></mjx-math>',
    });

    const firstKey = fingerprint(first, LONG_PREFIX);
    const secondKey = fingerprint(second, LONG_PREFIX);

    expect(firstKey).toMatch(/^[0-9a-f]{32}$/);
    expect(secondKey).toMatch(/^[0-9a-f]{32}$/);
    expect(firstKey).not.toBe(secondKey);
  });

  it('includes inherited computed color and element font size', () => {
    document.body.setCssStyles({ color: 'rgb(255, 0, 0)' });
    const red = createFormula();
    const redKey = fingerprint(red);

    document.body.setCssStyles({ color: 'rgb(0, 0, 255)' });
    const blue = createFormula();
    const blueKey = fingerprint(blue);

    expect(redKey).not.toBe(blueKey);

    const small = createFormula();
    const large = createFormula();
    small.setCssStyles({ fontSize: '20px' });
    large.setCssStyles({ fontSize: '28px' });

    expect(fingerprint(small)).not.toBe(fingerprint(large));
  });

  it('ignores volatile ids and does not mutate the live DOM', () => {
    const element = createFormula();
    element.id = 'math-1';
    const before = element.outerHTML;

    const first = fingerprint(element);
    element.id = 'math-2';
    const second = fingerprint(element);

    expect(first).toBe(second);
    expect(element.outerHTML).toBe(before.replace('math-1', 'math-2'));
    expect(element.id).toBe('math-2');
  });

  it('separates export contexts and emits a stable 128-bit hash', () => {
    const element = createFormula();

    expect(fingerprint(element, 'x', { width: 760 })).not.toBe(fingerprint(element, 'x', { width: 800 }));
    expect(fingerprint(element, 'x', { cacheContext: 'theme-a' }))
      .not.toBe(fingerprint(element, 'x', { cacheContext: 'theme-b' }));
    expect(hashMathSignature('same')).toBe(hashMathSignature('same'));
    expect(hashMathSignature('same')).not.toBe(hashMathSignature('different'));
  });

  it('keeps fallback identity sensitive to display mode and export context', () => {
    const base = { kind: 'chtml', isBlock: false, tex: 'x', valign: 'baseline' };

    expect(buildMathFingerprint(base, { width: 760 }))
      .not.toBe(buildMathFingerprint(base, { width: 800 }));
    expect(buildMathFingerprint({ ...base, isBlock: true }, { width: 760 }))
      .not.toBe(buildMathFingerprint(base, { width: 760 }));
    expect(buildMathFingerprint(base, { width: 760, accountId: 'a' }))
      .not.toBe(buildMathFingerprint(base, { width: 760, accountId: 'b' }));
  });
});
