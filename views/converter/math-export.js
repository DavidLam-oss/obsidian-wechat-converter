/*
## 核心功能

为转换器视图提供公式导出方法：复制用 data URL，多平台 Bridge 用 assets。

## 输入

接收已应用最终样式的 DOM 容器、Bridge assets 与可选捕获参数。

## 输出

输出 `convertMathToDataUrls`、`convertMathToBridgeAssets`、缓存上下文构造与
`clearMathCaches` 视图方法。

## 定位

位于 views/converter/，只做视图层接线；DOM 捕获、预算与替换规则在
`services/math-export.js`。

## 依赖

关键依赖：`../../services/math-export.js`、`../../services/math-renderer.js`、
`../apple-style-view-shared.js`。

## 维护规则

- 不在本文件复制公式规则；只传递 pMap、DOM 容器与编码函数。
- 复制路径必须使用 `blobToDataUrl`，Bridge 路径必须返回 assets。
*/

import {
  containsMathContainers,
  convertMathContainersToBridgeAssets,
  convertMathContainersToDataUrls,
  isChtmlMathContainer,
} from '../../services/math-export.js';
import { captureMathInfo } from '../../services/math-capture.js';
import { ensureMathJaxLoaded } from '../../services/math-renderer.js';
import {
  createHtmlContainer,
  pMap,
} from '../apple-style-view-shared.js';

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- reason: 视图 mixin 的 this 由 AppleStyleView 契约约束，运行期方法在独立方法模块中组装，无法由 TypeScript 推断 */

/**
 * 旧 SVG 公式不依赖宿主 MathJax；只有 CHTML 才需要先加载宿主运行时。
 *
 * @param {Element | null | undefined} root
 * @returns {boolean}
 */
function hasChtmlContainers(root) {
  return Boolean(
    root
    && typeof root.querySelectorAll === 'function'
    && Array.from(root.querySelectorAll('mjx-container')).some(isChtmlMathContainer),
  );
}

/** @type {Record<string, unknown> & ThisType<unknown>} */
export const mathExportMethods = {
  buildMathCacheContext(options = {}) {
    const settings = this.plugin?.settings || {};
    return JSON.stringify({
      theme: settings.theme || '',
      fontSize: settings.fontSize || '',
      themeColor: settings.themeColor || '',
      quoteCalloutStyleMode: settings.quoteCalloutStyleMode || '',
      macCodeBlock: settings.macCodeBlock === true,
      codeLineNumber: settings.codeLineNumber === true,
      layoutMode: options.layoutMode || (this.aiPreviewApplied ? 'ai' : 'native'),
      customCssSourceHash: this.customCssStatus?.sourceHash || '',
    });
  },

  clearMathCaches() {
    if (this.mathDataUrlCache) this.mathDataUrlCache.clear();
    if (this.mathUploadCache) this.mathUploadCache.clear();
    if (this.svgUploadCache) this.svgUploadCache.clear();
  },

  /**
   * @param {Element} element
   * @param {Record<string, unknown>} [options]
   * @returns {Promise<{ blob: Blob, width: number, height: number }>}
   */
  async rasterizeMathContainer(element, options = {}) {
    if (!element) {
      throw new Error('公式容器不存在，无法捕获');
    }
    return captureMathInfo({ element, kind: 'chtml' }, {
      pixelRatio: 3,
      timeoutMs: 15000,
      padding: 2,
      fontTimeoutMs: 2000,
      width: 800,
      ...options,
    });
  },

  /**
   * @param {Blob} blob
   * @returns {Promise<string>}
   */
  async blobToBase64(blob) {
    const dataUrl = await this.blobToDataUrl(blob);
    const comma = String(dataUrl || '').indexOf(',');
    return comma >= 0 ? String(dataUrl).slice(comma + 1) : '';
  },

  /**
   * @param {Element | null | undefined} root
   * @param {Record<string, unknown>} [options]
   * @returns {Promise<{ converted: number }>}
   */
  async convertMathToDataUrls(root, options = {}) {
    if (!root || !containsMathContainers(root)) return { converted: 0 };
    if (hasChtmlContainers(root)) await ensureMathJaxLoaded();
    const dataUrlCache = options.dataUrlCache instanceof Map
      ? options.dataUrlCache
      : this.mathDataUrlCache;
    return convertMathContainersToDataUrls(root, {
      ...options,
      dataUrlCache,
      cacheContext: options.cacheContext || this.buildMathCacheContext(options),
      pMap,
      blobToDataUrl: (blob) => this.blobToDataUrl(blob),
    });
  },

  /**
   * @param {string} html
   * @param {unknown[]} [assets]
   * @param {Record<string, unknown>} [options]
   * @returns {Promise<{ html: string, assets: unknown[], mathAssets: unknown[], converted: number }>}
   */
  async convertMathToBridgeAssets(html, assets = [], options = {}) {
    const originalHtml = String(html || '');
    const originalAssets = Array.isArray(assets) ? assets : [];
    const root = createHtmlContainer('div', originalHtml);
    if (!root || !containsMathContainers(root)) {
      return {
        html: originalHtml,
        assets: originalAssets.slice(),
        mathAssets: [],
        converted: 0,
      };
    }
    if (hasChtmlContainers(root)) await ensureMathJaxLoaded();
    const result = await convertMathContainersToBridgeAssets(root, {
      ...options,
      assets: originalAssets,
      cacheContext: options.cacheContext || this.buildMathCacheContext(options),
      pMap,
      blobToBase64: (blob) => this.blobToBase64(blob),
    });
    return {
      html: root.innerHTML,
      assets: result.assets,
      mathAssets: result.mathAssets,
      converted: result.converted,
    };
  },
};

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- reason: 结束视图 mixin this 边界豁免 */
