/*
## 核心功能

覆盖宿主 CHTML markdown-it 公式规则的词法边界与输出契约。

## 输入

接收 markdown-it 实例、宿主 MathJax mock 和公式 Markdown。

## 输出

输出 Vitest 断言结果，保护 `$...$` / `$$...$$` 解析、代码区豁免和数据属性。

## 定位

位于 tests/，是宿主公式解析层的单元回归测试。

## 依赖

关键依赖：Vitest、markdown-it、obsidian mock、services/markdown-it-math.js。

## 维护规则

- 只测试公式词法与 renderer 输出，不测试截图或发布链路。
- 每个用例都必须先完成宿主 MathJax 加载。
*/

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { obsidianApi } from '../services/obsidian-compat.js';
import { markdownItMath } from '../services/markdown-it-math.js';
import { ensureMathJaxLoaded, resetMathRendererForTests } from '../services/math-renderer.js';

const markdownModule = require('../lib/markdown-it.min.js');
if (typeof markdownModule !== 'function') throw new TypeError('Expected the embedded markdown-it constructor');
const MarkdownIt = /** @type {new (options: {html: boolean, linkify: boolean}) => {use(plugin: typeof markdownItMath): void, render(markdown: string): string}} */ (markdownModule);

const ORIGINAL_HOST_API = {
  loadMathJax: obsidianApi.loadMathJax,
  renderMath: obsidianApi.renderMath,
  finishRenderMath: obsidianApi.finishRenderMath,
};

function createMarkdown() {
  const md = new MarkdownIt({ html: false, linkify: false });
  md.use(markdownItMath);
  return md;
}

describe('markdown-it host math', () => {
  beforeEach(async () => {
    resetMathRendererForTests();
    Object.assign(obsidianApi, ORIGINAL_HOST_API);
    await ensureMathJaxLoaded();
  });

  afterEach(() => {
    Object.assign(obsidianApi, ORIGINAL_HOST_API);
    resetMathRendererForTests();
  });

  it('renders inline math with CHTML and source metadata', () => {
    const html = createMarkdown().render('Energy is $E=mc^2$.');

    expect(html).toContain('<mjx-container');
    expect(html).toContain('jax="CHTML"');
    expect(html).toContain('data-owc-math-tex="E=mc^2"');
    expect(html).toContain('data-owc-math-display="inline"');
  });

  it('renders block math as a block-decorated container', () => {
    const html = createMarkdown().render('$$\na+b\n$$');

    expect(html).toContain('<mjx-container');
    expect(html).toContain('display="true"');
    expect(html).toContain('data-owc-math-display="block"');
    expect(html).toContain('data-owc-math-tex="a+b"');
  });

  it('leaves currency and escaped dollars as text', () => {
    const md = createMarkdown();

    expect(md.render('Price is $100.')).not.toContain('<mjx-container');
    expect(md.render(String.raw`Escaped \$x\$ stays text.`)).not.toContain('<mjx-container');
    expect(md.render('Unclosed $x stays text.')).not.toContain('<mjx-container');
  });

  it('preserves consecutive currency amounts separated by Chinese punctuation', () => {
    const html = createMarkdown().render('价格文本：$5、$10、$100，不应被当成行内公式。');

    expect(html).not.toContain('<mjx-container');
    expect(html).toContain('$5');
    expect(html).toContain('$10');
    expect(html).toContain('$100');
  });

  it('leaves an unclosed block opening as text without swallowing following paragraphs', () => {
    const html = createMarkdown().render([
      '未闭合块级：',
      '$$',
      '这一段不应该变成公式。',
      '',
      '后续段落仍然必须显示。',
    ].join('\n'));

    expect(html).not.toContain('<mjx-container');
    expect(html).toContain('这一段不应该变成公式。');
    expect(html).toContain('后续段落仍然必须显示。');
  });

  it('does not parse dollars inside code spans or fenced blocks', () => {
    const md = createMarkdown();
    const html = md.render([
      'Inline `$x$` code.',
      '',
      '```md',
      '$y$',
      '$$z$$',
      '```',
    ].join('\n'));

    expect(html).not.toContain('<mjx-container');
    expect(html).toContain('<code>$x$</code>');
    expect(html).toContain('$y$');
  });

  it('truncates and escapes source metadata without changing rendered TeX', () => {
    const longFormula = `${'x'.repeat(180)}<tag>${'y'.repeat(40)}`;
    const html = createMarkdown().render(`$${longFormula}$`);

    expect(html).toContain('<mjx-container');
    expect(html).toContain('&lt;tag&gt;');
    const metadata = html.match(/data-owc-math-tex="([^"]*)"/)?.[1] || '';
    expect(Array.from(metadata.replace(/&lt;/g, '<').replace(/&gt;/g, '>')).length).toBe(200);
    const rawMetadata = html.match(/data-owc-math-tex-raw="([^"]*)"/)?.[1] || '';
    expect(rawMetadata.replace(/&lt;/g, '<').replace(/&gt;/g, '>')).toBe(longFormula);
  });

  it('preserves newlines and percent comments in data-owc-math-tex-raw only when needed', () => {
    const md = createMarkdown();
    const simpleHtml = md.render('$a+b$');
    expect(simpleHtml).not.toContain('data-owc-math-tex-raw');

    const percentBlockHtml = md.render('$$\na + b % note\n+ c\n$$');
    expect(percentBlockHtml).toContain('data-owc-math-tex-raw="a + b % note&#10;+ c"');
  });
});
