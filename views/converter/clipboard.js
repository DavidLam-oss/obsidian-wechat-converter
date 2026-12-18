/*
## 核心功能

实现转换器主面板的 clipboard 交互能力。

## 输入

接收 AppleStyleView 实例状态、活动笔记、渲染结果、用户点击和面板控件事件。

## 输出

输出 `clipboardMethods`，驱动预览刷新、样式选择、剪贴板或 AI layout 面板行为。

## 定位

位于 views/converter/，只处理转换器视图交互；底层转换和同步逻辑调用 services/。

## 依赖

关键依赖：`../apple-style-view-shared.js`、`../../services/svg-rasterizer.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 views/converter 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import {
  convertRenderedMermaidDiagramsToImages,
  processAllImagesService,
  processMathFormulasService,
  cleanHtmlForDraftService,
  transformVideosForClipboard,
  rasterizeSvgToPngBlob,
  mapAppUrlImagesToAssetUrls,
  createHtmlContainer,
  htmlToText,
  setElementHtml,
  Notice,
  getActiveDocumentCompat,
  createFallbackSvgElement,
  toImageElements,
  dataUrlToBlob,
  bufferFromBinary,
  inferLocalImageMimeType,
  safeDecodeUriText,
  getFileUrlLocalPath,
  isCapacitorFileResourceUrl,
  getVaultRelativePathFromLocalPath,
  resolveVaultImageFile,
  getObsidianSetIcon,
  getObsidianRequestUrl,
  pMap,
} from '../apple-style-view-shared.js';
import { stripUnresolvedVariableHighlights } from '../../services/frontmatter-interpolator.js';
import { rasterizeEmbeddedSvgImagesForWechat } from '../../services/svg-rasterizer.js';
import {
  resolveMultiPlatformExportSanitizeOptions,
  stripMultiPlatformUnsupportedElements,
} from '../../services/multi-platform-html-cleaner.js';
import { assertNoMathContainers } from '../../services/math-export.js';

/**
 * Keep syntax-highlight markup while making copied code safe to execute.
 * @param {Node | null | undefined} root
 */
function normalizeCopiedCodeSpaces(root) {
  if (!root) return;
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node) continue;
    if (node.nodeType === 3) {
      node.nodeValue = String(node.nodeValue || '').replace(/\u00a0/g, ' ');
      continue;
    }
    pending.push(...Array.from(node.childNodes || []));
  }
}

/** @param {Pick<WechatApiContract, 'uploadImage'>} api */
function mediaUploadApi(api) {
  return {
    async uploadImage(/** @type {Blob} */ blob) {
      const result = await api.uploadImage(blob);
      if (typeof result?.url !== 'string' || !result.url.trim()) throw new Error('微信图片上传未返回有效链接');
      return { url: result.url };
    },
  };
}

/** @type {import('../../services/wechat-media.js').PMapLike} */
const processBatch = async (items, mapper, concurrency) => { await pMap(items, mapper, concurrency); };

