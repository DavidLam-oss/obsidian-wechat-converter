/*
## 核心功能

为 markdown-it 注册 `$...$` / `$$...$$` 公式规则，并把渲染交给宿主 MathJax。

## 输入

接收 markdown-it 实例、公式 token 和 TeX 源码。

## 输出

输出 `markdownItMath` 插件函数及其默认导出。

## 定位

位于 services/，只处理公式词法与渲染接线；不管理宿主加载、截图或导出。

## 依赖

关键依赖：`./math-renderer.js`。

## 维护规则

- 本轮只支持 `$...$` 与 `$$...$$`，不扩展 bracket 定界符。
- 保留 `\$` 转义、代码块和行内代码中的 `$` 不解析。
- 未闭合的 `$$` 必须回退为普通文本，不能吞掉后续段落。
- CHTML 容器必须写 `data-owc-math-tex`（截断 200 字符，供 alt / 诊断）；当公式达到上限、含换行或含 `%` 时，同时写 `data-owc-math-tex-raw` 保留完整换行源码，供多平台 Bridge `mathTex` 使用。
*/

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: markdown-it 的 StateInline/StateBlock 在 JS 类型环境中无法解析，插件规则沿用项目既有边界 */

import { renderMathHtml } from './math-renderer.js';
import { getInlineMathDelimiterState } from './math-delimiter-rules.js';

const MAX_MATH_TEX_ATTRIBUTE_LENGTH = 200;

/**
 * @param {unknown} value
 * @returns {string}
 */
function toText(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeHtmlAttribute(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * @param {string} tex
 * @returns {string}
 */
function toMathTexAttribute(tex) {
  const normalized = String(tex || '').replace(/\s+/g, ' ').trim();
  const truncated = Array.from(normalized).slice(0, MAX_MATH_TEX_ATTRIBUTE_LENGTH).join('');
  return escapeHtmlAttribute(truncated);
}

/**
 * @param {string} tex
 * @returns {string}
 */
function toRawMathTexAttribute(tex) {
  return escapeHtmlAttribute(tex).replace(/\n/g, '&#10;');
}

/**
 * @param {string} html
 * @param {string} tex
 * @param {boolean} display
 * @returns {string}
 */
function decorateMathContainer(html, tex, display) {
  const source = String(html || '');
  const raw = String(tex || '').replace(/\r\n?/g, '\n').trim();
  const normalized = raw.replace(/\s+/g, ' ').trim();
  const needsRaw = Array.from(normalized).length >= MAX_MATH_TEX_ATTRIBUTE_LENGTH
    || raw !== normalized
    || raw.includes('%');
  const rawAttr = needsRaw ? ` data-owc-math-tex-raw="${toRawMathTexAttribute(raw)}"` : '';
  const attr = ` data-owc-math-tex="${toMathTexAttribute(tex)}"${rawAttr} data-owc-math-display="${display ? 'block' : 'inline'}"`;
  if (!/<mjx-container\b/i.test(source)) return source;
  return source.replace(/<mjx-container\b/i, (match) => `${match}${attr}`);
}

/**
 * @param {import('markdown-it').StateInline} state
 * @param {boolean} silent
 * @returns {boolean}
 */
function mathInline(state, silent) {
  if (state.src[state.pos] !== '$') return false;

  const res = getInlineMathDelimiterState(state.src, state.pos, state.posMax);
  if (!res.can_open) {
    if (!silent) state.pending += '$';
    state.pos += 1;
    return true;
  }

  const start = state.pos + 1;
  let match = start;
  while ((match = state.src.indexOf('$', match)) !== -1) {
    let pos = match - 1;
    while (state.src[pos] === '\\') pos -= 1;
    if ((match - pos) % 2 === 1) break;
    match += 1;
  }

  if (match === -1) {
    if (!silent) state.pending += '$';
    state.pos = start;
    return true;
  }

  if (match - start === 0) {
    if (!silent) state.pending += '$$';
    state.pos = start + 1;
    return true;
  }

  if (!getInlineMathDelimiterState(state.src, match, state.posMax).can_close) {
    if (!silent) state.pending += '$';
    state.pos = start;
    return true;
  }

  if (!silent) {
    const token = state.push('math_inline', 'math', 0);
    token.markup = '$';
    token.content = state.src.slice(start, match);
  }
  state.pos = match + 1;
  return true;
}

/**
 * @param {import('markdown-it').StateBlock} state
 * @param {number} start
 * @param {number} end
 * @param {boolean} silent
 * @returns {boolean}
 */
function mathBlock(state, start, end, silent) {
  let next;
  let lastPos;
  let found = false;
  let pos = state.bMarks[start] + state.tShift[start];
  const max = state.eMarks[start];
  let lastLine = '';

  if (pos + 2 > max) return false;
  if (state.src.slice(pos, pos + 2) !== '$$') return false;

  pos += 2;
  let firstLine = state.src.slice(pos, max);
  if (silent) return true;
  if (firstLine.trim().slice(-2) === '$$') {
    firstLine = firstLine.trim().slice(0, -2);
    found = true;
  }

  for (next = start; !found;) {
    next += 1;
    if (next >= end) break;
    pos = state.bMarks[next] + state.tShift[next];
    const lineMax = state.eMarks[next];
    if (pos < lineMax && state.tShift[next] < state.blkIndent) break;
    if (state.src.slice(pos, lineMax).trim().slice(-2) === '$$') {
      lastPos = state.src.slice(0, lineMax).lastIndexOf('$$');
      lastLine = state.src.slice(pos, lastPos);
      found = true;
    }
  }

  if (!found) return false;

  state.line = next + 1;
  const token = state.push('math_block', 'math', 0);
  token.block = true;
  token.content = (firstLine && firstLine.trim() ? `${firstLine}\n` : '')
    + state.getLines(start + 1, next, state.tShift[start], true)
    + (lastLine && lastLine.trim() ? lastLine : '');
  token.map = [start, state.line];
  token.markup = '$$';
  return true;
}

/**
 * @param {import('markdown-it')} md
 */
export function markdownItMath(md) {
  if (!md || typeof md.inline?.ruler?.after !== 'function' || typeof md.block?.ruler?.after !== 'function') {
    throw new Error('markdown-it instance is required for math rendering');
  }

  md.inline.ruler.after('escape', 'math_inline', mathInline);
  md.block.ruler.after('blockquote', 'math_block', mathBlock, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });

  md.renderer.rules.math_inline = (tokens, idx) => {
    const tex = toText(tokens[idx]?.content);
    return decorateMathContainer(renderMathHtml(tex, false), tex, false);
  };
  md.renderer.rules.math_block = (tokens, idx) => {
    const tex = toText(tokens[idx]?.content);
    return `${decorateMathContainer(renderMathHtml(tex, true), tex, true)}\n`;
  };
}

export default markdownItMath;

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: 结束 markdown-it 状态对象边界豁免 */
