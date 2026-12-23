/*
## 核心功能

把已编译的微信公众号自定义 CSS 安全地应用到文章 HTML，并提供兼容的 raw CSS
入口。生产路径由 source → compiler → inliner 三层组成。

## 输入

- 干净文章 HTML。
- compiler 生成的 scopedCss、pseudoRules、counterConfig 与 matchSelectors。

## 输出

- `{ html, applied, diagnostics, sourceHash, matchedRuleCount, matchedElementCount }`。
- raw CSS 兼容入口 `inlineCustomCss(html, cssText)`。

## 定位

位于 services/，属于渲染后处理服务；不读取 Vault，不判断 AI 或目标平台。

## 依赖

关键依赖：`postcss`、`postcss-selector-parser`、`./custom-css-compiler.js`、`./pseudo-element-renderer.js`。

## 维护规则

- inliner 必须 fail-open：CSS 失败时返回输入 HTML，不得中断预览、复制或同步。
- 调用方必须传入干净 HTML；伪元素转换不承诺幂等。
- 修改后同步更新 custom CSS 单元与端到端测试。
*/

import postcss from 'postcss';
import selectorParser from 'postcss-selector-parser';
import { compileCustomCss } from './custom-css-compiler.js';
import {
  prerenderCompiledPseudoElementsIntoHtml,
} from './pseudo-element-renderer.js';
import { protectHtmlSubtrees } from './html-subtree-protection.js';
export {
  extractCustomCssFromMarkdown,
  normalizeCustomCssNotePath,
  resolveCustomCssFromSettings,
  resolveCustomCssSource,
} from './custom-css-source.js';

const ROOT_SELECTOR = '.owc-article-root';
const IGNORED_PSEUDO_CLASSES = new Set(['hover', 'active', 'focus', 'visited', 'link']);
const LEGACY_PSEUDO_ELEMENTS = new Set([':before', ':after', ':first-line', ':first-letter']);

/**
 * @typedef {{ severity: 'fatal'|'blocked'|'warning'|'info', code: string, message: string, line?: number, column?: number }} CustomCssDiagnostic
 * @typedef {[number, number, number]} SpecificityTuple
 * @typedef {{
 *   prop: string,
 *   key: string,
 *   value: string,
 *   important: boolean,
 *   specificity: SpecificityTuple,
 *   inline: boolean,
 *   sourceId: string,
 *   sourceOrder: number,
 *   declarationOrder: number
 * }} DeclarationCandidate
 * @typedef {{
 *   winner: DeclarationCandidate,
 *   entries: DeclarationCandidate[]
 * }} DeclarationGroup
 * @typedef {{
 *   sourceIdentity: string,
 *   sourceHash: string,
 *   scopedCss: string,
 *   pseudoRules: Array<{ baseSelector: string, pseudoType: 'before'|'after', properties: Record<string, string> }>,
 *   fallbackRules?: Array<{ selector: string, properties: Record<string, string> }>,
 *   counterConfig: {
 *     resets: Array<{selector:string,name:string,value:number}>,
 *     increments: Array<{selector:string,name:string,value:number}>
 *   },
 *   matchSelectors: string[],
 *   diagnostics: CustomCssDiagnostic[],
 *   usable: boolean
 * }} CompiledCustomCssLike
 * @typedef {Object} InlineOptions
 * @property {boolean} [preserveImportant=true]
 * @property {boolean} [removeStyleTags=true]
 * @property {string} [rootSelector='.owc-article-root']
 */

/**
 * 兼容校验入口。blocked 规则会被移除并作为 diagnostics 返回；
 * 只有 fatal 结果不可用。
 *
 * @param {string} cssText
 * @returns {{ usable: boolean, diagnostics: CustomCssDiagnostic[] }}
 */
export function sanitizeCustomCss(cssText) {
  const compiled = compileCustomCss(cssText);
  return {
    usable: compiled.usable,
    diagnostics: compiled.diagnostics,
  };
}

/**
 * 兼容作用域入口，内部已改用 AST。
 *
 * @param {string} cssText
 * @param {string} [rootSelector]
 * @returns {string}
 */
