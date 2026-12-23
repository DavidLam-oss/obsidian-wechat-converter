/*
## 核心功能

针对 services/custom-css-inliner.js 的单元测试。

## 输入

- CSS 文本（含危险语法、@media、普通选择器、!important）
- HTML 文本（含已有 inline style 的元素）
- 模拟 plugin 对象（settings + app.vault）

## 输出

Vitest 断言结果，验证 sanitize / scope / inline / resolve 四个接口的行为契约。

## 定位

位于 tests/，是自定义 CSS 功能的回归测试层。

## 依赖

关键依赖：Vitest、被测模块 services/custom-css-inliner.js。

## 维护规则

- 修改 inliner 逻辑后同步更新本文件说明书与测试用例。
- 保持职责边界清晰，只测 inliner 本身，集成路径在更上层测试覆盖。
*/

import { describe, it, expect } from 'vitest';
import {
  sanitizeCustomCss,
  scopeCustomCss,
  inlineCustomCss,
  resolveCustomCssFromSettings,
} from '../services/custom-css-inliner.js';

describe('custom-css-inliner', () => {
  describe('sanitizeCustomCss', () => {
    it('允许普通样式规则', () => {
      expect(sanitizeCustomCss('p { color: red; }').usable).toBe(true);
    });

    it('拦截 expression()', () => {
      const result = sanitizeCustomCss('div { width: expression(1+1); color: red; }');
      expect(result.usable).toBe(true);
      expect(result.diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'custom-css-expression-blocked' }),
      ]));
    });

    it('拦截 javascript: url', () => {
      const result = sanitizeCustomCss('div { background: url(javascript:alert(1)); }');
      expect(result.diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'custom-css-resource-url-blocked' }),
      ]));
    });

    it('拦截 @import', () => {
      const result = sanitizeCustomCss('@import url("https://example.com/a.css");');
      expect(result.diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'custom-css-import-blocked' }),
      ]));
    });
  });

  describe('scopeCustomCss', () => {
    it('给普通选择器加根作用域前缀', () => {
      const css = 'p { color: red; }';
      expect(scopeCustomCss(css)).toContain('.owc-article-root p');
    });

    it('给选择器组加前缀', () => {
      const css = 'p, h1 { color: red; }';
      const scoped = scopeCustomCss(css);
      expect(scoped).toContain('.owc-article-root p');
      expect(scoped).toContain('.owc-article-root h1');
    });

    it('保留 @media 结构并给内部选择器加前缀', () => {
      const css = '@media (min-width: 600px) { p { color: red; } }';
      const scoped = scopeCustomCss(css);
      expect(scoped).toContain('@media (min-width: 600px)');
      expect(scoped).toContain('.owc-article-root p');
    });

    it('移除 @font-face，避免字体资源请求', () => {
      const css = '@font-face { font-family: "X"; src: url("x.woff2"); }';
      const scoped = scopeCustomCss(css);
      expect(scoped).not.toContain('@font-face');
    });
  });

  describe('inlineCustomCss', () => {
    it('空 CSS 直接返回原 HTML', () => {
      const html = '<p>hello</p>';
      expect(inlineCustomCss(html, '')).toBe(html);
      expect(inlineCustomCss(html, '   ')).toBe(html);
    });

    it('把用户 CSS 内联到匹配元素', () => {
      const html = '<section class="owc-article-root"><p class="intro">hello</p></section>';
      const css = 'p.intro { color: red; }';
      const result = inlineCustomCss(html, css);
      expect(result).toContain('style="color: red;"');
    });

    it('用户值覆盖主题默认值（需使用 !important）', () => {
      const html = '<section class="owc-article-root"><p style="color: blue;">hello</p></section>';
      const css = 'p { color: red !important; }';
      const result = inlineCustomCss(html, css);
      // 主题已内联为 inline style，优先级高于外部 CSS；
      // 用户要覆盖必须使用 !important，这也是 UI 警告要提示的内容。
      expect(result).toContain('color: red !important');
    });

    it('保留 !important', () => {
      const html = '<section class="owc-article-root"><p>hello</p></section>';
      const css = 'p { color: red !important; }';
      const result = inlineCustomCss(html, css);
      expect(result).toContain('color: red !important');
    });

    it('外层 wrapper 被去掉', () => {
      const html = '<p>hello</p>';
      const css = 'p { color: red; }';
      const result = inlineCustomCss(html, css);
      expect(result).not.toContain('<div class="owc-article-root"');
      expect(result).toContain('<p style="color: red;">hello</p>');
    });

    it('危险声明 fail-open，不中断文章输出', () => {
      const html = '<p>hello</p>';
      expect(inlineCustomCss(html, 'p { width: expression(1); }')).toBe(html);
    });

    it('不会把自定义 CSS 内联进 CHTML 公式子树', () => {
      const html = [
        '<p>text ',
        '<mjx-container class="MathJax" jax="CHTML">',
        '<mjx-math class="MJX-TEX"><mjx-mi class="mjx-i"><mjx-c class="mjx-c1D465"></mjx-c></mjx-mi></mjx-math>',
        '</mjx-container>',
        '</p>',
      ].join('');
      const result = inlineCustomCss(html, [
        'p { font-family: "Comic Sans"; }',
        'mjx-c { color: red; }',
      ].join('\n'));
      const container = document.createElement('div');
      container.innerHTML = result;
      const paragraph = container.querySelector('p');
      const mathContainer = container.querySelector('mjx-container');
      const glyph = container.querySelector('mjx-c');

      expect(paragraph.getAttribute('style')).toContain('font-family');
      expect(mathContainer.getAttribute('style')).toBeNull();
      expect(mathContainer.getAttribute('jax')).toBe('CHTML');
      expect(glyph.getAttribute('style')).toBeNull();
      expect(glyph.getAttribute('class')).toBe('mjx-c1D465');
    });

    it('按选择器特异性与源码顺序决定级联', () => {
      const higherSpecificity = inlineCustomCss(
        '<div class="lead"><p>hello</p></div>',
        '.lead p { color: red; } p { color: blue; }'
      );
      expect(higherSpecificity).toContain('<p style="color: red;">hello</p>');

      const laterSource = inlineCustomCss('<p>hello</p>', 'p { color: blue; } p { color: red; }');
      expect(laterSource).toContain('<p style="color: red;">hello</p>');
    });

    it('inline !important 优先于样式表 !important', () => {
      const result = inlineCustomCss(
        '<p style="color: blue !important;">hello</p>',
        'p { color: red !important; }'
      );
      expect(result).toContain('style="color: blue !important;"');
    });

    it('同一规则内的重复属性按源码顺序保留，兼容 fallback 写法', () => {
      const result = inlineCustomCss('<p>hello</p>', 'p { display: -webkit-box; display: flex; }');
      expect(result).toContain('style="display: -webkit-box; display: flex;"');
    });

    it('shorthand 与 longhand 按优先级排序，保持覆盖结果', () => {
      const inlineWins = inlineCustomCss(
        '<p style="margin-top: 1px;">hello</p>',
        'p { margin: 0; }'
      );
      expect(inlineWins).toContain('style="margin: 0; margin-top: 1px;"');

      const ruleWins = inlineCustomCss(
        '<p class="lead">hello</p>',
        'p { margin-top: 1px; } .lead { margin: 0; }'
      );
      expect(ruleWins).toContain('style="margin-top: 1px; margin: 0;"');
    });

    it('preserveImportant=false 时移除输出中的 !important', () => {
      const result = inlineCustomCss(
        '<p>hello</p>',
        'p { color: red !important; }',
        { preserveImportant: false }
      );
      expect(result).toContain('style="color: red;"');
    });

    it('@media 不内联到元素，与既有行为一致', () => {
      const html = '<p>hello</p>';
      const css = '@media (min-width: 600px) { p { color: red; } }';
      expect(inlineCustomCss(html, css)).toBe(html);
    });
  });

  describe('resolveCustomCssFromSettings', () => {
    it('未启用时返回空字符串', async () => {
      const plugin = { settings: { enableCustomCss: false, customCss: 'p { color: red; }' } };
      expect(await resolveCustomCssFromSettings(plugin)).toBe('');
    });

    it('优先返回 customCssNote 对应的笔记内容', async () => {
      const plugin = {
        settings: { enableCustomCss: true, customCss: 'textarea', customCssNote: 'Meta/custom.css' },
        app: {
          vault: {
            getAbstractFileByPath: (path) => (path === 'Meta/custom.css' ? { extension: 'md' } : null),
            read: async () => 'from-note',
          },
        },
      };
      expect(await resolveCustomCssFromSettings(plugin)).toBe('from-note');
    });

    it('笔记读取失败时回退到 textarea', async () => {
      const plugin = {
        settings: { enableCustomCss: true, customCss: 'textarea', customCssNote: 'Missing.md' },
        app: {
          vault: {
            getAbstractFileByPath: () => null,
            read: async () => { throw new Error('not found'); },
          },
        },
      };
      expect(await resolveCustomCssFromSettings(plugin)).toBe('textarea');
    });
  });
});
