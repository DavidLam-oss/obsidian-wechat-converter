/*
## 核心功能

覆盖 task list rendering 相关行为的 Vitest 测试用例。

## 输入

接收被测模块、mock 的 Obsidian/jsdom 环境、fixture Markdown/HTML 和断言数据。

## 输出

输出自动化断言结果，保护渲染、同步、设置、安全或 UI 行为不回归。

## 定位

位于 tests/，是回归测试层；测试应描述用户可见或服务契约行为。

## 依赖

关键依赖：Vitest、项目 mock/helper，以及被测的 task list rendering 模块。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 tests 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import { describe, it, expect, beforeAll } from 'vitest';
import { preprocessMarkdownForNative } from '../services/native-renderer';
import { LIST_HANGING_INDENT } from '../themes/apple-theme-config';

const { createLegacyConverter } = require('./helpers/render-runtime.js');

describe('Task List Rendering & Styling', () => {
  let converter;

  beforeAll(async () => {
    converter = await createLegacyConverter();
  });

  it('should render unchecked task list item correctly with custom styled checkbox and list-style: none', async () => {
    const input = '- [ ] 待办任务事项';
    const preprocessed = preprocessMarkdownForNative(input);
    expect(preprocessed).toBe('- ☐ 待办任务事项');

    const html = await converter.convert(preprocessed);
    
    // Check that list-style-type: none and the shared safe hanging indent are applied to the <li> element
    expect(html).toContain('list-style-type: none');
    expect(html).toContain(`margin-left: -${LIST_HANGING_INDENT.task}px`);

    // Check that the checkbox is styled in a span with the theme color
    expect(html).toContain('<span style="display: inline-block; font-size: 1.15em; font-weight: bold; margin-right: 6px; vertical-align: -0.05em; color: #0366d6; line-height: 1;">☐</span>');
    expect(html).toContain('待办任务事项');
  });

  it('should render checked task list item correctly with strikethrough and gray color for text', async () => {
    const input = '- [x] 已完成任务事项';
    const preprocessed = preprocessMarkdownForNative(input);
    expect(preprocessed).toBe('- ☑ 已完成任务事项');

    const html = await converter.convert(preprocessed);

    // Check list item styling
    expect(html).toContain('list-style-type: none');
    expect(html).toContain(`margin-left: -${LIST_HANGING_INDENT.task}px`);

    // Check checkbox styling
    expect(html).toContain('<span style="display: inline-block; font-size: 1.15em; font-weight: bold; margin-right: 6px; vertical-align: -0.05em; color: #8f959e; line-height: 1;">☑</span>');
    
    // Check text is wrapped with strikethrough and gray color
    expect(html).toContain('<span style="text-decoration: line-through; color: #8f959e;">已完成任务事项</span>');
  });

  it('should render checked task list item containing bold text correctly', async () => {
    const input = '- [x] **重要** 任务事项';
    const preprocessed = preprocessMarkdownForNative(input);
    const html = await converter.convert(preprocessed);

    // Check checkbox styling
    expect(html).toContain('<span style="display: inline-block; font-size: 1.15em; font-weight: bold; margin-right: 6px; vertical-align: -0.05em; color: #8f959e; line-height: 1;">☑</span>');
    
    // Check that both strong text and regular text are wrapped inside the strikethrough span
    expect(html).toContain('<span style="text-decoration: line-through; color: #8f959e;"><strong');
    expect(html).toContain('重要</strong> 任务事项</span>');
  });

  it('should keep the serif theme task checkbox inside the list gutter', async () => {
    const serifConverter = await createLegacyConverter({
      themeOptions: { theme: 'serif', fontFamily: 'serif' },
    });
    const input = preprocessMarkdownForNative('- [ ] 优雅主题待办');
    const html = await serifConverter.convert(input);
    const container = document.createElement('div');
    container.innerHTML = html;

    const list = container.querySelector('ul');
    const taskItem = container.querySelector('li');
    expect(list?.getAttribute('style')).toContain('padding-left: 20px');
    expect(taskItem?.getAttribute('style')).toContain(`margin-left: -${LIST_HANGING_INDENT.task}px`);
  });
});