export function scopeCustomCss(cssText, rootSelector = ROOT_SELECTOR) {
  return compileCustomCss(cssText, { rootSelector }).scopedCss;
}

/**
 * @param {string} html
 * @param {string} rootClass
 * @returns {string}
 */
function unwrapRootContainer(html, rootClass) {
  const openRe = new RegExp(`^\\s*<div\\s+class=["']${rootClass}["'][^>]*>`, 'i');
  const closeRe = /<\/div>\s*$/i;
  if (!openRe.test(html) || !closeRe.test(html)) return html;
  return html.replace(openRe, '').replace(closeRe, '');
}

/**
 * @param {string} wrappedHtml
 * @param {string[]} selectors
 * @returns {{ matchedRuleCount: number, matchedElementCount: number }}
 */
function countSelectorMatches(wrappedHtml, selectors) {
  if (typeof DOMParser === 'undefined' || !Array.isArray(selectors) || selectors.length === 0) {
    return { matchedRuleCount: 0, matchedElementCount: 0 };
  }
  const doc = new DOMParser().parseFromString(wrappedHtml, 'text/html');
  const container = doc.body.firstElementChild;
  if (!container) return { matchedRuleCount: 0, matchedElementCount: 0 };

  let matchedRuleCount = 0;
  const matchedElements = new Set();
  selectors.forEach((selector) => {
    try {
      const querySelector = selector.startsWith('>') ? `:scope ${selector}` : selector;
      const elements = Array.from(container.querySelectorAll(querySelector));
      if (elements.length > 0) matchedRuleCount += 1;
      elements.forEach((element) => matchedElements.add(element));
    } catch {
      // compiler 已负责 selector 诊断；运行环境不支持时只视为未匹配。
    }
  });
  return { matchedRuleCount, matchedElementCount: matchedElements.size };
}

/**
 * compiler 会将属性字符串中含逗号的选择器标记为 DOM fallback。
 * 这里保持“普通声明不覆盖既有 inline，!important 可以覆盖”的既有优先级合同。
 *
 * @param {string} wrappedHtml
 * @param {Array<{ selector: string, properties: Record<string, string> }>} rules
 * @returns {string}
 */
function applyFallbackRules(wrappedHtml, rules) {
  if (typeof DOMParser === 'undefined' || !rules.length) return wrappedHtml;
  const doc = new DOMParser().parseFromString(wrappedHtml, 'text/html');
  const container = doc.body.firstElementChild;
  if (!container) return wrappedHtml;

  rules.forEach((rule) => {
    const elements = Array.from(container.querySelectorAll(rule.selector));
    elements.forEach((element) => {
      const htmlElement = /** @type {HTMLElement} */ (element);
      Object.entries(rule.properties).forEach(([property, rawValue]) => {
        const important = /\s*!important\s*$/i.test(rawValue);
        const value = rawValue.replace(/\s*!important\s*$/i, '').trim();
        if (htmlElement.style.getPropertyValue(property) && !important) return;
        htmlElement.style.setProperty(property, value, important ? 'important' : '');
      });
    });
  });
  return container.outerHTML;
}

/**
 * @param {SpecificityTuple} left
 * @param {SpecificityTuple} right
 * @returns {number}
 */