/** @type {ClipboardMethodsContract & ThisType<AppleStyleViewContract>} */
export const clipboardMethods = {
resolveLocalImageFileForUpload(src) {
  const raw = String(src || '').trim();
  if (!raw || /^(data:|https?:\/\/|app:\/\/|capacitor:\/\/)/i.test(raw)) return null;

  const activeFile = this.getPublishContextFile();
  const sourcePath = activeFile?.path || this.lastResolvedSourcePath || '';
  const decoded = safeDecodeUriText(raw);
  const fromFileUrl = /^file:\/\//i.test(decoded)
    ? getVaultRelativePathFromLocalPath(this.app, getFileUrlLocalPath(decoded))
    : '';

  if (/^file:\/\//i.test(decoded) && !fromFileUrl) {
    throw new Error('只支持读取当前 vault 内的 file:// 图片');
  }

  return /** @type {unknown} */ (resolveVaultImageFile(this.app, raw, sourcePath));
}
,

async vaultFileToBlob(file) {
  const readBinary = /** @type {((file: unknown) => Promise<unknown>) | undefined} */ (this.app?.vault?.readBinary);
  if (typeof readBinary !== 'function') {
    throw new Error('当前 Obsidian 版本不支持读取本地图片');
  }
  const binary = /** @type {unknown} */ (await readBinary.call(this.app.vault, file));
  const buffer = bufferFromBinary(binary);
  const fileName = typeof file === 'object' && file && typeof file['name'] === 'string'
    ? file['name']
    : (typeof file === 'object' && file && typeof file['path'] === 'string' ? file['path'] : 'image');
  return new Blob([buffer], { type: inferLocalImageMimeType(fileName) });
}
,

async srcToBlob(src) {
  const localFile = this.resolveLocalImageFileForUpload(src);
  if (localFile) {
    return this.vaultFileToBlob(localFile);
  }

  // Base64/data URL 图片直接本地解析，避免对 data: URL 发起 fetch。
  if (src.startsWith('data:')) {
    return dataUrlToBlob(src);
  }

  // Obsidian 移动端本地资源 (app:// / capacitor:// / Android http://localhost/_capacitor_file_) 可以直接 fetch
  if (src.startsWith('app://') || isCapacitorFileResourceUrl(src)) {
    const resp = await window.fetch(src);
    return await resp.blob();
  }

  // HTTP/HTTPS 图床链接需要使用 requestUrl 绕过 CORS
  if (src.startsWith('http')) {
    const requestUrl = getObsidianRequestUrl();
    if (typeof requestUrl !== 'function') {
      throw new Error('当前 Obsidian 版本不支持 requestUrl');
    }
    const response = /** @type {{ arrayBuffer?: ArrayBuffer, headers?: Record<string, string> }} */ (await requestUrl({ url: src }));
    // requestUrl 返回 ArrayBuffer，需要转换为 Blob
    const headers = response.headers || {};
    const contentType = headers['content-type'] || headers['Content-Type'] || 'image/jpeg';
    const buffer = response.arrayBuffer instanceof ArrayBuffer ? response.arrayBuffer : new ArrayBuffer(0);
    return new Blob([buffer], { type: contentType });
  }

  throw new Error(`不支持的图片来源或本地图片未找到：${src || '空地址'}`);
}
,

async processAllImages(html, api, progressCallback, cacheContext = {}) {
  const accountId = cacheContext?.accountId || '';
  return /** @type {Promise<string>} */ (processAllImagesService({
    html,
    api: mediaUploadApi(api),
    progressCallback,
    pMap: processBatch,
    srcToBlob: (src) => this.srcToBlob(String(src || '')),
    imageUploadCache: this.imageUploadCache,
    cacheNamespace: accountId,
    onImageFailure: cacheContext?.onImageFailure,
  }));
}
,

/**
 * @param {string} html
 * @param {Pick<WechatApiContract, 'uploadImage'>} api
 * @param {(current: number, total: number) => void} [progressCallback]
 * @param {{ cacheNamespace?: string, themeContext?: string, width?: number }} [options]
 * @returns {Promise<string>}
 */
async processMathFormulas(html, api, progressCallback, options = {}) {
  const rasterizeMathContainer = /** @type {((element: Element, captureOptions?: Record<string, unknown>) => Promise<{ blob: Blob, width: number, height: number }>) | undefined} */ (
    this.rasterizeMathContainer
  );
  const rawMathUploadCache = /** @type {unknown} */ (this.mathUploadCache);
  const mathUploadCache = rawMathUploadCache instanceof Map
    ? /** @type {Map<string, { url: string, width?: string, height?: string }>} */ (rawMathUploadCache)
    : undefined;
  return /** @type {Promise<string>} */ (processMathFormulasService({
    html,
    api: mediaUploadApi(api),
    progressCallback,
    pMap: processBatch,
    simpleHash: (value) => String(this.simpleHash(String(value || ''))),
    svgUploadCache: this.svgUploadCache,
    mathUploadCache,
    cacheNamespace: String(options.cacheNamespace || ''),
    themeContext: String(options.themeContext || this.buildMathCacheContext?.(options) || ''),
    width: Number(options.width) || 800,
    rasterizeMathContainer: typeof rasterizeMathContainer === 'function'
      ? (element, captureOptions) => rasterizeMathContainer(element, captureOptions)
      : undefined,
    svgToPngBlob: async (svgElement) => {
      const image = await this.svgToPngBlob(svgElement instanceof SVGElement ? svgElement : createFallbackSvgElement(), 3);
      return { ...image, width: String(image.width), height: String(image.height) };
    },
  }));
}
,

async svgToPngBlob(svgElement, scale = 3) {
  const image = await rasterizeSvgToPngBlob(svgElement, { scale });
  if (!image.blob) throw new Error('SVG 转 PNG 未返回图片数据');
  return { ...image, blob: image.blob };
}
,

cleanHtmlForDraft(html) {
  const cleaned = cleanHtmlForDraftService(html);
  return stripUnresolvedVariableHighlights(cleaned);
}
,

renderHTML(html) {
  if (!this.previewContainer) return;
  this.previewContainer.empty();
  setElementHtml(this.previewContainer, html);
}
,

async copyRichHTMLByClipboard(htmlContent, plainTextContent) {
  if (
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== 'function' ||
    typeof ClipboardItem === 'undefined'
  ) {
    return false;
  }

  const item = new ClipboardItem({
    'text/html': new Blob([htmlContent], { type: 'text/html' }),
    'text/plain': new Blob([plainTextContent], { type: 'text/plain' }),
  });
  await navigator.clipboard.write([item]);
  return true;
}
,

setCopyButtonIcon(icon) {
  if (!this.copyBtn) return;
  this.copyBtn.replaceChildren();
  const setIcon = getObsidianSetIcon();
  if (typeof setIcon === 'function') {
    setIcon(this.copyBtn, icon);
  }
}
,

setCopyButtonSpinner() {
  if (!this.copyBtn) return;
  this.copyBtn.replaceChildren();
  const activeDocument = getActiveDocumentCompat();
  if (!activeDocument) return;
  const spinner = activeDocument.createElement('span');
  spinner.className = 'apple-copy-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  this.copyBtn.appendChild(spinner);
}
,

async enhanceHtmlForWechatPublishing(root, _options = {}) {
  if (!root) return;
  const activeDocument = getActiveDocumentCompat();
  /** @type {HTMLElement | null} */
  let mount = null;
  try {
    if (activeDocument?.body && !root.isConnected) {
      mount = activeDocument.createElement('div');
      mount.setCssStyles({
        position: 'fixed',
        left: '-99999px',
        top: '0',
        width: '760px',
        opacity: '0',
        pointerEvents: 'none',
        overflow: 'hidden',
      });
      activeDocument.body.appendChild(mount);
      mount.appendChild(root);
    }
    await convertRenderedMermaidDiagramsToImages(root, {
      simpleHash: (value) => String(this.simpleHash(String(value || ''))),
      mermaidImageCache: this.mermaidImageCache,
    });
    await rasterizeEmbeddedSvgImagesForWechat(root);
    // 公式复制在 applyCustomCss() 之后栅格化；草稿在 processMathFormulas() 中处理。
    // 这里保留 target-aware 入口，避免后续把 copy / draft 的预处理混在一起。
    this.transformCodeBlocksForClipboard(root);
  } finally {
    if (mount) {
      mount.remove();
    }
  }
}
,

async prepareHtmlForWechatDraft(html, options = {}) {
  let processedHtml = html || '';
  const tempDiv = createHtmlContainer('div', processedHtml);
  if (!tempDiv) return '';
  await this.enhanceHtmlForWechatPublishing(tempDiv, { target: 'draft' });
  processedHtml = await this.applyCustomCss(tempDiv.innerHTML, {
    target: 'wechat-draft',
    layoutMode: options.layoutMode || (this.aiPreviewApplied ? 'ai' : 'native'),
  });
  return processedHtml;
}
,

async prepareHtmlForWechatsyncArticle(html, options = undefined) {
  const tempDiv = createHtmlContainer('div', html || '');
  if (!tempDiv) return '';
  const sanitizeOptions = options && typeof options === 'object'
    ? options
    : resolveMultiPlatformExportSanitizeOptions(this);
  stripMultiPlatformUnsupportedElements(tempDiv, sanitizeOptions);
  await this.processImagesToDataURL(tempDiv);
  await this.convertMathToDataUrls(tempDiv, { width: 760 });
  assertNoMathContainers(tempDiv.innerHTML);
  transformVideosForClipboard(tempDiv);
  this.transformCodeBlocksForWechatsync(tempDiv);
  return tempDiv.innerHTML;
}
,

async prepareHtmlForWechatsyncArticleViaBridge(html, assets = [], options = undefined) {
  const mapped = mapAppUrlImagesToAssetUrls(html || '', assets);
  const tempDiv = createHtmlContainer('div', mapped);
  if (!tempDiv) return '';
  const sanitizeOptions = options && typeof options === 'object'
    ? options
    : resolveMultiPlatformExportSanitizeOptions(this);
  stripMultiPlatformUnsupportedElements(tempDiv, sanitizeOptions);
  assertNoMathContainers(tempDiv.innerHTML);
  transformVideosForClipboard(tempDiv);
  this.transformCodeBlocksForWechatsync(tempDiv);
  return tempDiv.innerHTML;
}
,

async generateCoverThumbnailFromAsset(asset) {
  try {
    if (!asset || typeof asset !== 'object') return '';
    const base64 = typeof asset.base64 === 'string' ? asset.base64 : '';
    const mimeType = typeof asset.mimeType === 'string' ? asset.mimeType : '';
    if (!base64 || !mimeType) return '';
    // GIFs would lose animation if we re-encode to JPEG; skip and let
    // the extension fall back to its local-thumbnail path (which can
    // keep the first frame). Plugin keeps the implementation small.
    if (mimeType === 'image/gif') return '';

    const sourceDataUrl = `data:${mimeType};base64,${base64}`;
    const image = /** @type {HTMLImageElement} */ (await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image_decode_failed'));
      img.src = sourceDataUrl;
    }));

    const naturalW = image.naturalWidth || image.width || 0;
    const naturalH = image.naturalHeight || image.height || 0;
    if (!naturalW || !naturalH) return '';

    const MAX_DIM = 256;
    const scale = Math.min(1, MAX_DIM / Math.max(naturalW, naturalH));
    const targetW = Math.max(1, Math.round(naturalW * scale));
    const targetH = Math.max(1, Math.round(naturalH * scale));

    const activeDocument = getActiveDocumentCompat();
    if (!activeDocument) return '';
    const canvas = activeDocument.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(image, 0, 0, targetW, targetH);

    const MAX_BYTES = 8 * 1024;
    // The data URL prefix `data:image/jpeg;base64,` adds ~22 bytes; we
    // compare the whole string length against MAX_BYTES, accepting
    // that the prefix counts toward the budget (negligible).
    for (const quality of [0.7, 0.55, 0.4]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (typeof dataUrl === 'string' && dataUrl.length <= MAX_BYTES) {
        return dataUrl;
      }
    }
    // Even the lowest quality is too big; return empty so the
    // extension does the local fallback instead of carrying a payload
    // that bloats `chrome.storage.local`.
    return '';
  } catch (err) {
    console.warn('[Wechatsync] generateCoverThumbnailFromAsset failed', err);
    return '';
  }
}
,

