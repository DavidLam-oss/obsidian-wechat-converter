/*
## 核心功能

封面字段模型（C01③）：从笔记 Markdown 解析 frontmatter 语义字段，派生文字封面初值，
归一化用户编辑。纯字符串/日期逻辑，无 DOM / Obsidian 依赖，node 下可独立测试。

## 输入

- `parseCardFrontmatter(markdown)`：笔记原文（可含 `---` YAML frontmatter）。
- `deriveCoverFields({ markdown, sourcePath })`：封面初值来源。
- `normalizeCoverFields(partial, base)`：用户在设置浮层的编辑输入。
- `isCoverUsable(fields)`：封面有效性（标题非空）。

## 输出

- `parseCardFrontmatter` → `Record<string, string>`（仅顶层标量键；列表/嵌套/多行块忽略）。
- `deriveCoverFields` → `{ title, author, date, excerpt }`：title 取 frontmatter `title`，
  否则用文件名（去扩展名）；author 取 `author`；excerpt 取 `description`/`excerpt`；
  **date 恒为空串**——既不读 frontmatter `date`、也不补今天，由用户在侧边栏按需手填
  （2026-10-03 David 定：日期不默认显示）。
- `normalizeCoverFields` → trim 后的四字段；**不按长度截断**（长标题/摘要不静默裁切，
  超限由渲染核验显式诊断）。
- `isCoverUsable` → title 非空即有效；全空封面按「未启用有效封面」处理。

## 定位

位于 services/，封面字段纯逻辑层；封面页装配在 card-render-assembly.js（DOM 层），
会话持有与脏标记在 card-session.js。三者边界：本模块算出「该是什么」，会话记住
「用户改成了什么」，装配层负责「画出来 + 溢出核验」。

## 依赖

无运行时依赖。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 services 的文件夹 README 是否仍准确。
- frontmatter 解析只做「够用的一期」：顶层 `key: value`，支持单双引号与行内注释；
  不实现完整 YAML（嵌套、多行、锚点一律忽略），复杂笔记回落文件名标题即可接受。
- 日期语义是硬规矩：**初值恒为空**——不读 frontmatter `date`、禁止回填当前日期伪装有效；
  只有用户在侧边栏显式填写，封面才会出现日期行。
*/

import { stripNonBodyImageRegions } from './sticker-extractor.js';

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|svg|bmp|avif)$/i;
const NON_IMAGE_EXT_REGEX = /\.(md|markdown|txt|pdf|docx?|xlsx?|pptx?|zip|rar|tar|gz|mp4|mov|avi|mp3|wav|gif)$/i;

/** 封面字段（C01③ 文字封面 + C06 AI 封面配图 + 构图微调 + 标题/摘要自由位移） */
/** @typedef {{ x: number, y: number }} CoverPercentPoint */
/** @typedef {{ title: string, author: string, date: string, excerpt: string, coverImage?: string, coverMode?: 'none' | 'adaptive' | 'mixed' | 'full-bleed', coverImageStyle?: string, coverPrompt?: string, coverImageSource?: string, coverImageScale?: number, coverImagePosition?: CoverPercentPoint, titleOffset?: CoverPercentPoint, excerptOffset?: CoverPercentPoint }} CardCoverFields */

/** 呈现版式展示标签 */
export const COVER_MODE_LABELS = /** @type {const} */ ({
  none: '纯文字排版',
  adaptive: '主题自适应版式',
  mixed: '全屏意境大图',
  'full-bleed': '纯海报整页铺满',
});

/** 全部合法封面版式枚举（含纯文字） */
export const VALID_CARD_COVER_MODES = /** @type {const} */ (['none', 'adaptive', 'mixed', 'full-bleed']);

/** 全局默认封面版式有效白名单（排除纯文字 none） */
export const VALID_DEFAULT_CARD_COVER_MODES = /** @type {const} */ (['mixed', 'full-bleed', 'adaptive']);

