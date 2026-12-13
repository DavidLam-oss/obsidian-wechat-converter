/*
## 核心功能

覆盖行内 dollar 公式定界符规则与替换扫描的 Vitest 测试用例。

## 输入

接收包含公式、价格、转义 dollar 和跨行文本的 Markdown 片段。

## 输出

输出自动化断言结果，保护 Triplet 与 markdown-it 的公式边界一致。

## 定位

位于 tests/，是公式词法 helper 的单元回归测试。

## 依赖

关键依赖：Vitest 和 services/math-delimiter-rules.js。

## 维护规则

- 价格文本必须保留，合法公式必须被替换。
- 新增边界时应同时验证 escaped dollar 与跨行行为。
*/

import { describe, expect, it } from 'vitest';

const {
  getInlineMathDelimiterState,
  replaceInlineDollarMath,
} = require('../services/math-delimiter-rules.js');

describe('inline dollar math delimiter rules', () => {
  it('rejects a closing dollar followed by a digit', () => {
    const source = '价格 $5、$10';
    const closingPosition = source.indexOf('$', 5);

    expect(getInlineMathDelimiterState(source, closingPosition).can_close).toBe(false);
  });

  it('leaves consecutive currency amounts untouched', () => {
    const source = '价格文本：$5、$10、$100，不应被当成行内公式。';

    expect(replaceInlineDollarMath(source, () => 'FORMULA')).toBe(source);
  });

  it('replaces valid formulas and preserves escaped dollars', () => {
    const source = String.raw`价格 $5，公式 $x+1$，转义 \$y\$。`;
    const result = replaceInlineDollarMath(source, (formula) => `[${formula}]`);

    expect(result).toBe(String.raw`价格 $5，公式 [x+1]，转义 \$y\$。`);
  });

  it('does not pair delimiters across lines', () => {
    const source = '价格 $5\n公式 $x$';

    expect(replaceInlineDollarMath(source, (formula) => `[${formula}]`))
      .toBe('价格 $5\n公式 [x]');
  });
});
