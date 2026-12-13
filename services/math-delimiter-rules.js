/*
## 核心功能

统一行内 dollar 公式的定界符有效性与扫描替换规则。

## 输入

接收 Markdown 文本、dollar 位置和替换回调。

## 输出

输出 `getInlineMathDelimiterState()` 与 `replaceInlineDollarMath()`。

## 定位

位于 services/，是纯公式词法模块；不处理块级公式、代码区或宿主渲染。

## 依赖

关键依赖：无直接模块导入。

## 维护规则

- 行内 `$...$` 边界必须与 markdown-it 的 mathInline 规则保持一致。
- 价格文本 `$5` / `$10`、已转义 dollar 和未闭合 dollar 必须保留为文本。
- 调用方负责先剔除围栏代码、缩进代码和行内代码，再调用替换 helper。
*/

/**
 * @param {string} source
 * @param {number} position
 * @returns {boolean}
 */
function isEscapedDollar(source, position) {
  let cursor = position - 1;
  let backslashCount = 0;
  while (cursor >= 0 && source[cursor] === '\\') {
    backslashCount += 1;
    cursor -= 1;
  }
  return backslashCount % 2 === 1;
}

/**
 * 返回单个 dollar 是否可作为行内公式的 opening / closing。
 *
 * @param {string} source
 * @param {number} position
 * @param {number=} maxPosition
 * @returns {{ can_open: boolean, can_close: boolean }}
 */
export function getInlineMathDelimiterState(source, position, maxPosition = source.length) {
  const max = Number.isInteger(maxPosition) ? maxPosition : source.length;
  let canOpen = true;
  let canClose = true;
  const prevChar = position > 0 ? source.charCodeAt(position - 1) : -1;
  const nextChar = position + 1 <= max ? source.charCodeAt(position + 1) : -1;

  if (prevChar === 0x20 || prevChar === 0x09 || (nextChar >= 0x30 && nextChar <= 0x39)) {
    canClose = false;
  }
  if (nextChar === 0x20 || nextChar === 0x09) {
    canOpen = false;
  }
  return { can_open: canOpen, can_close: canClose };
}

/**
 * 替换合法的单行内 `$...$`，保留价格、转义和未闭合 dollar。
 *
 * @param {string} source
 * @param {(formula: string, match: string) => string} replacer
 * @returns {string}
 */
export function replaceInlineDollarMath(source, replacer) {
  const text = String(source || '');
  if (typeof replacer !== 'function' || !text.includes('$')) return text;

  let output = '';
  let outputCursor = 0;
  let cursor = 0;

  while (cursor < text.length) {
    if (text[cursor] !== '$' || isEscapedDollar(text, cursor)) {
      cursor += 1;
      continue;
    }
    if (text[cursor - 1] === '$' || text[cursor + 1] === '$') {
      cursor += 1;
      continue;
    }
    if (!getInlineMathDelimiterState(text, cursor).can_open) {
      cursor += 1;
      continue;
    }

    let candidate = cursor + 1;
    let closing = -1;
    while ((candidate = text.indexOf('$', candidate)) !== -1) {
      if (!isEscapedDollar(text, candidate)
        && text[candidate - 1] !== '$'
        && text[candidate + 1] !== '$') {
        closing = candidate;
        break;
      }
      candidate += 1;
    }

    if (closing < 0 || !getInlineMathDelimiterState(text, closing).can_close) {
      cursor += 1;
      continue;
    }

    if (closing === cursor + 1) {
      cursor = closing + 1;
      continue;
    }

    const formula = text.slice(cursor + 1, closing);
    if (formula.includes('\n') || formula.includes('\r')) {
      cursor += 1;
      continue;
    }

    const match = text.slice(cursor, closing + 1);
    output += text.slice(outputCursor, cursor);
    output += replacer(formula, match);
    outputCursor = closing + 1;
    cursor = closing + 1;
  }

  return output + text.slice(outputCursor);
}