/** 空字段基准 */
export const EMPTY_COVER_FIELDS = /** @type {CardCoverFields} */ ({
  title: "",
  author: "",
  date: "",
  excerpt: "",
  coverImage: "",
  coverMode: "none",
  coverImageStyle: "3d-clay",
  coverPrompt: "",
  coverImageSource: "",
  coverImageScale: 1.0,
  coverImagePosition: { x: 50, y: 50 },
  titleOffset: { x: 0, y: 0 },
  excerptOffset: { x: 0, y: 0 },
});

/**
 * 从字符串首个值剥离包裹引号与行内注释。
 * @param {string} raw
 * @returns {string}
 */
function unquoteValue(raw) {
  let value = raw.trim();
  // 行内注释：仅当不在引号内时截断（简单实现：先记引号状态再处理）
  const quote = value.startsWith('"') || value.startsWith("'") ? value[0] : "";
  if (quote) {
    const end = value.indexOf(quote, 1);
    if (end > 0) return value.slice(1, end);
    return value.slice(1).trim();
  }
  const hashIndex = value.indexOf(" #");
  if (hashIndex >= 0) value = value.slice(0, hashIndex);
  return value.trim();
}

/**
 * 解析 Markdown 头部的 YAML frontmatter（仅顶层标量 `key: value`）。
 * 无 frontmatter、围栏代码块内的 `---`、或列表/嵌套值一律不进入结果。
 * @param {string} markdown
 * @returns {Record<string, string>}
 */
export function parseCardFrontmatter(markdown) {
  const text = String(markdown || "");
  if (!text.startsWith("---")) return {};
  const lines = text.split(/\r?\n/);
  // 首行必须是独立的 `---`
  if (lines[0].trim() !== "---") return {};
  /** @type {Record<string, string>} */
  const result = {};
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "---" || line.trim() === "...") break;
    const match = /^([A-Za-z0-9_\-\u4e00-\u9fff]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue; // 嵌套/列表/续行一律忽略
    const key = match[1];
    const value = unquoteValue(match[2]);
    if (!value) continue; // 空值键（`tags:` 后跟嵌套列表）不记为空标量
    if (!(key in result)) result[key] = value;
  }
  return result;
}

/**
 * 提取当前笔记中的图片引用（支持 Wikilink、Markdown 标准语法、HTML img 语法，自带代码块/注释剥离）
 * @param {string} markdown
 * @returns {Array<{ name: string, path: string, isWiki: boolean, alias?: string }>}
 */
