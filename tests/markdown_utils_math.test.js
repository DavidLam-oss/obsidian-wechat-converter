/*
## 核心功能

覆盖 markdown-utils 中未闭合块级公式转义逻辑的 Vitest 测试用例。

## 输入

接收包含块级 dollar 定界符、引用前缀和围栏代码的 Markdown 字符串。

## 输出

输出自动化断言结果，保护未闭合 `$$` 不吞正文且不误伤有效公式。

## 定位

位于 tests/，是 markdown 预处理工具的单元回归测试。

## 依赖

关键依赖：Vitest 和 services/markdown-utils.js。

## 维护规则

- 只覆盖转义 helper 的边界，不重复 triplet renderer 的集成测试。
- 新增用例时同时验证会吞正文的未闭合 opener 和应保留的成对定界符。
*/

import { describe, it, expect } from 'vitest';

const { escapeUnclosedBlockMathOpeners } = require('../services/markdown-utils.js');

describe('escapeUnclosedBlockMathOpeners', () => {
  it('escapes a lone block delimiter line', () => {
    expect(escapeUnclosedBlockMathOpeners('$$\n后续正文')).toBe('\\$\\$\n后续正文');
  });

  it('leaves paired block delimiters untouched', () => {
    const input = '$$\nE=mc^2\n$$';
    expect(escapeUnclosedBlockMathOpeners(input)).toBe(input);
  });

  it('escapes only the trailing unpaired delimiter', () => {
    expect(escapeUnclosedBlockMathOpeners('$$\na\n$$\n$$\nb'))
      .toBe('$$\na\n$$\n\\$\\$\nb');
  });

  it('ignores delimiter lines inside fenced code', () => {
    const input = '```\n$$\n```';
    expect(escapeUnclosedBlockMathOpeners(input)).toBe(input);
  });

  it('handles blockquote prefixes', () => {
    expect(escapeUnclosedBlockMathOpeners('> $$\n> 正文')).toBe('> \\$\\$\n> 正文');
  });

  it('does not touch inline code or single-line block formulas', () => {
    const input = '`$$`\n\n$$E=mc^2$$';
    expect(escapeUnclosedBlockMathOpeners(input)).toBe(input);
  });
});
