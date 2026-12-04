/*
## 核心功能

统一 Mermaid 的源码识别、Obsidian 渲染状态判断和失败降级处理。

## 输入

接收 Markdown 源码、渲染后的 DOM、预期图表数量和日志上下文。

## 输出

输出 `countMermaidFencesInMarkdown`、`shouldObserveMermaidRenderWindow`、`hasMermaidMarker`、
`isMermaidCodeBlock`、`looksLikeMermaidSvg`、`countRenderedMermaidDiagrams`、
`countPendingMermaidHosts`、`getMermaidRenderState`、`markUnrenderedMermaidDiagrams`。

## 定位

位于 services/，是 Obsidian Mermaid 兼容边界；渲染主流程和 Mermaid 序列化逻辑共用这里的判断。

## 依赖

关键依赖：`./dom-utils.js`、`./markdown-utils.js`、`./svg-rasterizer.js`。

## 维护规则

- Obsidian 版本敏感的 Mermaid DOM 形状、等待判断和失败降级只在这里维护。
- 修改逻辑后同步更新本文件说明书，并检查 services 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import { findAllElements, getActiveDocument } from './dom-utils.js';
import { parseFencedBlockDelimiter } from './markdown-utils.js';
import { isMathJaxSvg } from './svg-rasterizer.js';

const MERMAID_FALLBACK_ATTRIBUTE = 'data-owc-mermaid-fallback';
const MERMAID_FALLBACK_MESSAGE = 'Mermaid 图表未能渲染。请检查图表语法，或升级 Obsidian 后重试。';

/**
 * @param {string} markdown
 * @returns {number}
 */