export function extractNoteImageReferences(markdown) {
  if (!markdown || typeof markdown !== 'string') return [];
  const source = stripNonBodyImageRegions(markdown);
  const rawMatches = [];

  // 1. 匹配 Wikilink 图片 ![[name.png|...]]
  const wikiRegex = /!\[\[([^\]\n|]+)(?:\|([^\]\n]*))?\]\]/g;
  let match;
  while ((match = wikiRegex.exec(source)) !== null) {
    const fullTarget = match[1].trim();
    const cleanTarget = fullTarget.split('#')[0].trim();
    if (!cleanTarget) continue;
    if (!IMAGE_EXT_REGEX.test(cleanTarget)) continue;

    const cleanPath = cleanTarget.split(/[?#]/)[0];
    const name = cleanPath.includes('/') ? cleanPath.slice(cleanPath.lastIndexOf('/') + 1) : cleanPath;
    const alias = match[2] ? match[2].trim() : '';
    rawMatches.push({
      index: match.index,
      name,
      alias,
      path: cleanTarget,
      isWiki: true,
      dedupeKey: cleanTarget.toLowerCase(),
    });
  }

  // 2. 匹配 Markdown 格式图片 ![alt](url)
  const mdRegex = /!\[([^\]]*)\]\(([^)\n]+)\)/g;
  while ((match = mdRegex.exec(source)) !== null) {
    const rawTarget = match[2].trim();
    let urlPart = '';
    if (rawTarget.startsWith('<')) {
      const endAngle = rawTarget.indexOf('>');
      urlPart = endAngle !== -1 ? rawTarget.slice(1, endAngle).trim() : rawTarget.slice(1).trim();
    } else {
      urlPart = rawTarget.split(/\s+["'(]/)[0].trim().split(/\s+/)[0].trim();
    }
    if (!urlPart) continue;

    const cleanPath = urlPart.split(/[?#]/)[0];
    if (NON_IMAGE_EXT_REGEX.test(cleanPath)) continue;

    const rawName = match[1].trim();
    const nameClean = rawName.split('|')[0].trim();
    const fallbackName = cleanPath.includes('/') ? cleanPath.slice(cleanPath.lastIndexOf('/') + 1) : cleanPath;
    const name = nameClean || fallbackName || '图片';
    rawMatches.push({
      index: match.index,
      name,
      path: urlPart,
      isWiki: false,
      dedupeKey: urlPart.toLowerCase(),
    });
  }

  // 3. 匹配 HTML 格式图片 <img ... src="..." ...>
  const imgTagRegex = /<img\b([\s\S]*?)\/?>/gi;
  let tagMatch;
  while ((tagMatch = imgTagRegex.exec(source)) !== null) {
    const attrs = tagMatch[1];
    const srcMatch = /\bsrc\s*=\s*(?:["']([^"']+)["']|([^"'\\s>]+))/i.exec(attrs);
    if (!srcMatch) continue;
    const src = (srcMatch[1] || srcMatch[2] || '').trim();
    if (!src) continue;

    const cleanPath = src.split(/[?#]/)[0];
    if (NON_IMAGE_EXT_REGEX.test(cleanPath)) continue;

    const altMatch = /\balt\s*=\s*(?:["']([^"']*)["']|([^"'\\s>]+))/i.exec(attrs);
    const alt = (altMatch?.[1] || altMatch?.[2] || '').trim();
    const fallbackName = cleanPath.includes('/') ? cleanPath.slice(cleanPath.lastIndexOf('/') + 1) : cleanPath;
    const name = alt || fallbackName || '图片';
    rawMatches.push({
      index: tagMatch.index,
      name,
      path: src,
      isWiki: false,
      dedupeKey: src.toLowerCase(),
    });
  }

  // 4. 按文档中的自然出现顺序排序，并去重
  rawMatches.sort((a, b) => a.index - b.index);
  const results = [];
  const seen = new Set();
  for (const item of rawMatches) {
    if (!seen.has(item.dedupeKey)) {
      seen.add(item.dedupeKey);
      const resItem = { name: item.name, path: item.path, isWiki: item.isWiki };
      if (item.alias) resItem.alias = item.alias;
      results.push(resItem);
    }
  }

  return results;
}

/**
 * 启发式判断图片引用是否适合作为封面首图候选
 * 过滤小图标、Badge、赞赏码等非正文内容大图
 * @param {{ name: string, path: string, alias?: string }} imgRef
 * @returns {boolean}
 */
export function isLikelyContentImage(imgRef) {
  if (!imgRef || typeof imgRef.path !== 'string') return false;
  const p = imgRef.path.toLowerCase();
  const n = (imgRef.name || '').toLowerCase();
  const a = (imgRef.alias || '').toLowerCase();

  // 0. 过滤 GIF 动图（卡片封面不支持动图）
  if (/\.gif([?#]|$)/i.test(p) || p.endsWith('.gif')) {
    return false;
  }

  // 1. 过滤常见徽章与数据打标服务
  if (
    p.includes('shields.io') ||
    p.includes('badge.fury.io') ||
    p.includes('travis-ci') ||
    p.includes('visitor-badge') ||
    p.includes('github.com/workflows') ||
    p.includes('codecov.io') ||
    p.includes('badgen.net')
  ) {
    return false;
  }

  // 2. 强特征过滤（无论出现在路径、文件名还是别名中均严格拦截）
  const strongSignals = `${p} ${n} ${a}`;
  if (
    strongSignals.includes('qrcode') ||
    strongSignals.includes('avatar') ||
    strongSignals.includes('favicon')
  ) {
    return false;
  }

  // 3. 语义与功能词过滤（仅在文件名与别名中检查，避免目录名包含 icon/logo 误伤真实正文图）
  const semantic = `${n} ${a}`;
  if (
    semantic.includes('icon') ||
    semantic.includes('logo') ||
    semantic.includes('赞赏') ||
    semantic.includes('打赏') ||
    semantic.includes('关注') ||
    semantic.includes('头像') ||
    semantic.includes('二维码')
  ) {
    return false;
  }

  return true;
}

/**
 * 智能探查正文第一张有效图片作为封面候选
 * @param {string} markdown
 * @returns {{ name: string, path: string, isWiki: boolean, alias?: string } | null}
 */
export function findFirstContentImage(markdown) {
  const images = extractNoteImageReferences(markdown);
  if (!images || images.length === 0) return null;
  const nonGifImages = images.filter((img) => !/\.gif([?#]|$)/i.test(img.path));
  if (nonGifImages.length === 0) return null;
  const contentImg = nonGifImages.find(isLikelyContentImage);
  return contentImg || nonGifImages[0];
}

/**
 * 规范化 Frontmatter 中的封面图片路径
 * 支持纯路径，或用户塞入的 Wikilink / Markdown 语法格式：
 * "banner.png" -> "banner.png"
 * "[[banner.png]]" -> "banner.png"
 * "![[banner.png|100]]" -> "banner.png"
 * "![封面](attachments/cover.jpg)" -> "attachments/cover.jpg"
 * @param {string} raw
 * @returns {string}
 */
export function normalizeFrontmatterImagePath(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const str = raw.trim();
  if (!str) return '';

  // 1. 处理 Markdown 图片格式 ![alt](path)
  const mdMatch = /^!\[[^\]]*\]\(([^)\n]+)\)$/.exec(str);
  if (mdMatch) {
    let dest = mdMatch[1].trim();
    if (dest.startsWith('<') && dest.endsWith('>')) {
      dest = dest.slice(1, -1).trim();
    } else {
      dest = dest.split(/\s+["'(]/)[0].trim().split(/\s+/)[0].trim();
    }
    return dest.split(/[?#]/)[0].trim();
  }

  // 2. 处理 Wikilink 格式 ![[path|alias]] 或 [[path|alias]]
  const wikiMatch = /^!?\[\[([^\]\n|]+)(?:\|[^\]\n]*)?\]\]$/.exec(str);
  if (wikiMatch) {
    return wikiMatch[1].split(/[?#]/)[0].trim();
  }

  // 3. 纯路径格式：剥离两端可能包裹的引号和 fragment
  return str.split(/[?#]/)[0].trim();
}

/**
 * 从笔记内容派生封面初值：title 取 frontmatter `title` 否则文件名；
 * excerpt 取 `description` 或 `excerpt`；**date 恒为空**（不预填，由用户自己填）；
 * 封面配图若未在 Frontmatter 指定，则自动提取正文首张内容图并启用自适应排版。
 * @param {{ markdown?: string, sourcePath?: string, defaults?: { cardCoverMode?: 'none' | 'adaptive' | 'mixed' | 'full-bleed' | string, cardCoverImageStyle?: string } }} [input]
 * @returns {CardCoverFields}
 */
export function deriveCoverFields(input = {}) {
  const markdown = String(input.markdown || "");
  const meta = parseCardFrontmatter(markdown);
  const sourcePath = String(input.sourcePath || "");
  const fileName = sourcePath.includes("/")
    ? sourcePath.slice(sourcePath.lastIndexOf("/") + 1)
    : sourcePath;
  const baseTitle = fileName.replace(/\.(md|markdown|mdx|txt)$/i, "").trim();
  const title = String(meta.title || "").trim() || baseTitle;
  const excerpt = String(meta.description || meta.excerpt || "").trim();

  // 1. 封面配图初值派生
  const rawCover = String(meta.cover || meta.banner || meta.image || "").trim();
  let coverImage = normalizeFrontmatterImagePath(rawCover);
  if (coverImage && /\.gif([?#]|$)/i.test(coverImage)) {
    coverImage = '';
  }
  let coverImageSource = String(meta.coverImageSource || "").trim();

  if (!coverImage) {
    const firstImg = findFirstContentImage(markdown);
    if (firstImg && firstImg.path) {
      coverImage = firstImg.path;
      coverImageSource = 'note';
    }
  }

  // 2. 封面版式（coverMode）初值派生
  let coverMode = /** @type {'none' | 'adaptive' | 'mixed' | 'full-bleed'} */ ('none');
  if (
    meta.coverMode === 'none' ||
    meta.coverMode === 'full-bleed' ||
    meta.coverMode === 'mixed' ||
    meta.coverMode === 'adaptive'
  ) {
    coverMode = meta.coverMode;
  } else {
    // Frontmatter 未指定时：有封面图优先使用全局默认版式，其次回落自适应版式；无图则保持极简纯文字
    const defaultsObj = input.defaults && typeof input.defaults === 'object' ? input.defaults : null;
    const defaultMode = defaultsObj?.cardCoverMode;
    const isValidDefaultMode = VALID_DEFAULT_CARD_COVER_MODES.includes(/** @type {any} */ (defaultMode));
    const fallbackMode = isValidDefaultMode && (defaultMode === 'mixed' || defaultMode === 'full-bleed' || defaultMode === 'adaptive')
      ? defaultMode
      : 'adaptive';
    coverMode = coverImage ? fallbackMode : 'none';
  }

  const defaultsObj = input.defaults && typeof input.defaults === 'object' ? input.defaults : null;
  const defaultStyle = defaultsObj?.cardCoverImageStyle;
  const coverImageStyle = String(meta.coverStyle || meta.coverImageStyle || defaultStyle || '3d-clay').trim();

  return {
    title,
    author: String(meta.author || "").trim(),
    date: "",
    excerpt,
    coverImage,
    coverMode,
    coverImageStyle,
    coverPrompt: String(meta.coverPrompt || '').trim(),
    coverImageSource,
  };
}

/**
 * 归一化封面字段：四字段 trim；不按长度截断（超限由渲染核验诊断）。
 * 非字符串回落 base。
 * @param {Partial<CardCoverFields> | Record<string, unknown>} [partial]
 * @param {CardCoverFields} [base]
 * @returns {CardCoverFields}
 */
export function normalizeCoverFields(partial = {}, base = EMPTY_COVER_FIELDS) {
  const src = partial && typeof partial === "object" ? partial : {};
  /** @param {'title'|'author'|'date'|'excerpt'} key @returns {string} */
  const pick = (key) => {
    if (typeof src[key] !== "string") return base[key];
    const normalized = (key === 'title' || key === 'excerpt')
      ? /** @type {string} */ (src[key]).replace(/\r\n?/g, '\n')
      : /** @type {string} */ (src[key]);
    return normalized.trim();
  };
  const resolveMode = () => {
    if (src.coverMode === 'none' || src.coverMode === 'full-bleed' || src.coverMode === 'mixed' || src.coverMode === 'adaptive') {
      return src.coverMode;
    }
    return base.coverMode || 'none';
  };
  const resolveScale = () => {
    const raw = typeof src.coverImageScale === 'number' ? src.coverImageScale : base.coverImageScale;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return Math.min(3.0, Math.max(1.0, Number(raw.toFixed(2))));
    }
    return 1.0;
  };
  const resolvePosition = () => {
    if (!src.coverImagePosition && base.coverImagePosition) {
      return base.coverImagePosition;
    }
    const pos = (src.coverImagePosition && typeof src.coverImagePosition === 'object')
      ? /** @type {Record<string, unknown>} */ (src.coverImagePosition)
      : /** @type {Record<string, unknown>} */ (base.coverImagePosition || { x: 50, y: 50 });
    const rawX = typeof pos.x === 'number' ? pos.x : 50;
    const rawY = typeof pos.y === 'number' ? pos.y : 50;
    const x = Number.isFinite(rawX) ? Math.min(100, Math.max(0, Math.round(rawX))) : 50;
    const y = Number.isFinite(rawY) ? Math.min(100, Math.max(0, Math.round(rawY))) : 50;
    if (base.coverImagePosition && base.coverImagePosition.x === x && base.coverImagePosition.y === y) {
      return base.coverImagePosition;
    }
    return { x, y };
  };
  /**
   * 归一化封面文字偏移（百分比相对封面尺寸，[-85, 85]，保留 1 位小数）。
   * 未变化时复用 base 引用，确保会话层严格相等判定不误触发重排。
   * @param {'titleOffset' | 'excerptOffset'} key
   * @returns {CoverPercentPoint}
   */
  const resolveTextOffset = (key) => {
    const fallback = base[key] || { x: 0, y: 0 };
    if (!src[key] || typeof src[key] !== 'object') {
      return fallback;
    }
    const offset = /** @type {Record<string, unknown>} */ (src[key]);
    const rawX = typeof offset.x === 'number' ? offset.x : fallback.x;
    const rawY = typeof offset.y === 'number' ? offset.y : fallback.y;
    const x = Number.isFinite(rawX) ? Math.min(85, Math.max(-85, Math.round(rawX * 10) / 10)) : 0;
    const y = Number.isFinite(rawY) ? Math.min(85, Math.max(-85, Math.round(rawY * 10) / 10)) : 0;
    if (fallback.x === x && fallback.y === y) {
      return fallback;
    }
    return { x, y };
  };
  return {
    title: pick("title"),
    author: pick("author"),
    date: pick("date"),
    excerpt: pick("excerpt"),
    coverImage: typeof src.coverImage === 'string' ? src.coverImage.trim() : (base.coverImage || ''),
    coverMode: resolveMode(),
    coverImageStyle: typeof src.coverImageStyle === 'string' && src.coverImageStyle.trim() ? src.coverImageStyle.trim() : (base.coverImageStyle || '3d-clay'),
    coverPrompt: typeof src.coverPrompt === 'string' ? src.coverPrompt.trim() : (base.coverPrompt || ''),
    coverImageSource: typeof src.coverImageSource === 'string' ? src.coverImageSource.trim() : (base.coverImageSource || ''),
    coverImageScale: resolveScale(),
    coverImagePosition: resolvePosition(),
    titleOffset: resolveTextOffset('titleOffset'),
    excerptOffset: resolveTextOffset('excerptOffset'),
  };
}

/**
 * 判断封面文字偏移是否为非零自定义值。
 * @param {unknown} offset
 * @returns {boolean}
 */
export function hasCustomCoverTextOffset(offset) {
  if (!offset || typeof offset !== 'object') return false;
  const pt = /** @type {Record<string, unknown>} */ (offset);
  return (Number(pt.x) || 0) !== 0 || (Number(pt.y) || 0) !== 0;
}

/**
 * 封面是否有效（规划：标题非空才有有效封面；全空按未启用处理，不生成空白封面卡）。
 * @param {CardCoverFields | null | undefined} fields
 * @returns {boolean}
 */
export function isCoverUsable(fields) {
  return Boolean(fields && String(fields.title || "").trim());
}
