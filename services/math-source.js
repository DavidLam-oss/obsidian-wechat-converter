/*
## 核心功能

检测 Markdown 源是否包含 Obsidian 原生 dollar 数学公式，为宿主 MathJax
预加载提供保守判定。

## 输入

接收 Markdown 文本。

## 输出

输出 `hasPairedDollarMath()`，表示 frontmatter 与代码区之外是否存在成对的
`$...$` 或 `$$...$$`。

## 定位

位于 services/，只做公式存在性检测；不转换定界符、不渲染公式、不修改源文本。

## 依赖

无外部依赖。

## 维护规则

- 只识别 Obsidian 原生 `$...$` / `$$...$$`；`\(...\)` / `\[...\]` 不作为公式语法。
- 必须跳过 frontmatter、围栏代码、行内代码和 HTML `pre/code`。
- 误判为 true 只会多加载一次 MathJax；误判为 false 会丢公式，因此宁可保守命中。
- `$5` / `$10` 等价格文本和未闭合 dollar 不能触发加载。
*/

/**
 * @param {string} source
 * @param {number} index
 * @returns {number}
 */
function countPreviousBackslashes(source, index) {
  let cursor = index - 1;
  let count = 0;
  while (cursor >= 0 && source[cursor] === '\\') {
    count += 1;
    cursor -= 1;
  }
  return count;
}

/**
 * @param {string} source
 * @param {number} index
 * @returns {boolean}
 */
function isEscaped(source, index) {
  return countPreviousBackslashes(source, index) % 2 === 1;
}

/**
 * @param {string} source
 * @param {string} needle
 * @param {number} start
 * @returns {number}
 */
function findUnescaped(source, needle, start) {
  let cursor = source.indexOf(needle, start);
  while (cursor !== -1) {
    if (!isEscaped(source, cursor)) return cursor;
    cursor = source.indexOf(needle, cursor + 1);
  }
  return -1;
}

/**
 * @param {string} line
 * @returns {{ body: string, ending: string }}
 */
function splitLineEnding(line) {
  if (line.endsWith('\r')) return { body: line.slice(0, -1), ending: '\r' };
  return { body: line, ending: '' };
}

/**
 * @param {string[]} lines
 * @returns {number}
 */
function findFrontmatterEnd(lines) {
  if (!lines.length) return -1;
  const first = splitLineEnding(lines[0]).body.trim();
  if (first !== '---') return -1;
  for (let index = 1; index < lines.length; index += 1) {
    const body = splitLineEnding(lines[index]).body.trim();
    if (body === '---' || body === '...') return index;
  }
  return -1;
}

/**
 * @param {string} body
 * @returns {{ marker: string, length: number } | null}
 */
function parseFenceStart(body) {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(body);
  if (!match) return null;
  return { marker: match[1][0], length: match[1].length };
}

/**
 * @param {string} body
 * @param {{ marker: string, length: number }} fence
 * @returns {boolean}
 */
function isFenceEnd(body, fence) {
  const marker = fence.marker === '`' ? '`' : '~';
  const pattern = new RegExp(`^ {0,3}${marker}{${fence.length},}\\s*$`);
  return pattern.test(body);
}

/**
 * @param {string} body
 * @returns {number}
 */
function htmlCodeDelta(body) {
  const opens = (body.match(/<(?:pre|code)\b/gi) || []).length;
  const closes = (body.match(/<\/(?:pre|code)>/gi) || []).length;
  return opens - closes;
}

/**
 * @param {string} text
 * @param {number} start
 * @returns {number}
 */
function skipInlineCodeSpan(text, start) {
  let length = 0;
  while (text[start + length] === '`') length += 1;
  if (!length) return -1;
  let cursor = start + length;
  while (cursor < text.length) {
    if (text[cursor] !== '`') {
      cursor += 1;
      continue;
    }
    let run = 0;
    while (text[cursor + run] === '`') run += 1;
    if (run === length) return cursor + run;
    cursor += run;
  }
  return -1;
}

/**
 * @param {string} text
 * @param {number} start
 * @returns {number}
 */
function skipHtmlCodeSpan(text, start) {
  const match = /^<(pre|code)\b[^>]*>/i.exec(text.slice(start));
  if (!match) return -1;
  const tag = match[1].toLowerCase();
  const end = text.toLowerCase().indexOf(`</${tag}>`, start + match[0].length);
  return end === -1 ? text.length : end + `</${tag}>`.length;
}

/**
 * @param {string} text
 * @param {number} start
 * @returns {number}
 */
function skipHtmlTag(text, start) {
  const match = /^<\/?[A-Za-z][^>]*>/.exec(text.slice(start));
  return match ? start + match[0].length : -1;
}

/**
 * @param {string} text
 * @returns {number}
 */