extractCodeTextForWechatsync(block) {
  const codePre = block?.querySelector?.('pre');
  if (!codePre) return '';

  const sectionNodes = /** @type {HTMLElement[]} */ (Array.from(codePre.querySelectorAll('section')));
  const codeLinesNode = sectionNodes
    .filter((node) => {
      const style = (node.getAttribute('style') || '').toLowerCase();
      return style.includes('white-space:nowrap') || style.includes('white-space: nowrap');
    })
    .sort((a, b) => {
      /** @param {HTMLElement} node */
      const score = (node) => {
        const html = node.innerHTML || '';
        return (html.includes('<br') ? 10000 : 0) + (node.textContent || '').length;
      };
      return score(b) - score(a);
    })[0];

  if (codeLinesNode) {
    return (codeLinesNode.innerHTML || '')
      .split(/<br\s*\/?>/i)
      .map((lineHtml) => {
        return htmlToText(lineHtml || '').replace(/\u00a0/g, ' ');
      })
      .join('\n');
  }

  const codeEl = codePre.querySelector('code');
  return ((codeEl ? codeEl.textContent : codePre.textContent) || '').replace(/\u00a0/g, ' ');
}
,

transformCodeBlocksForWechatsync(root) {
  if (!root) return;

  const codeBlocks = /** @type {HTMLElement[]} */ (Array.from(root.querySelectorAll('.code-snippet__fix')));
  codeBlocks.forEach((block) => {
    const codeText = this.extractCodeTextForWechatsync(block);

    const activeDocument = getActiveDocumentCompat();
    if (!activeDocument) return;
    const pre = activeDocument.createElement('pre');
    pre.setAttribute('style', [
      'display:block !important',
      'width:100% !important',
      'max-width:100% !important',
      'margin:14px 0 !important',
      'padding:12px 14px !important',
      'box-sizing:border-box !important',
      'background:#f6f8fa !important',
      'border:1px solid #e5e7eb !important',
      'border-radius:8px !important',
      'overflow-x:auto !important',
      'overflow-y:hidden !important',
      '-webkit-overflow-scrolling:touch !important',
      "font-family:'SF Mono',Consolas,Monaco,monospace !important",
      'font-size:13px !important',
      'line-height:1.65 !important',
      'color:#24292f !important',
      'text-indent:0 !important',
      'white-space:pre !important',
    ].join(';'));

    const code = activeDocument.createElement('code');
    code.setAttribute('style', [
      'display:block !important',
      'margin:0 !important',
      'padding:0 !important',
      'background:transparent !important',
      'color:#24292f !important',
      'font:inherit !important',
      'line-height:inherit !important',
      'white-space:pre !important',
      'text-indent:0 !important',
    ].join(';'));
    code.textContent = codeText;
    pre.appendChild(code);
    block.replaceWith(pre);
  });
}
,

