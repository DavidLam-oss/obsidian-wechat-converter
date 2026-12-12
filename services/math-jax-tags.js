/*
## 核心功能

把旧 MathJax SVG 容器转换为微信兼容结构，同时原样保留宿主 CHTML。

## 输入

接收包含或不包含 `mjx-container` 的 HTML 字符串。

## 输出

输出 `fixMathJaxTags()` 和处理结果 HTML。

## 定位

位于 services/，是 converter 与 triplet serializer 共用的公式标签兼容层。

## 依赖

关键依赖：无直接模块导入。

## 维护规则

- 只有“含 `<svg>` 且无 CHTML 标记”的旧容器才转换。
- 无 `<svg>` 的容器一律原样保留，避免未来 CHTML 形态被误拆。
- 预览阶段不得永久删除 CHTML 的 assistive MathML。
*/

/* eslint-disable @typescript-eslint/no-unsafe-argument -- reason: String.replace 回调参数在 JS 类型推断下仍为 any，调用前已统一 String() 归一化 */

/**
 * @param {string} markup
 * @returns {string}
 */
function normalizeMathPositionStyles(markup) {
  return String(markup || '').replace(
    /style="([^"]*)"/gi,
    (_match, styleText) => {
      let style = String(styleText || '');
      let topValue = null;
      style = style.replace(/(^|;)\s*top\s*:\s*([^;"]+)\s*;?/i, (_topMatch, prefix, value) => {
        topValue = String(value || '').trim();
        return String(prefix || '');
      });
      if (!topValue) return `style="${style}"`;

      if (/transform\s*:/i.test(style)) {
        style = style.replace(
          /transform\s*:\s*([^;"]+)/i,
          (_transformMatch, value) => `transform:${String(value || '').trim()} translateY(${topValue})`
        );
      } else {
        style = `${style}${style.trim().endsWith(';') || !style.trim() ? '' : ';'}transform: translateY(${topValue});`;
      }
      return `style="${style}"`;
    }
  );
}

/**
 * @param {string} markup
 * @param {string} extraStyle
 * @returns {string}
 */
function appendSvgStyle(markup, extraStyle) {
  return String(markup || '').replace(/<svg([^>]*)>/i, (_match, svgAttrs) => {
    const attrs = String(svgAttrs || '');
    if (attrs.includes('style="')) {
      return `<svg${attrs.replace('style="', `style="${extraStyle}`)}>`;
    }
    return `<svg${attrs} style="${extraStyle}">`;
  });
}

/**
 * @param {string} attrs
 * @param {string} content
 * @returns {boolean}
 */
function isChtmlContainer(attrs, content) {
  const normalizedAttrs = String(attrs || '');
  const normalizedContent = String(content || '');
  if (/\bjax\s*=\s*["']CHTML["']/i.test(normalizedAttrs)) return true;
  if (/<mjx-math\b/i.test(normalizedContent)) return true;
  return !/<svg\b/i.test(normalizedContent);
}

/**
 * @param {string} attrs
 * @returns {boolean}
 */
function isBlockContainer(attrs) {
  return /\bdisplay\s*=\s*["']?true["']?/i.test(String(attrs || ''))
    || /\bdisplay\s*:\s*true\b/i.test(String(attrs || ''));
}

/**
 * @param {string} html
 * @returns {string}
 */
export function fixMathJaxTags(html) {
  const source = String(html || '');
  if (!source.includes('mjx-container')) return source;

  return source.replace(/<mjx-container([^>]*)>(.*?)<\/mjx-container>/gis, (match, attrs, content) => {
    if (isChtmlContainer(attrs, content)) return match;

    const isBlock = isBlockContainer(attrs);
    const tag = isBlock ? 'section' : 'span';
    let mathContent = String(content || '').replace(
      /<mjx-assistive-mml[^>]*>[\s\S]*?<\/mjx-assistive-mml>/gi,
      ''
    );
    mathContent = normalizeMathPositionStyles(mathContent);

    if (isBlock) {
      mathContent = appendSvgStyle(
        mathContent,
        'display:block; margin:0 auto; max-width:100%; height:auto; '
      );
    } else {
      mathContent = mathContent.replace(/vertical-align\s*:\s*[^;"]+;?/gi, '');
      mathContent = appendSvgStyle(
        mathContent,
        'display:inline-block; max-width:300vw !important; height:auto; vertical-align:middle; '
      );
    }

    const style = isBlock
      ? 'display:block; width:100%; margin:1em auto; text-align:center; max-width:100%; overflow-x:auto; -webkit-overflow-scrolling:touch;'
      : 'display:inline-block; vertical-align:middle; transform:translateY(-0.12em); margin:0 1px; line-height:1;';
    return `<${tag} data-owc-math="${isBlock ? 'block' : 'inline'}" style="${style}">${mathContent}</${tag}>`;
  });
}

/**
 * 把标签兼容实现挂到现有函数全局上，保持 `ObsidianWechatMath` 仍是函数。
 *
 * @template {(...args: unknown[]) => unknown} T
 * @param {T} mathPlugin
 * @returns {T & { fixMathJaxTags: typeof fixMathJaxTags }}
 */
export function attachMathJaxTagBridge(mathPlugin) {
  if (typeof mathPlugin !== 'function') {
    throw new TypeError('ObsidianWechatMath must remain a function');
  }
  mathPlugin.fixMathJaxTags = fixMathJaxTags;
  return /** @type {T & { fixMathJaxTags: typeof fixMathJaxTags }} */ (mathPlugin);
}

/* eslint-enable @typescript-eslint/no-unsafe-argument -- reason: 结束正则回调参数边界豁免 */
