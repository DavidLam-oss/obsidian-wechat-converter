/*
## 核心功能

覆盖 Obsidian 原生 dollar 数学公式的加载判定。

## 输入

接收 Markdown 文本、代码区、frontmatter、价格文本和 bracket 样例。

## 输出

输出 Vitest 断言结果，保护成对 dollar 检测与误加载边界。

## 定位

位于 tests/，只测试 `services/math-source.js`。

## 依赖

关键依赖：Vitest。

## 维护规则

- 正例覆盖行内、单行块级和跨行块级公式。
- 反例覆盖价格、未闭合 dollar、frontmatter、代码区和 bracket 语法。
*/

import { describe, expect, it } from 'vitest';
import { hasPairedDollarMath } from '../services/math-source.js';

describe('paired dollar math detection', () => {
  it('detects inline, same-line block, and multi-line block math', () => {
    expect(hasPairedDollarMath('Energy is $E=mc^2$.')).toBe(true);
    expect(hasPairedDollarMath('$$E=mc^2$$')).toBe(true);
    expect(hasPairedDollarMath(['$$', 'E=mc^2', '$$'].join('\n'))).toBe(true);
  });

  it('does not treat price text or single dollars as math', () => {
    expect(hasPairedDollarMath('Price $5 and $10.')).toBe(false);
    expect(hasPairedDollarMath('Only one $ sign.')).toBe(false);
    expect(hasPairedDollarMath('Unclosed $$ block')).toBe(false);
  });

  it('ignores frontmatter, fenced code, inline code, and HTML code', () => {
    const input = [
      '---',
      'price: $5',
      '---',
      '```md',
      '$x$',
      '```',
      'Inline `$y$` and <code>$z$</code>.',
    ].join('\n');

    expect(hasPairedDollarMath(input)).toBe(false);
  });

  it('does not treat bracket delimiters as Obsidian math syntax', () => {
    const inline = String.raw`Energy is \(E=mc^2\).`;
    const block = String.raw`\[
E=mc^2
\]`;

    expect(hasPairedDollarMath(inline)).toBe(false);
    expect(hasPairedDollarMath(block)).toBe(false);
  });
});
