/*
## 核心功能

卡片发布纯数据模型：标题/配文派生、Unicode 码点计数、自动省略截断、
页面选择规范化与提交前校验。

## 输入

Markdown、源路径、可选 CardDocument，以及用户在发布弹窗中编辑后的标题/配文/页选择。

## 输出

`buildCardPublishDefaults`、`validateCardPublishInput`、`normalizeSelectedPageIds`、
`buildCardPublishCoverCropList`、`buildCardPublishCoverInfo`、`countCodePoints`
等纯函数；不依赖 DOM、Obsidian 或网络。

## 定位

位于 services/，是卡片发布规则层；UI 与上传编排共用同一套限制，避免双轨。

## 依赖

`./card-document.js`（复用块级解析，避免发布模块另写 Markdown 解析）、
`./path-utils.js`、`./sticker-constants.js`。

## 维护规则

- 标题统一使用微信 newspic 的 32 字官方上限。
- 只对自动填充值做省略截断；用户手动输入交给 `validateCardPublishInput` 阻断。
- 页选择只过滤/排序，不静默截断到 20 张。
*/

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- reason: CardDocument 块与 frontmatter 以动态运行时形状读取，纯函数通过单测约束 */

import { createCardDocument } from './card-document.js';
import { normalizeVaultPath } from './path-utils.js';
import { countCodePoints } from './text-utils.js';
import {
  STICKER_MAX_CONTENT_LENGTH,
  STICKER_MAX_IMAGES,
  WECHAT_NEWSPIC_MAX_TITLE_LENGTH,
} from './sticker-constants.js';

export const CARD_PUBLISH_MAX_TITLE_LENGTH = WECHAT_NEWSPIC_MAX_TITLE_LENGTH;
export const CARD_PUBLISH_MAX_CONTENT_LENGTH = STICKER_MAX_CONTENT_LENGTH;
export const CARD_PUBLISH_MAX_IMAGES = STICKER_MAX_IMAGES;
export const CARD_PUBLISH_DEFAULT_CONTENT_LENGTH = 300;
export const CARD_PUBLISH_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const CARD_PUBLISH_DEFAULT_COVER_CROP_ANCHOR = 'center';
export const CARD_PUBLISH_DEFAULT_COVER_CROP_RATIO = '16_9';

export const CARD_PUBLISH_COVER_CROP_RATIOS = Object.freeze([
  Object.freeze({ id: '1_1', label: '1:1', width: 1, height: 1 }),
  Object.freeze({ id: '16_9', label: '16:9', width: 16, height: 9 }),
  Object.freeze({ id: '2.35_1', label: '2.35:1', width: 2.35, height: 1 }),
]);

export const CARD_PUBLISH_COVER_CROP_ANCHORS = Object.freeze(['top', 'center', 'bottom']);

const CONTENT_SENTENCE_ENDINGS = ['。', '！', '？', '!', '?', '；', ';', '\n'];

/**
 * 把裁切锚点归一成微信 cover_info 支持的三档纵向取景。
 * @param {unknown} anchor
 * @returns {'top'|'center'|'bottom'}
 */
export function normalizeCardPublishCoverCropAnchor(anchor) {
  return CARD_PUBLISH_COVER_CROP_ANCHORS.includes(String(anchor))
    ? /** @type {'top'|'center'|'bottom'} */ (String(anchor))
    : CARD_PUBLISH_DEFAULT_COVER_CROP_ANCHOR;
}

/**
 * 计算一张图片在三种公众号封面比例下的归一化裁切框。
 * 横向裁切始终居中；`top` / `center` / `bottom` 只控制纵向取景。
 * @param {{ width?: number, height?: number, anchor?: string }} [input]
 * @returns {Array<{ ratio:string, x1:string, y1:string, x2:string, y2:string }>}
 */
export function buildCardPublishCoverCropList(input = {}) {
  const sourceWidth = Number(input.width);
  const sourceHeight = Number(input.height);
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
    return [];
  }

  const anchor = normalizeCardPublishCoverCropAnchor(input.anchor);
  const sourceAspect = sourceWidth / sourceHeight;
  const fixed = (value) => {
    const clamped = Math.min(1, Math.max(0, Number(value)));
    return clamped.toFixed(6).replace(/\.?0+$/, '') || '0';
  };

  return CARD_PUBLISH_COVER_CROP_RATIOS.map((target) => {
    const targetAspect = target.width / target.height;
    let x1 = 0;
    let y1 = 0;
    let x2 = 1;
    let y2 = 1;

    if (sourceAspect > targetAspect) {
      const cropWidthRatio = targetAspect / sourceAspect;
      x1 = (1 - cropWidthRatio) / 2;
      x2 = x1 + cropWidthRatio;
    } else if (sourceAspect < targetAspect) {
      const cropHeightRatio = sourceAspect / targetAspect;
      y1 = anchor === 'top'
        ? 0
        : anchor === 'bottom'
          ? 1 - cropHeightRatio
          : (1 - cropHeightRatio) / 2;
      y2 = y1 + cropHeightRatio;
    }

    return {
      ratio: target.id,
      x1: fixed(x1),
      y1: fixed(y1),
      x2: fixed(x2),
      y2: fixed(y2),
    };
  });
}