function compareSpecificity(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/**
 * @param {string} prop
 * @returns {string}
 */
function getPropertyKey(prop) {
  return prop.startsWith('--') ? prop : prop.toLowerCase();
}

/**
 * @param {import('postcss-selector-parser').Selector} selector
 * @returns {SpecificityTuple}
 */
function computeSpecificity(selector) {
  const specificity = [0, 0, 0];
  selector.each((node) => {
    if (node.type === 'id') {
      specificity[0] += 1;
    } else if (node.type === 'class' || node.type === 'attribute') {
      specificity[1] += 1;
    } else if (node.type === 'tag') {
      specificity[2] += 1;
    } else if (node.type === 'pseudo') {
      const pseudoValue = node.value.toLowerCase();
      if (pseudoValue === ':where') return;
      if (pseudoValue === ':is' || pseudoValue === ':not' || pseudoValue === ':has') {
        const argumentSpecificity = maxSpecificity(node.nodes || []);
        specificity[0] += argumentSpecificity[0];
        specificity[1] += argumentSpecificity[1];
        specificity[2] += argumentSpecificity[2];
        return;
      }
      if (pseudoValue.startsWith('::') || LEGACY_PSEUDO_ELEMENTS.has(pseudoValue)) {
        specificity[2] += 1;
        return;
      }
      specificity[1] += 1;
    }
  });
  return /** @type {SpecificityTuple} */ (specificity);
}

/**
 * @param {import('postcss-selector-parser').Selector[]} selectors
 * @returns {SpecificityTuple}
 */
function maxSpecificity(selectors) {
  /** @type {SpecificityTuple} */
  let best = [0, 0, 0];
  selectors.forEach((selector) => {
    const current = computeSpecificity(selector);
    if (compareSpecificity(current, best) > 0) best = current;
  });
  return best;
}

/**
 * @param {import('postcss-selector-parser').Selector} selector
 * @returns {boolean}
 */
function shouldSkipSelector(selector) {
  let skip = false;
  selector.walkPseudos((pseudo) => {
    const pseudoValue = pseudo.value.toLowerCase();
    if (pseudoValue.startsWith('::') || LEGACY_PSEUDO_ELEMENTS.has(pseudoValue)) {
      skip = true;
    }
  });
  if (skip) return true;
  selector.each((node) => {
    if (node.type !== 'pseudo') return;
    if (IGNORED_PSEUDO_CLASSES.has(node.value.toLowerCase().slice(1))) {
      skip = true;
    }
  });
  return skip;
}

/**
 * @param {DeclarationCandidate} left
 * @param {DeclarationCandidate} right
 * @returns {number}
 */
function compareCandidate(left, right) {
  const leftPriority = (left.important ? 2 : 0) + (left.inline ? 1 : 0);
  const rightPriority = (right.important ? 2 : 0) + (right.inline ? 1 : 0);
  if (leftPriority !== rightPriority) return leftPriority - rightPriority;
  const specificityDiff = compareSpecificity(left.specificity, right.specificity);
  if (specificityDiff !== 0) return specificityDiff;
  if (left.sourceOrder !== right.sourceOrder) return left.sourceOrder - right.sourceOrder;
  return left.declarationOrder - right.declarationOrder;
}

/**
 * @param {Map<string, DeclarationGroup>} groups
 * @param {DeclarationCandidate} candidate
 */
function addDeclarationCandidate(groups, candidate) {
  const existing = groups.get(candidate.key);
  if (!existing) {
    groups.set(candidate.key, { winner: candidate, entries: [candidate] });
    return;
  }
  if (existing.winner.sourceId === candidate.sourceId) {
    if (candidate.important && !existing.winner.important) {
      groups.set(candidate.key, { winner: candidate, entries: [candidate] });
      return;
    }
    if (!candidate.important && existing.winner.important) return;
    existing.entries.push(candidate);
    return;
  }
  if (compareCandidate(candidate, existing.winner) > 0) {
    groups.set(candidate.key, { winner: candidate, entries: [candidate] });
  }
}

/**
 * @param {string} cssText
 * @returns {Array<{
 *   selectorText: string,
 *   specificity: SpecificityTuple,
 *   sourceId: string,
 *   sourceOrder: number,
 *   declarations: Array<{ prop: string, key: string, value: string, important: boolean }>
 * }>}
 */
function collectInlineRuleSources(cssText) {
  const root = postcss.parse(cssText, { from: undefined });
  /** @type {Array<{
   *   selectorText: string,
   *   specificity: SpecificityTuple,
   *   sourceId: string,
   *   sourceOrder: number,
   *   declarations: Array<{ prop: string, key: string, value: string, important: boolean }>
   * }>} */
  const sources = [];
  let sourceOrder = 0;

  root.nodes.forEach((node) => {
    if (node.type !== 'rule') return;
    /** @type {Array<{ prop: string, key: string, value: string, important: boolean }>} */
    const declarations = [];
    node.nodes?.forEach((child) => {
      if (child.type !== 'decl') return;
      const prop = String(child.prop || '').trim();
      if (!prop) return;
      declarations.push({
        prop,
        key: getPropertyKey(prop),
        value: String(child.value || '').trim(),
        important: Boolean(child.important),
      });
    });
    if (declarations.length === 0) return;

    let selectorRoot;
    try {
      selectorRoot = selectorParser().astSync(node.selector);
    } catch {
      return;
    }
    selectorRoot.nodes.forEach((selectorNode) => {
      const currentOrder = sourceOrder;
      sourceOrder += 1;
      if (shouldSkipSelector(selectorNode)) return;
      sources.push({
        selectorText: selectorNode.toString(),
        specificity: computeSpecificity(selectorNode),
        sourceId: String(currentOrder),
        sourceOrder: currentOrder,
        declarations,
      });
    });
  });

  return sources;
}

/**
 * @param {Element} element
 * @returns {DeclarationCandidate[] | null}
 */
function parseInlineStyleCandidates(element) {
  const styleText = element.getAttribute('style');
  if (!styleText || !styleText.trim()) return [];
  let root;
  try {
    root = postcss.parse(`* { ${styleText} }`, { from: undefined });
  } catch {
    return null;
  }
  const rule = root.nodes.find((node) => node.type === 'rule');
  if (!rule || rule.type !== 'rule') return [];

  /** @type {DeclarationCandidate[]} */
  const candidates = [];
  let declarationOrder = 0;
  rule.nodes?.forEach((node) => {
    if (node.type !== 'decl') return;
    const prop = String(node.prop || '').trim();
    if (!prop) return;
    candidates.push({
      prop,
      key: getPropertyKey(prop),
      value: String(node.value || '').trim(),
      important: Boolean(node.important),
      specificity: [0, 0, 0],
      inline: true,
      sourceId: 'inline',
      sourceOrder: 0,
      declarationOrder,
    });
    declarationOrder += 1;
  });
  return candidates;
}

/**
 * @param {string} html
 * @param {string} cssText
 * @param {{ preserveImportant?: boolean }} [options]
 * @returns {string}
 */
function inlineScopedCss(html, cssText, options = {}) {
  if (!cssText || !cssText.trim() || typeof DOMParser === 'undefined') return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const container = doc.body.firstElementChild;
  if (!container) return html;

  const sources = collectInlineRuleSources(cssText);
  if (sources.length === 0) return html;

  /** @type {Map<Element, Map<string, DeclarationGroup>>} */
  const elementGroups = new Map();
  sources.forEach((source) => {
    let elements;
    try {
      elements = Array.from(doc.querySelectorAll(source.selectorText))
        .filter((element) => container.contains(element));
    } catch {
      return;
    }
    elements.forEach((element) => {
      let groups = elementGroups.get(element);
      if (!groups) {
        groups = new Map();
        elementGroups.set(element, groups);
      }
      source.declarations.forEach((declaration, declarationOrder) => {
        addDeclarationCandidate(groups, {
          ...declaration,
          specificity: source.specificity,
          inline: false,
          sourceId: source.sourceId,
          sourceOrder: source.sourceOrder,
          declarationOrder,
        });
      });
    });
  });

  const preserveImportant = options.preserveImportant !== false;
  elementGroups.forEach((groups, element) => {
    const inlineCandidates = parseInlineStyleCandidates(element);
    if (inlineCandidates === null) return;
    inlineCandidates.forEach((candidate) => addDeclarationCandidate(groups, candidate));

    /** @type {DeclarationCandidate[]} */
    const declarations = [];
    groups.forEach((group) => declarations.push(...group.entries));
    declarations.sort(compareCandidate);

    const serialized = declarations
      .filter((candidate) => candidate.key !== 'content')
      .map((candidate) => {
        const value = candidate.value.replace(/"/g, "'");
        const important = candidate.important && preserveImportant ? ' !important' : '';
        return `${candidate.prop}: ${value}${important};`;
      })
      .join(' ');
    if (serialized) {
      element.setAttribute('style', serialized);
    }
  });

  return container.outerHTML;
}

/**
 * @param {string} html
 * @param {CompiledCustomCssLike} compiled
 * @param {InlineOptions} [options]
 * @returns {{
 *   html: string,
 *   applied: boolean,
 *   diagnostics: CustomCssDiagnostic[],
 *   sourceHash: string,
 *   matchedRuleCount: number,
 *   matchedElementCount: number
 * }}
 */
export function applyCompiledCustomCss(html, compiled, options = {}) {
  const inputHtml = String(html || '');
  const diagnostics = Array.isArray(compiled?.diagnostics) ? [...compiled.diagnostics] : [];
  const sourceHash = String(compiled?.sourceHash || '');
  if (!inputHtml || !compiled?.usable) {
    return {
      html: inputHtml,
      applied: false,
      diagnostics,
      sourceHash,
      matchedRuleCount: 0,
      matchedElementCount: 0,
    };
  }
  if (!compiled.scopedCss && (!compiled.pseudoRules || compiled.pseudoRules.length === 0)) {
    return {
      html: inputHtml,
      applied: false,
      diagnostics,
      sourceHash,
      matchedRuleCount: 0,
      matchedElementCount: 0,
    };
  }

  const rootSelector = options.rootSelector || ROOT_SELECTOR;
  const rootClass = rootSelector.replace(/^\./, '');
  const wrappedHtml = `<div class="${rootClass}">${inputHtml}</div>`;

  try {
    const matchSummary = countSelectorMatches(wrappedHtml, compiled.matchSelectors || []);
    const fallbackHtml = applyFallbackRules(wrappedHtml, compiled.fallbackRules || []);
    const pseudoResult = prerenderCompiledPseudoElementsIntoHtml(
      fallbackHtml,
      compiled.pseudoRules || [],
      compiled.counterConfig || { resets: [], increments: [] }
    );
    const mathProtection = protectHtmlSubtrees(pseudoResult.html, {
      selector: 'mjx-container',
      tokenPrefix: 'owc-math-protected',
      markerAttribute: 'data-owc-math-protected',
    });
    const inlined = inlineScopedCss(mathProtection.html, compiled.scopedCss, {
      preserveImportant: options.preserveImportant !== false,
    });
    const restoredHtml = mathProtection.restore(inlined);
    return {
      html: unwrapRootContainer(restoredHtml, rootClass),
      applied: matchSummary.matchedRuleCount > 0 || pseudoResult.insertedCount > 0,
      diagnostics,
      sourceHash,
      matchedRuleCount: matchSummary.matchedRuleCount + (
        pseudoResult.insertedCount > 0 ? 1 : 0
      ),
      matchedElementCount: matchSummary.matchedElementCount + pseudoResult.insertedCount,
    };
  } catch (error) {
    const errorMessage = String(error || '').replace(/^Error:\s*/i, '');
    diagnostics.push({
      severity: 'fatal',
      code: 'custom-css-inline-failed',
      message: `自定义 CSS 应用失败，已继续使用基础主题：${errorMessage || '未知错误'}`,
    });
    return {
      html: inputHtml,
      applied: false,
      diagnostics,
      sourceHash,
      matchedRuleCount: 0,
      matchedElementCount: 0,
    };
  }
}

/**
 * raw CSS 兼容入口。新代码优先显式 compile 后调用 applyCompiledCustomCss。
 *
 * @param {string} html
 * @param {string} cssText
 * @param {InlineOptions} [options]
 * @returns {string}
 */
export function inlineCustomCss(html, cssText, options = {}) {
  if (!cssText || !String(cssText).trim()) return html;
  const compiled = compileCustomCss(cssText, {
    sourceIdentity: 'direct',
    rootSelector: options.rootSelector || ROOT_SELECTOR,
  });
  return applyCompiledCustomCss(html, compiled, options).html;
}