transformCodeBlocksForClipboard(root) {
  if (!root) return;

  const codeBlocks = /** @type {HTMLElement[]} */ (Array.from(root.querySelectorAll('.code-snippet__fix')));
  codeBlocks.forEach((block) => {
    const codePre = block.querySelector('pre');
    if (!codePre) return;

    const codeHtml = codePre.innerHTML || '';
    const styleText = block.getAttribute('style') || '';
    const backgroundMatch = styleText.match(/background:([^;!]+)(?:\s*!important)?/i);
    const borderMatch = styleText.match(/border:([^;!]+)(?:\s*!important)?/i);
    const radiusMatch = styleText.match(/border-radius:([^;!]+)(?:\s*!important)?/i);
    const background = backgroundMatch ? backgroundMatch[1].trim() : '#0d1117';
    const border = borderMatch ? borderMatch[1].trim() : '1px solid #30363d';
    const borderRadius = radiusMatch ? radiusMatch[1].trim() : '8px';
    const sectionNodes = /** @type {HTMLElement[]} */ (Array.from(codePre.querySelectorAll('section')));
    const lineNumberColumn = sectionNodes.find((node) => {
      const style = (node.getAttribute('style') || '').toLowerCase();
      return style.includes('border-right') && style.includes('user-select');
    });
    const codeLinesNode = sectionNodes
      .filter((node) => {
        const style = (node.getAttribute('style') || '').toLowerCase();
        return style.includes('white-space:nowrap') || style.includes('white-space: nowrap');
      })
      .sort((a, b) => {
        /** @param {HTMLElement} node */
        const score = (node) => {
          const html = node.innerHTML || '';
          return (html.includes('<br') ? 10000 : 0) + (node.textContent || '').length;
        };
        return score(b) - score(a);
      })[0];
    const codeLinesHtml = codeLinesNode ? codeLinesNode.innerHTML : codeHtml;
    const directMacHeader = Array.from(block.children).find((child) =>
      child !== codePre &&
      !child.querySelector('pre') &&
      (child.querySelector('section') || child.querySelector('span')) &&
      !(child.textContent || '').trim()
    );
    const hasMacHeader = !!directMacHeader;
    const codeLineParts = codeLinesNode
      ? codeLinesHtml.split(/<br\s*\/?>/i)
      : [codeLinesHtml];
    const lineNumberLabels = lineNumberColumn
      ? Array.from(lineNumberColumn.children).map((node) => (node.textContent || '').trim()).filter(Boolean)
      : [];
    const shouldKeepFixedLineNumbers = lineNumberLabels.length > 0 && codeLineParts.length > 0;

    const activeDocument = getActiveDocumentCompat();
    if (!activeDocument) return;
    const wrapper = activeDocument.createElement('section');
    wrapper.setAttribute('class', 'code-snippet__export');
    wrapper.setAttribute('style', `width:100% !important;max-width:100% !important;margin:12px 0 !important;background:${background} !important;border:${border} !important;border-radius:${borderRadius} !important;box-shadow:0 4px 12px rgba(0,0,0,0.3) !important;overflow:hidden !important;box-sizing:border-box !important;display:block !important;`);

    const pre = activeDocument.createElement('pre');
    pre.setAttribute('class', 'hljs code__pre');
    pre.setAttribute('style', `width:100% !important;max-width:100% !important;margin:0 !important;background:${background} !important;border:none !important;border-radius:0 !important;box-shadow:none !important;overflow-x:scroll !important;overflow-y:hidden !important;-webkit-overflow-scrolling:touch !important;scrollbar-gutter:stable !important;scrollbar-color:rgba(255,255,255,0.58) rgba(255,255,255,0.18) !important;box-sizing:border-box !important;font-family:'SF Mono',Consolas,Monaco,monospace !important;font-size:13px !important;line-height:1.75 !important;color:#f0f6fc !important;white-space:normal !important;`);

    if (hasMacHeader) {
      const toolbar = activeDocument.createElement('section');
      const toolbarStyle = 'display:block !important;background:#161b22 !important;padding:8px 12px 6px 12px !important;border:none !important;border-bottom:1px solid #30363d !important;border-radius:8px 8px 0 0 !important;line-height:1 !important;box-sizing:border-box !important;width:100% !important;font-size:0 !important;';
      toolbar.setAttribute('style', toolbarStyle);
      setElementHtml(toolbar, [
        '<section style="display:inline-block !important;width:10px !important;height:10px !important;border-radius:50% !important;background:#ff5f57 !important;margin-right:6px !important;vertical-align:middle !important;"></section>',
        '<section style="display:inline-block !important;width:10px !important;height:10px !important;border-radius:50% !important;background:#ffbd2e !important;margin-right:6px !important;vertical-align:middle !important;"></section>',
        '<section style="display:inline-block !important;width:10px !important;height:10px !important;border-radius:50% !important;background:#28c840 !important;vertical-align:middle !important;"></section>',
      ].join(''));
      wrapper.appendChild(toolbar);
    }

    const code = activeDocument.createElement('code');
    if (shouldKeepFixedLineNumbers) {
      const lineNumbersHtml = codeLineParts.map((_, index) => {
        const lineNumber = lineNumberLabels[index] || String(index + 1);
        return `<section style="display:block !important;height:1.75em !important;line-height:1.75 !important;padding:0 10px 0 0 !important;margin:0 !important;color:#95989C !important;white-space:nowrap !important;box-sizing:border-box !important;">${lineNumber}</section>`;
      }).join('');
      const codeInnerHtml = codeLineParts.map((lineHtml) => lineHtml || ' ').join('<br/>');
      const codeWithLineNumbersStyle = 'display:block !important;width:100% !important;min-width:100% !important;max-width:100% !important;padding:0 !important;box-sizing:border-box !important;background:transparent !important;color:#f0f6fc !important;font-family:inherit !important;font-size:13px !important;line-height:1.75 !important;white-space:normal !important;overflow:visible !important;text-indent:0 !important;margin:0 !important;';
      code.setAttribute('style', codeWithLineNumbersStyle);
      setElementHtml(code, `<section style="display:flex !important;align-items:flex-start !important;overflow-x:hidden !important;overflow-y:visible !important;width:100% !important;max-width:100% !important;padding:0 !important;box-sizing:border-box !important;margin:0 !important;"><section class="line-numbers" style="text-align:right !important;padding:12px 0 !important;border-right:1px solid rgba(255,255,255,0.1) !important;user-select:none !important;background:transparent !important;flex:0 0 auto !important;min-width:3.5em !important;box-sizing:border-box !important;margin:0 !important;">${lineNumbersHtml}</section><section class="code-scroll" style="flex:1 1 auto !important;overflow-x:scroll !important;overflow-y:visible !important;-webkit-overflow-scrolling:touch !important;scrollbar-gutter:stable !important;scrollbar-color:rgba(255,255,255,0.58) rgba(255,255,255,0.18) !important;padding:12px 12px 16px 16px !important;min-width:0 !important;box-sizing:border-box !important;margin:0 !important;"><section style="white-space:pre !important;min-width:max-content !important;line-height:1.75 !important;font-size:13px !important;margin:0 !important;">${codeInnerHtml}</section></section></section>`);
    } else {
      const codeScrollableStyle = 'display:block !important;width:max-content !important;min-width:100% !important;max-width:none !important;padding:12px 12px 16px 12px !important;box-sizing:border-box !important;background:transparent !important;color:#f0f6fc !important;font-family:inherit !important;font-size:13px !important;line-height:1.75 !important;white-space:pre !important;overflow:visible !important;text-indent:0 !important;margin:0 !important;';
      code.setAttribute('style', codeScrollableStyle);
      setElementHtml(code, codeLinesHtml);
    }
    normalizeCopiedCodeSpaces(code);
    pre.appendChild(code);
    wrapper.appendChild(pre);

    block.replaceWith(wrapper);
  });
}
,