/**
 * 生成微信 draft/add 的 `cover_info` 载荷；尺寸无效时返回 null。
 * @param {{ width?: number, height?: number, anchor?: string }} [input]
 * @returns {{ crop_percent_list: Array<{ ratio:string, x1:string, y1:string, x2:string, y2:string }> } | null}
 */
export function buildCardPublishCoverInfo(input = {}) {
  const cropList = buildCardPublishCoverCropList(input);
  return cropList.length > 0 ? { crop_percent_list: cropList } : null;
}

export { countCodePoints };

/**
 * 按码点截断并补省略号；省略号计入上限。
 * @param {string} value
 * @param {number} max
 * @returns {string}
 */
export function truncateWithEllipsis(value, max) {
  const chars = Array.from(String(value || ''));
  if (chars.length <= max) return chars.join('');
  if (max <= 0) return '';
  if (max === 1) return '…';
  return `${chars.slice(0, max - 1).join('')}…`;
}

/**
 * 自动配文按句子边界截断；找不到边界时硬截并补省略号。
 * @param {string} value
 * @param {number} [max=CARD_PUBLISH_DEFAULT_CONTENT_LENGTH]
 * @returns {{ text: string, truncated: boolean }}
 */
export function truncateAutoContent(value, max = CARD_PUBLISH_DEFAULT_CONTENT_LENGTH) {
  const chars = Array.from(String(value || ''));
  if (chars.length <= max) return { text: chars.join(''), truncated: false };
  const slice = chars.slice(0, max).join('');
  let boundary = -1;
  for (const ending of CONTENT_SENTENCE_ENDINGS) {
    boundary = Math.max(boundary, slice.lastIndexOf(ending));
  }
  if (boundary > 0) {
    return { text: slice.slice(0, boundary + 1).trim(), truncated: true };
  }
  return { text: `${chars.slice(0, Math.max(0, max - 1)).join('')}…`, truncated: true };
}

/**
 * 把常见 Markdown 行内语法还原为纯文本，供配文使用。
 * 不处理块级结构；块级过滤由 CardDocument 的 disposition 完成。
 * @param {string} value
 * @returns {string}
 */
