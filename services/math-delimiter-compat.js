/*
## 核心功能

把 AI 生成笔记中常见的 `\(...\)` / `\[...\]` 自动归一化为 Obsidian 主语法
`$...$` / `$$...$$`。

## 输入

接收 Markdown 源文本；不读取文件、不修改源笔记。

## 输出

输出 `{ markdown, converted }`，其中 `converted` 是成功转换的 bracket 对数量；
同时导出 `hasPairedDollarMath()` 供宿主 MathJax 预加载启发式使用。

## 定位

位于 services/，是渲染前的纯文本兼容层；只处理定界符，不解析 TeX、不调用 MathJax。

## 依赖

无外部依赖。

## 维护规则

- 不做宽松全局正则替换；必须跳过 frontmatter、代码区、已有 dollar 公式和转义边界。
- 行内 `\(...\)` 必须同行闭合；块级 `\[...\]` 必须独立成行（允许缩进和引用前缀）。
- 未闭合、空内容或结构不明确时保持原文，宁可漏转也不误伤。
- 重复调用必须幂等。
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
 * @returns {boolean}
 */
function isIndentedCodeLine(body) {
  return /^(?: {4}|\t)/.test(body);
}

/**
 * @param {string} body
 * @returns {boolean}
 */
function hasHtmlCodeTag(body) {
  return /<(?:pre|code)\b/i.test(body) || /<\/(?:pre|code)>/i.test(body);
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
 * @param {string} body
 * @returns {{ prefix: string, content: string, trailing: string } | null}
 */
function matchSameLineBlockBracket(body) {
  const match = /^(\s{0,3}(?:>\s?)*)\\\[([\s\S]*)$/.exec(body);
  if (!match) return null;
  const delimiterIndex = match[1].length;
  if (isEscaped(body, delimiterIndex)) return null;
  const rest = match[2];
  const withoutTrailingSpace = rest.replace(/[ \t]+$/, '');
  if (!withoutTrailingSpace.endsWith('\\]')) return null;
  const closeIndex = withoutTrailingSpace.length - 2;
  if (closeIndex < 0 || isEscaped(withoutTrailingSpace, closeIndex)) return null;
  const content = withoutTrailingSpace.slice(0, closeIndex);
  if (!content.trim()) return null;
  return {
    prefix: match[1],
    content,
    trailing: rest.slice(withoutTrailingSpace.length),
  };
}

/**
 * @param {string} body
 * @returns {{ prefix: string, firstContent: string } | null}
 */
function matchBlockBracketOpen(body) {
  const match = /^(\s{0,3}(?:>\s?)*)\\\[([\s\S]*)$/.exec(body);
  if (!match) return null;
  if (isEscaped(body, match[1].length)) return null;
  return { prefix: match[1], firstContent: match[2] };
}

/**
 * @param {string} body
 * @returns {{ prefix: string } | null}
 */
function matchBlockBracketClose(body) {
  const match = /^(\s{0,3}(?:>\s?)*)\\\]\s*$/.exec(body);
  if (!match) return null;
  if (isEscaped(body, match[1].length)) return null;
  return { prefix: match[1] };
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
 * @param {number} start
 * @returns {number}
 */
function skipDollarMath(text, start) {
  const double = text.startsWith('$$', start);
  const delimiter = double ? '$$' : '$';
  const end = findUnescaped(text, delimiter, start + delimiter.length);
  return end === -1 ? -1 : end + delimiter.length;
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

/**
 * @param {string} text
 * @param {number} start
 * @param {string} closing
 * @returns {number}
 */
function findInlineBracketClose(text, start, closing) {
  const end = findUnescaped(text, closing, start);
  return end === -1 ? -1 : end;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function hasUnescapedDollar(text) {
  let cursor = text.indexOf('$');
  while (cursor !== -1) {
    if (!isEscaped(text, cursor)) return true;
    cursor = text.indexOf('$', cursor + 1);
  }
  return false;
}

/**
 * @param {string} body
 * @returns {{ text: string, converted: number }}
 */
function normalizeInlineLine(body) {
  let output = '';
  let converted = 0;
  let cursor = 0;
  while (cursor < body.length) {
    const char = body[cursor];

    if (char === '`') {
      const end = skipInlineCodeSpan(body, cursor);
      if (end !== -1) {
        output += body.slice(cursor, end);
        cursor = end;
        continue;
      }
    }

    if (char === '<') {
      const codeEnd = skipHtmlCodeSpan(body, cursor);
      if (codeEnd !== -1) {
        output += body.slice(cursor, codeEnd);
        cursor = codeEnd;
        continue;
      }
      const tagEnd = skipHtmlTag(body, cursor);
      if (tagEnd !== -1) {
        output += body.slice(cursor, tagEnd);
        cursor = tagEnd;
        continue;
      }
    }

    if (char === '$') {
      const end = skipDollarMath(body, cursor);
      if (end !== -1) {
        output += body.slice(cursor, end);
        cursor = end;
        continue;
      }
    }

    if (char === '\\') {
      const next = body[cursor + 1];
      if (next === '(') {
        const close = findInlineBracketClose(body, cursor + 2, '\\)');
        if (close !== -1) {
          const content = body.slice(cursor + 2, close);
          if (content.trim() && !hasUnescapedDollar(content)) {
            output += `$${content}$`;
            cursor = close + 2;
            converted += 1;
            continue;
          }
        }
        output += '\\(';
        cursor += 2;
        continue;
      }
      if (next === '[') {
        output += '\\[';
        cursor += 2;
        continue;
      }
      if (next !== undefined) {
        output += body.slice(cursor, cursor + 2);
        cursor += 2;
        continue;
      }
      output += '\\';
      cursor += 1;
      continue;
    }

    output += char;
    cursor += 1;
  }
  return { text: output, converted };
}

/**
 * @param {string} markdown
 * @returns {{ markdown: string, converted: number }}
 */
export function normalizeMathDelimiters(markdown) {
  const source = String(markdown || '');
  if (!source.includes('\\(') && !source.includes('\\[')) {
    return { markdown: source, converted: 0 };
  }

  const lines = source.split('\n');
  const frontmatterEnd = findFrontmatterEnd(lines);
  const output = [];
  let fence = null;
  let htmlCodeDepth = 0;
  let dollarBlock = false;
  let converted = 0;

  let index = 0;
  while (index < lines.length) {
    const rawLine = lines[index];
    const { body, ending } = splitLineEnding(rawLine);

    if (index <= frontmatterEnd) {
      output.push(rawLine);
      index += 1;
      continue;
    }

    if (dollarBlock) {
      output.push(rawLine);
      if (hasUnescapedDoubleDollar(body)) dollarBlock = false;
      index += 1;
      continue;
    }

    if (fence) {
      output.push(rawLine);
      if (isFenceEnd(body, fence)) fence = null;
      index += 1;
      continue;
    }

    const nextFence = parseFenceStart(body);
    if (nextFence) {
      fence = nextFence;
      output.push(rawLine);
      index += 1;
      continue;
    }

    if (htmlCodeDepth > 0) {
      output.push(rawLine);
      htmlCodeDepth = Math.max(0, htmlCodeDepth + htmlCodeDelta(body));
      index += 1;
      continue;
    }

    const codeDelta = htmlCodeDelta(body);
    if (codeDelta > 0) {
      htmlCodeDepth = codeDelta;
      output.push(rawLine);
      index += 1;
      continue;
    }

    if (isIndentedCodeLine(body)) {
      output.push(rawLine);
      index += 1;
      continue;
    }

    const dollarOpen = findUnclosedDoubleDollarOpen(body);
    if (dollarOpen !== -1) {
      const normalizedPrefix = normalizeInlineLine(body.slice(0, dollarOpen));
      output.push(`${normalizedPrefix.text}${body.slice(dollarOpen)}${ending}`);
      converted += normalizedPrefix.converted;
      dollarBlock = true;
      index += 1;
      continue;
    }

    const sameLineBlock = matchSameLineBlockBracket(body);
    if (sameLineBlock && !hasHtmlCodeTag(body)) {
      output.push(`${sameLineBlock.prefix}$$${sameLineBlock.content}$$${sameLineBlock.trailing}${ending}`);
      converted += 1;
      index += 1;
      continue;
    }

    const blockOpen = matchBlockBracketOpen(body);
    if (blockOpen && !hasHtmlCodeTag(body)) {
      let closeIndex = -1;
      for (let scan = index + 1; scan < lines.length; scan += 1) {
        const scanBody = splitLineEnding(lines[scan]).body;
        if (parseFenceStart(scanBody) || hasHtmlCodeTag(scanBody)) break;
        if (findUnclosedDoubleDollarOpen(scanBody) !== -1) break;
        if (matchBlockBracketClose(scanBody)) {
          closeIndex = scan;
          break;
        }
        if (matchBlockBracketOpen(scanBody)) break;
      }
      if (closeIndex !== -1) {
        output.push(`${blockOpen.prefix}$$${blockOpen.firstContent}${ending}`);
        for (let scan = index + 1; scan < closeIndex; scan += 1) {
          output.push(lines[scan]);
        }
        const closeLine = splitLineEnding(lines[closeIndex]);
        const close = matchBlockBracketClose(closeLine.body);
        output.push(`${close?.prefix || ''}$$${closeLine.ending}`);
        converted += 1;
        index = closeIndex + 1;
        continue;
      }
    }

    const normalized = normalizeInlineLine(body);
    output.push(`${normalized.text}${ending}`);
    converted += normalized.converted;
    index += 1;
  }

  return { markdown: output.join('\n'), converted };
}
