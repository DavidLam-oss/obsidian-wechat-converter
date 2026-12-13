/*
## 核心功能

覆盖 AI 生成笔记中 bracket 公式定界符到 Obsidian dollar 语法的兼容归一化。

## 输入

接收 Markdown 文本、代码区、转义和现有 dollar 公式样例。

## 输出

输出 Vitest 断言结果，保护自动转换、误伤边界和幂等性。

## 定位

位于 tests/，只测试 `services/math-delimiter-compat.js`。

## 依赖

关键依赖：Vitest。

## 维护规则

- 每个支持场景都要有正例；代码区、转义、字面量和未闭合输入都要有反例。
- 不把 `\[...\]` 中非独立成行的普通文本误判为公式。
*/

import { describe, expect, it } from 'vitest';
import {
  hasPairedDollarMath,
  normalizeMathDelimiters,
} from '../services/math-delimiter-compat.js';

describe('math delimiter compatibility', () => {
  it('converts inline bracket math to dollar math', () => {
    const result = normalizeMathDelimiters('Energy is \\(E=mc^2\\).');

    expect(result.markdown).toBe('Energy is $E=mc^2$.');
    expect(result.converted).toBe(1);
  });

  it('converts standalone block bracket math, including multi-line content', () => {
    const result = normalizeMathDelimiters([
      'Before',
      '\\[',
      '\\int_0^1 x^2 dx',
      '\\]',
      'After',
    ].join('\n'));

    expect(result.markdown).toBe([
      'Before',
      '$$',
      '\\int_0^1 x^2 dx',
      '$$',
      'After',
    ].join('\n'));
    expect(result.converted).toBe(1);
  });

  it('converts same-line standalone block math and preserves blockquote prefixes', () => {
    const result = normalizeMathDelimiters([
      '> \\[E=mc^2\\]',
      '> \\[',
      '> a+b',
      '> \\]',
    ].join('\n'));

    expect(result.markdown).toBe([
      '> $$E=mc^2$$',
      '> $$',
      '> a+b',
      '> $$',
    ].join('\n'));
    expect(result.converted).toBe(2);
  });

  it('leaves mid-line escaped brackets and literal bracket text unchanged', () => {
    const input = 'Text \\[0\\] is an escaped literal, not display math.';

    const result = normalizeMathDelimiters(input);

    expect(result.markdown).toBe(input);
    expect(result.converted).toBe(0);
  });

  it('leaves fenced code, inline code, and HTML code unchanged', () => {
    const input = [
      '```md',
      '\\(x\\)',
      '\\[',
      'y',
      '\\]',
      '```',
      'Inline `\\(z\\)` code.',
      '<pre>\\(w\\)</pre>',
      '<code>\\(v\\)</code>',
    ].join('\n');

    const result = normalizeMathDelimiters(input);

    expect(result.markdown).toBe(input);
    expect(result.converted).toBe(0);
  });

  it('leaves double-backslash escapes literal', () => {
    const input = String.raw`\\(x\\) and \\[y\\]`;

    const result = normalizeMathDelimiters(input);

    expect(result.markdown).toBe(input);
    expect(result.converted).toBe(0);
  });

  it('does not convert brackets inside existing dollar math', () => {
    const input = 'Already $\\text{\\(x\\)}$ and $$\\text{\\[y\\]}$$.';

    const result = normalizeMathDelimiters(input);

    expect(result.markdown).toBe(input);
    expect(result.converted).toBe(0);
  });

  it('does not convert brackets inside multi-line dollar blocks', () => {
    const input = [
      '$$',
      '\\text{\\(x\\)} + \\text{\\[y\\]}',
      '$$',
      'After \\(z\\)',
    ].join('\n');

    const result = normalizeMathDelimiters(input);

    expect(result.markdown).toBe([
      '$$',
      '\\text{\\(x\\)} + \\text{\\[y\\]}',
      '$$',
      'After $z$',
    ].join('\n'));
    expect(result.converted).toBe(1);
  });

  it('leaves unclosed and empty bracket pairs unchanged', () => {
    const input = [
      'Unclosed \\(x',
      'Empty \\[\\]',
      'Unclosed block \\[',
      'content',
    ].join('\n');

    const result = normalizeMathDelimiters(input);

    expect(result.markdown).toBe(input);
    expect(result.converted).toBe(0);
  });

  it('does not treat unclosed frontmatter as an unclosed frontmatter block', () => {
    const input = [
      '---',
      'title: note',
      'Body \\(x\\)',
    ].join('\n');

    const result = normalizeMathDelimiters(input);

    expect(result.markdown).toBe([
      '---',
      'title: note',
      'Body $x$',
    ].join('\n'));
    expect(result.converted).toBe(1);
  });

  it('does not rescan to the end for consecutive unclosed block openers', () => {
    const input = [
      ...Array.from({ length: 500 }, () => '\\['),
      'Body \\(x\\)',
    ].join('\n');

    const result = normalizeMathDelimiters(input);

    expect(result.markdown.endsWith('Body $x$')).toBe(true);
    expect(result.converted).toBe(1);
  });

  it('skips frontmatter', () => {
    const input = [
      '---',
      'title: \\(not math\\)',
      '---',
      'Body \\(x\\)',
    ].join('\n');

    const result = normalizeMathDelimiters(input);

    expect(result.markdown).toBe([
      '---',
      'title: \\(not math\\)',
      '---',
      'Body $x$',
    ].join('\n'));
    expect(result.converted).toBe(1);
  });

  it('is idempotent', () => {
    const input = 'A \\(x\\) B\n\\[\ny\n\\]';
    const first = normalizeMathDelimiters(input);
    const second = normalizeMathDelimiters(first.markdown);

    expect(first.converted).toBe(2);
    expect(second.markdown).toBe(first.markdown);
    expect(second.converted).toBe(0);
  });
});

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

  it('detects bracket math only after normalization', () => {
    const input = 'Energy is \\(E=mc^2\\).';

    expect(hasPairedDollarMath(input)).toBe(false);
    expect(hasPairedDollarMath(normalizeMathDelimiters(input).markdown)).toBe(true);
  });
});