export function markdownInlineToPlainText(value) {
  let text = String(value || '');
  text = text.replace(/%%[\s\S]*?%%/g, '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(/!\[\[[^\]]*\]\]/g, '');
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  text = text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, target, label) => String(label || target || ''));
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  text = text.replace(/`([^`]*)`/g, '$1');
  text = text.replace(/<[^>]+>/g, '');
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/__([^_]+)__/g, '$1');
  text = text.replace(/\*([^*]+)\*/g, '$1');
  text = text.replace(/_([^_]+)_/g, '$1');
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!>])/g, '$1');
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * 从 CardDocument 中取第一个可渲染 H1。
 * @param {any} cardDoc
 * @returns {string}
 */
function findFirstHeading(cardDoc) {
  const blocks = Array.isArray(cardDoc?.blocks) ? cardDoc.blocks : [];
  for (const block of blocks) {
    if (block?.type !== 'heading' || Number(block.level) !== 1) continue;
    if (block.disposition && block.disposition !== 'render') continue;
    const text = String(block.text || '').trim();
    if (text) return text;
  }
  return '';
}

/**
 * 从 CardDocument 中取第一个可渲染段落。
 * @param {any} cardDoc
 * @returns {string}
 */
function findFirstParagraph(cardDoc) {
  const blocks = Array.isArray(cardDoc?.blocks) ? cardDoc.blocks : [];
  for (const block of blocks) {
    if (block?.type !== 'paragraph') continue;
    if (block.disposition && block.disposition !== 'render') continue;
    const text = String(block.text || '').trim();
    if (text) return text;
  }
  return '';
}

/**
 * @param {string} sourcePath
 * @returns {string}
 */
function filenameWithoutExtension(sourcePath) {
  const normalized = normalizeVaultPath(sourcePath);
  const name = normalized.split('/').filter(Boolean).pop() || '';
  return name.replace(/\.[^.]+$/, '') || '';
}

/**
 * 生成自动填充的标题与配文。
 * 标题优先级：frontmatter title → 正文 H1 → 文件名 → 未命名卡片。
 * 配文优先级：description → excerpt → 正文第一段 → 空字符串。
 * @param {{ markdown?: string, sourcePath?: string, cardDoc?: any }} input
 * @returns {{
 *   title: string, content: string,
 *   titleSource: string, contentSource: string,
 *   titleTruncated: boolean, contentTruncated: boolean,
 * }}
 */
export function buildCardPublishDefaults(input = {}) {
  const markdown = String(input.markdown || '');
  const cardDoc = input.cardDoc && Array.isArray(input.cardDoc.blocks)
    ? input.cardDoc
    : createCardDocument(markdown);
  const fields = (cardDoc && cardDoc.frontmatter && cardDoc.frontmatter.fields) || {};

  const frontmatterTitle = markdownInlineToPlainText(fields.title || '');
  const heading = markdownInlineToPlainText(findFirstHeading(cardDoc));
  const filename = filenameWithoutExtension(String(input.sourcePath || ''));
  const titleSource = frontmatterTitle ? 'frontmatter' : heading ? 'h1' : filename ? 'filename' : 'fallback';
  const rawTitle = frontmatterTitle || heading || filename || '未命名卡片';
  const title = truncateWithEllipsis(rawTitle, CARD_PUBLISH_MAX_TITLE_LENGTH);

  const description = markdownInlineToPlainText(fields.description || '');
  const excerpt = markdownInlineToPlainText(fields.excerpt || '');
  const paragraph = markdownInlineToPlainText(findFirstParagraph(cardDoc));
  const contentSource = description ? 'description' : excerpt ? 'excerpt' : paragraph ? 'paragraph' : 'empty';
  const rawContent = description || excerpt || paragraph || '';
  const truncatedContent = truncateAutoContent(rawContent, CARD_PUBLISH_DEFAULT_CONTENT_LENGTH);

  return {
    title,
    content: truncatedContent.text,
    titleSource,
    contentSource,
    titleTruncated: countCodePoints(rawTitle) > CARD_PUBLISH_MAX_TITLE_LENGTH,
    contentTruncated: truncatedContent.truncated,
  };
}

/**
 * 过滤非法页 id、去重并按页全集顺序排序；不自动截断到 20 张。
 * @param {string[]} selectedPageIds
 * @param {string[]} allPageIds
 * @returns {string[]}
 */
export function normalizeSelectedPageIds(selectedPageIds, allPageIds) {
  const all = Array.isArray(allPageIds) ? allPageIds.map(String) : [];
  const allowed = new Set(all);
  const selected = new Set(
    (Array.isArray(selectedPageIds) ? selectedPageIds : [])
      .map(String)
      .filter((id) => allowed.has(id)),
  );
  return all.filter((id) => selected.has(id));
}

/**
 * 取得发布页序中的第一张；封面被选中时返回 cover，否则返回第一个正文页。
 * @param {string[]} selectedPageIds 已按页全集排序
 * @returns {string}
 */
export function getCardPublishCoverPageId(selectedPageIds) {
  const ids = Array.isArray(selectedPageIds) ? selectedPageIds : [];
  return ids.length > 0 ? String(ids[0]) : '';
}

/**
 * 页面标签（错误提示和 UI 共用）。
 * @param {string} pageId
 * @returns {string}
 */
export function getCardPublishPageLabel(pageId) {
  if (String(pageId) === 'cover') return '封面';
  const match = /^page-(\d+)$/.exec(String(pageId || ''));
  return match ? `第 ${Number(match[1])} 页` : String(pageId || '');
}

/**
 * 提交前校验。返回 errors 为空即通过；页选择只过滤/排序，不静默裁剪。
 * @param {{ title?: string, content?: string, selectedPageIds?: string[], allPageIds?: string[] }} input
 * @returns {{
 *   ok: boolean,
 *   errors: { title: string, content: string, pages: string },
 *   titleLength: number,
 *   contentLength: number,
 *   pageIds: string[],
 *   coverPageId: string,
 * }}
 */
export function validateCardPublishInput(input = {}) {
  const title = String(input.title || '').trim();
  const content = String(input.content || '').trim();
  const titleLength = countCodePoints(title);
  const contentLength = countCodePoints(content);
  const pageIds = normalizeSelectedPageIds(input.selectedPageIds, input.allPageIds);
  const errors = { title: '', content: '', pages: '' };

  if (titleLength === 0) errors.title = '标题不能为空';
  else if (titleLength > CARD_PUBLISH_MAX_TITLE_LENGTH) {
    errors.title = `标题不能超过 ${CARD_PUBLISH_MAX_TITLE_LENGTH} 字（当前 ${titleLength} 字）`;
  }

  if (contentLength === 0) errors.content = '配文不能为空';
  else if (contentLength > CARD_PUBLISH_MAX_CONTENT_LENGTH) {
    errors.content = `配文不能超过 ${CARD_PUBLISH_MAX_CONTENT_LENGTH} 字（当前 ${contentLength} 字）`;
  }

  if (pageIds.length === 0) errors.pages = '至少选择 1 张图片';
  else if (pageIds.length > CARD_PUBLISH_MAX_IMAGES) {
    errors.pages = `最多选择 ${CARD_PUBLISH_MAX_IMAGES} 张图片（当前 ${pageIds.length} 张）`;
  }

  return {
    ok: !errors.title && !errors.content && !errors.pages,
    errors,
    titleLength,
    contentLength,
    pageIds,
    coverPageId: getCardPublishCoverPageId(pageIds),
  };
}

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- reason: resume typed linting after card publish model */