async copyHTML() {
  if (this.isCopying) return;

  if (!this.currentHtml) {
    new Notice(this.getMissingRenderNotice());
    return;
  }

  this.isCopying = true;
  if (this.copyBtn) {
    this.copyBtn.classList.add('is-copying');
    this.setCopyButtonSpinner();
  }

  try {
    const exportSource = this.resolveArticleHtmlSource({ target: 'wechat-copy' });
    if (!exportSource?.html) {
      throw new Error('当前文章还没有可复制的渲染结果');
    }

    // 创建临时的 DOM 容器来解析和处理图片
    let tempDiv = createHtmlContainer('div', exportSource.html);
    if (!tempDiv) throw new Error('无法准备复制内容');

    await this.enhanceHtmlForWechatPublishing(tempDiv, { target: 'copy' });

    const exportHtml = await this.applyCustomCss(tempDiv.innerHTML, {
      target: 'wechat-copy',
      layoutMode: exportSource.layoutMode,
    });
    tempDiv = createHtmlContainer('div', exportHtml);
    if (!tempDiv) throw new Error('无法应用公众号样式');

    // 公式必须在最终 applyCustomCss() 之后栅格化，才能反映主题字号/颜色。
    await this.convertMathToDataUrls(tempDiv, { width: 760 });

    // 处理本地图片：转换为 JPEG Base64
    // 返回 true 表示有图片被处理了
    await this.processImagesToDataURL(tempDiv);

    // 剥离视频元素并替换为微信友好的占位提示卡片（微信不支持直接粘贴视频）
    const videoCount = transformVideosForClipboard(tempDiv);

    // 清理 HTML 以适配微信编辑器（处理嵌套列表等）
    const cleanedHtml = this.cleanHtmlForDraft(tempDiv.innerHTML);
    assertNoMathContainers(cleanedHtml);

    const htmlContent = cleanedHtml;
    const plainTextContent = htmlToText(cleanedHtml);
    window.__OWC_LAST_CLIPBOARD_HTML = htmlContent;
    window.__OWC_LAST_CLIPBOARD_TEXT = plainTextContent;

    let copied = false;
    try {
      copied = await this.copyRichHTMLByClipboard(htmlContent, plainTextContent);
    } catch {
      copied = false;
    }

    if (!copied) {
      throw new Error('rich copy unavailable');
    }

    // Success Feedback
    if (videoCount > 0) {
      new Notice('已复制全文。微信不支持直接粘贴视频，已自动转为占位提示卡片；请在公众号后台手动插入视频', 6000);
    } else {
      new Notice('已复制公众号格式，请直接粘贴到公众号编辑器');
    }
    if (this.copyBtn) {
       this.copyBtn.classList.remove('is-copying');
       this.setCopyButtonIcon('check'); // 变成对勾图标
       window.setTimeout(() => {
         if (this.copyBtn) {
           this.setCopyButtonIcon('copy'); // 恢复复制图标
         }
       }, 2000);
    }
    return;

  } catch (error) {
    console.error('复制失败:', error);
    const detail = error instanceof Error && error.message ? `：${error.message}` : '';
    new Notice(`复制失败${detail}，请使用「发布与分发」发送文章`);
    if (this.copyBtn) {
      this.copyBtn.classList.remove('is-copying');
      this.setCopyButtonIcon('copy');
    }
  } finally {
    this.isCopying = false;
  }
}
,