export function countMermaidFencesInMarkdown(markdown) {
  const lines = String(markdown || '').split('\n');
  let fenceState = null;
  let count = 0;

  for (const line of lines) {
    const delimiter = parseFencedBlockDelimiter(line);
    if (!delimiter) continue;

    if (!fenceState) {
      const infoString = String(line || '').replace(/^\s{0,3}(?:`{3,}|~{3,})/, '').trim().toLowerCase();
      if (infoString === 'mermaid' || infoString.startsWith('mermaid ')) {
        count += 1;
      }
      fenceState = delimiter;
      continue;
    }

    if (delimiter.marker === fenceState.marker && delimiter.length >= fenceState.length) {
      fenceState = null;
    }
  }

  return count;
}

/** @param {string} markdown */
export function shouldObserveMermaidRenderWindow(markdown) {
  return countMermaidFencesInMarkdown(markdown) > 0;
}

/**
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */
export function hasMermaidMarker(el) {
  if (!el || el.nodeType !== 1) return false;
  const values = [
    el.getAttribute('class'),
    el.getAttribute('id'),
    el.getAttribute('data-type'),
    el.getAttribute('aria-label'),
    el.getAttribute('aria-roledescription'),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return values.includes('mermaid');
}

/**
 * @param {SVGElement | null | undefined} svg
 * @returns {svg is SVGElement}
 */
export function looksLikeMermaidSvg(svg) {
  if (!svg || svg.tagName?.toLowerCase?.() !== 'svg') return false;
  if (isMathJaxSvg(svg)) return false;
  if (svg.closest('.callout-icon')) return false;
  if (hasMermaidMarker(svg)) return true;

  let cursor = svg.parentElement;
  let depth = 0;
  while (cursor && depth < 5) {
    if (hasMermaidMarker(cursor)) return true;
    cursor = cursor.parentElement;
    depth += 1;
  }

  return !!svg.querySelector(
    'g.node,g.edgePath,g.cluster,g.edgeLabel,g.messageText,g.actor,.node,.edgePath,.cluster,.edgeLabel'
  );
}

/** @param {Element | null | undefined} codeEl */
export function isMermaidCodeBlock(codeEl) {
  if (!codeEl || codeEl.tagName?.toLowerCase?.() !== 'code') return false;
  const className = String(codeEl.getAttribute('class') || '').toLowerCase();
  if (className.split(/\s+/).includes('language-mermaid')) return true;
  if (className.includes('language-mermaid')) return true;
  return !!codeEl.closest('.block-language-mermaid');
}

/**
 * @param {Element | null | undefined} root
 * @returns {Element[]}
 */
function collectMermaidHostElements(root) {
  if (!root) return [];
  return findAllElements(root, '*')
    .filter(hasMermaidMarker)
    .filter((el) => {
      if (el.closest('mjx-container')) return false;
      const tagName = el.tagName?.toLowerCase?.();
      if (tagName === 'pre' || tagName === 'code') return false;
      return true;
    });
}

/**
 * @param {Element | null | undefined} root
 * @returns {number}
 */
export function countRenderedMermaidDiagrams(root) {
  if (!root) return 0;
  const svgCount = findAllElements(root, 'svg').filter(looksLikeMermaidSvg).length;
  const imageCount = findAllElements(root, 'img.mermaid-diagram-image').length;
  return svgCount + imageCount;
}

/**
 * @param {Element | null | undefined} host
 * @returns {boolean}
 */
function isPendingMermaidHost(host) {
  if (!host) return false;
  const tagName = host.tagName?.toLowerCase?.();
  if (tagName === 'svg') return false;
  if (tagName === 'img' && host.classList.contains('mermaid-diagram-image')) return false;
  const hasRenderedSvg = findAllElements(host, 'svg').some(looksLikeMermaidSvg);
  const hasRenderedImage = !!host.querySelector('img.mermaid-diagram-image');
  return !hasRenderedSvg && !hasRenderedImage;
}

/**
 * @param {Element | null | undefined} root
 * @returns {number}
 */
export function countPendingMermaidHosts(root) {
  if (!root) return 0;
  return collectMermaidHostElements(root).filter(isPendingMermaidHost).length;
}

/**
 * @param {Element | null | undefined} root
 * @returns {Element[]}
 */
function collectUnrenderedMermaidTargets(root) {
  if (!root) return [];
  const codeTargets = findAllElements(root, 'code')
    .filter(isMermaidCodeBlock)
    .map((codeEl) => codeEl.closest('pre') || codeEl);
  const pendingHosts = collectMermaidHostElements(root).filter(isPendingMermaidHost);
  const candidates = [...new Set([...pendingHosts, ...codeTargets])];

  return candidates.filter((candidate) => {
    if (candidate.getAttribute?.(MERMAID_FALLBACK_ATTRIBUTE) === 'true') return false;
    return !candidates.some((other) => (
      other !== candidate
      && typeof other.contains === 'function'
      && other.contains(candidate)
    ));
  });
}

/**
 * @param {Element | null | undefined} root
 * @returns {{ rendered: number, pending: number, unrendered: number }}
 */
export function getMermaidRenderState(root) {
  return {
    rendered: countRenderedMermaidDiagrams(root),
    pending: countPendingMermaidHosts(root),
    unrendered: collectUnrenderedMermaidTargets(root).length,
  };
}

/**
 * @param {HTMLElement} element
 * @param {Record<string, string>} styles
 */
function setFallbackStyles(element, styles) {
  if (typeof element.setCssStyles === 'function') {
    element.setCssStyles(styles);
    return;
  }
  const declarations = Object.entries(styles)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([property, value]) => `${property.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}:${value};`)
    .join('');
  if (declarations) element.setAttribute('style', declarations);
}

/** @returns {HTMLElement | null} */
function createMermaidFallbackElement() {
  const activeDocument = getActiveDocument();
  if (!activeDocument) return null;
  const fallback = activeDocument.createElement('div');
  fallback.setAttribute(MERMAID_FALLBACK_ATTRIBUTE, 'true');
  fallback.setAttribute('class', 'owc-diagram-render-fallback');
  fallback.setAttribute('role', 'note');
  fallback.textContent = MERMAID_FALLBACK_MESSAGE;
  setFallbackStyles(fallback, {
    display: 'block',
    boxSizing: 'border-box',
    width: '100%',
    margin: '16px 0',
    padding: '12px 16px',
    border: '1px solid #ff9500',
    borderRadius: '8px',
    background: '#ffffff',
    color: '#1d1d1f',
    fontSize: '14px',
    lineHeight: '1.6',
  });
  return fallback;
}

/** @param {Element | null | undefined} root */
function countFallbackElements(root) {
  if (!root) return 0;
  return findAllElements(root, 'div')
    .filter((el) => el.getAttribute(MERMAID_FALLBACK_ATTRIBUTE) === 'true')
    .length;
}

/**
 * @param {Element | null | undefined} root
 * @param {{
 *   expectedCount?: number,
 *   sourcePath?: string,
 *   warn?: (message: string, context: Record<string, unknown>) => void,
 * }} [options]
 * @returns {number}
 */
export function markUnrenderedMermaidDiagrams(root, options = {}) {
  if (!root) return 0;

  const expectedCount = Number.isFinite(options.expectedCount)
    ? Math.max(0, Math.floor(options.expectedCount))
    : 0;
  const state = getMermaidRenderState(root);
  const targets = collectUnrenderedMermaidTargets(root);
  const existingFallbacks = countFallbackElements(root);
  let marked = 0;

  for (const target of targets) {
    const fallback = createMermaidFallbackElement();
    if (!fallback) continue;
    if (target === root) {
      target.appendChild(fallback);
    } else {
      target.replaceWith(fallback);
    }
    marked += 1;
  }

  if (targets.length === 0 && existingFallbacks === 0 && expectedCount > state.rendered) {
    const fallback = createMermaidFallbackElement();
    if (fallback) {
      root.appendChild(fallback);
      marked += 1;
    }
  }

  if (marked > 0) {
    const warn = typeof options.warn === 'function' ? options.warn : console.warn;
    warn('[Mermaid] 检测到未完成渲染的图表，已替换为可见降级提示。', {
      sourcePath: String(options.sourcePath || ''),
      expectedCount,
      renderedCount: state.rendered,
      fallbackCount: marked,
    });
  }

  return marked;
}
