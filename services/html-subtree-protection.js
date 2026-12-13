/*
## 核心功能

在 HTML 后处理前后保护指定 DOM 子树，避免第三方 CSS 内联进入受保护节点。

## 输入

接收 HTML、CSS 选择器、占位符前缀和 marker 属性名。

## 输出

输出 `{ html, restore(targetHtml) }`；没有 DOM 或不匹配节点时原样返回。

## 定位

位于 services/，是自定义主题与自定义 CSS 共用的纯 HTML 保护 helper。

## 维护规则

- 不反向依赖 custom-theme-adapter 或 custom-css-inliner，避免循环依赖。
- 没有 DOMParser 时 fail-open。
- restore 之后不得残留占位 marker。
*/

/**
 * @typedef {{
 *   selector?: string,
 *   tokenPrefix?: string,
 *   markerAttribute?: string,
 * }} HtmlSubtreeProtectionOptions
 */

/**
 * @param {string} html
 * @param {HtmlSubtreeProtectionOptions} [options={}]
 * @returns {{ html: string, restore: (targetHtml: string) => string }}
 */
export function protectHtmlSubtrees(html, options = {}) {
  const source = String(html || '');
  const selector = String(options.selector || '').trim();
  const tokenPrefix = String(options.tokenPrefix || 'owc-protected');
  const markerAttribute = String(options.markerAttribute || 'data-owc-protected-block');
  if (!source || !selector || typeof DOMParser === 'undefined') {
    return { html: source, restore: (targetHtml) => targetHtml };
  }

  // 单标签选择器可先用字符串探测跳过 DOM 解析；无命中时结果必然为空。
  if (/^[A-Za-z][A-Za-z0-9-]*$/.test(selector)
    && !source.toLowerCase().includes(`<${selector.toLowerCase()}`)) {
    return { html: source, restore: (targetHtml) => targetHtml };
  }

  const doc = new DOMParser().parseFromString(
    `<div id="owc-subtree-protection-root">${source}</div>`,
    'text/html'
  );
  const root = doc.getElementById('owc-subtree-protection-root');
  if (!root) return { html: source, restore: (targetHtml) => targetHtml };

  /** @type {Array<{ token: string, markup: string }>} */
  const placeholders = [];
  const nodes = Array.from(root.querySelectorAll(selector));
  nodes.forEach((node, index) => {
    if (node.parentElement?.closest(selector)) return;
    const token = `${tokenPrefix}-${index}`;
    placeholders.push({ token, markup: node.outerHTML });
    const marker = doc.createElement('span');
    marker.setAttribute(markerAttribute, token);
    node.replaceWith(marker);
  });

  if (placeholders.length === 0) {
    return { html: source, restore: (targetHtml) => targetHtml };
  }

  const protectedHtml = Array.from(root.childNodes)
    .map((child) => (child.nodeType === 1 ? /** @type {Element} */ (child).outerHTML : (child.textContent || '')))
    .join('');

  return {
    html: protectedHtml,
    restore: (targetHtml) => {
      const output = String(targetHtml || '');
      const outDoc = new DOMParser().parseFromString(
        `<div id="owc-subtree-restore-root">${output}</div>`,
        'text/html'
      );
      const outRoot = outDoc.getElementById('owc-subtree-restore-root');
      if (!outRoot) return output;

      placeholders.forEach(({ token, markup }) => {
        const marker = outRoot.querySelector(`[${markerAttribute}="${token}"]`);
        if (!marker) return;
        const fragmentDoc = new DOMParser().parseFromString(markup, 'text/html');
        const restoredElement = fragmentDoc.body.firstElementChild;
        if (restoredElement) {
          marker.replaceWith(outDoc.importNode(restoredElement, true));
        }
      });

      return Array.from(outRoot.childNodes)
        .map((child) => (child.nodeType === 1 ? /** @type {Element} */ (child).outerHTML : (child.textContent || '')))
        .join('');
    },
  };
}