async processImagesToDataURL(container) {
  const images = toImageElements(container.querySelectorAll('img'));
  const localImages = images.filter(img => img.src.startsWith('app://') || isCapacitorFileResourceUrl(img.src));

  if (localImages.length === 0) return false;

  // Start time for minimum duration check (prevents UX flicker)
  const startTime = Date.now();

  // 并发控制：3个一组
  const concurrency = 3;
  for (let i = 0; i < localImages.length; i += concurrency) {
    const chunk = localImages.slice(i, i + concurrency);
    await Promise.all(chunk.map(img => this.convertImageToLocally(img)));
  }

  // Calculate elapsed time and wait if needed
  const elapsed = Date.now() - startTime;
  const minDuration = 800; // 800ms minimum duration
  if (elapsed < minDuration) {
    await new Promise(resolve => window.setTimeout(resolve, minDuration - elapsed));
  }

  return true;
}
,

async convertImageToLocally(img) {
  try {
    // CRITICAL FIX: app:// 资源在 Electron 中可以直接 fetch！
    // 我们不需要反向查找 TFile，直接 fetch(img.src) 拿 blob 即可！
    const response = await window.fetch(img.src);
    const blob = await response.blob();

    // 检查大小警告
    if (blob.size > 10 * 1024 * 1024) {
      new Notice(`发现大图 (${(blob.size / 1024 / 1024).toFixed(1)}MB)，处理可能较慢`, 5000);
    }

    /** @type {string} */
    let dataUrl;
    // GIF Protection: Bypass compression for GIFs to preserve animation
    if (blob.type === 'image/gif') {
      // Direct read for GIF
      dataUrl = await this.blobToDataUrl(blob);
    } else {
      // Compress others (JPG/PNG) to JPEG 80%
      dataUrl = await this.blobToJpegDataUrl(blob);
    }

    img.src = dataUrl;
    // 清除 Obsidian 特有的 dataset 属性，避免干扰
    delete img.dataset.src;
  } catch (error) {
    console.error('Image processing failed:', error);
    // 保持原样，至少不破图（虽然微信会看不到）
  }
}
,

blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
,

blobToJpegDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      const activeDocument = getActiveDocumentCompat();
      if (!activeDocument) {
        URL.revokeObjectURL(url);
        reject(new Error('Document unavailable'));
        return;
      }
      const canvas = activeDocument.createElement('canvas');
      let width = image.width;
      let height = image.height;

      // Resize slightly if too massive (e.g. > 1920)
      if (width > 1920) {
        height = Math.round(height * (1920 / width));
        width = 1920;
      }

      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, width, height);

      // Compress to JPEG 80%
      const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
      URL.revokeObjectURL(url);
      resolve(dataUrl);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image load failed'));
    };
    image.src = url;
  });
}
,
};