function findUnclosedDoubleDollarOpen(text) {
  let cursor = 0;
  while (cursor < text.length) {
    const char = text[cursor];

    if (char === '`') {
      const end = skipInlineCodeSpan(text, cursor);
      if (end !== -1) {
        cursor = end;
        continue;
      }
    }

    if (char === '<') {
      const codeEnd = skipHtmlCodeSpan(text, cursor);
      if (codeEnd !== -1) {
        cursor = codeEnd;
        continue;
      }
      const tagEnd = skipHtmlTag(text, cursor);
      if (tagEnd !== -1) {
        cursor = tagEnd;
        continue;
      }
    }

    if (char === '\\') {
      cursor += 2;
      continue;
    }

    if (char === '$') {
      if (text[cursor + 1] === '$') {
        const close = findUnescaped(text, '$$', cursor + 2);
        if (close === -1) return cursor;
        cursor = close + 2;
        continue;
      }
      const close = findUnescaped(text, '$', cursor + 1);
      cursor = close === -1 ? cursor + 1 : close + 1;
      continue;
    }

    cursor += 1;
  }
  return -1;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function hasUnescapedDoubleDollar(text) {
  return findUnescaped(text, '$$', 0) !== -1;
}

/**
 * 判断一行内是否存在成对 dollar 公式，语义尽量贴近 markdown-it-math
 * 的定界符有效性，避免把 `$5` / `$10` 这类价格文本当成公式。
 *
 * @param {string} body
 * @returns {boolean}
 */
function hasInlineDollarPair(body) {
  let cursor = 0;
  while (cursor < body.length) {
    const char = body[cursor];

    if (char === '`') {
      const end = skipInlineCodeSpan(body, cursor);
      if (end !== -1) {
        cursor = end;
        continue;
      }
    }

    if (char === '<') {
      const codeEnd = skipHtmlCodeSpan(body, cursor);
      if (codeEnd !== -1) {
        cursor = codeEnd;
        continue;
      }
      const tagEnd = skipHtmlTag(body, cursor);
      if (tagEnd !== -1) {
        cursor = tagEnd;
        continue;
      }
    }

    if (char === '\\') {
      cursor += 2;
      continue;
    }

    if (char !== '$') {
      cursor += 1;
      continue;
    }

    if (body[cursor + 1] === '$') {
      const close = findUnescaped(body, '$$', cursor + 2);
      if (close !== -1) return true;
      cursor += 2;
      continue;
    }

    const next = body[cursor + 1];
    if (next === undefined || next === ' ' || next === '\t') {
      cursor += 1;
      continue;
    }

    let close = findUnescaped(body, '$', cursor + 1);
    while (close !== -1) {
      const before = body[close - 1];
      const after = body[close + 1];
      const validClose = before !== undefined
        && before !== ' '
        && before !== '\t'
        && !(after >= '0' && after <= '9');
      if (validClose) return true;
      close = findUnescaped(body, '$', close + 1);
    }
    cursor += 1;
  }
  return false;
}

/**
 * 检测 Markdown 是否包含成对 dollar 公式，用于决定是否预加载宿主 MathJax。
 * 只做保守判定：误判为 true 只会多加载一次 MathJax，误判未命中会丢公式，
 * 因此代码区 / frontmatter 外的合法 `$...$` 与跨行 `$$...$$` 都必须命中。
 *
 * @param {string} markdown
 * @returns {boolean}
 */
export function hasPairedDollarMath(markdown) {
  const source = String(markdown || '');
  if (!source.includes('$')) return false;

  const lines = source.split('\n');
  const frontmatterEnd = findFrontmatterEnd(lines);
  let fence = null;
  let htmlCodeDepth = 0;
  let dollarBlock = false;

  for (let index = 0; index < lines.length; index += 1) {
    const body = splitLineEnding(lines[index]).body;
    if (index <= frontmatterEnd) continue;

    if (dollarBlock) {
      if (hasUnescapedDoubleDollar(body)) return true;
      continue;
    }

    if (fence) {
      if (isFenceEnd(body, fence)) fence = null;
      continue;
    }

    const nextFence = parseFenceStart(body);
    if (nextFence) {
      fence = nextFence;
      continue;
    }

    if (htmlCodeDepth > 0) {
      htmlCodeDepth = Math.max(0, htmlCodeDepth + htmlCodeDelta(body));
      continue;
    }

    const codeDelta = htmlCodeDelta(body);
    if (codeDelta > 0) {
      htmlCodeDepth = codeDelta;
      continue;
    }

    const dollarOpen = findUnclosedDoubleDollarOpen(body);
    if (dollarOpen !== -1) {
      if (hasInlineDollarPair(body.slice(0, dollarOpen))) return true;
      dollarBlock = true;
      continue;
    }

    if (hasInlineDollarPair(body)) return true;
  }

  return false;
}
