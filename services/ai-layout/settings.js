/*
## 核心功能

实现 AI layout 服务的 settings 子能力，支撑文章结构到微信安全版式的生成和归一化。

## 输入

接收 Markdown 结构、AI provider 响应、布局选择、色彩/组件配置和缓存状态。

## 输出

输出 `createDefaultAiSettings`、`normalizeAiSettings`，供 AI layout 入口和转换器面板调用。

## 定位

位于 services/ai-layout/，是 AI layout 模块内部实现；保持与旧 services/ai-layout.js 兼容。

## 依赖

关键依赖：`./constants.js`、`./catalog.js`、`./color.js`、`./providers.js`、`./state-cache.js`、`./utils.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 services/ai-layout 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

// Split from services/ai-layout.js. Keep changes behavior-compatible with the legacy entry.

import {
  AI_LAYOUT_DEFAULT_COLOR_PALETTE,
  AI_LAYOUT_SELECTION_AUTO,
  DEFAULT_AI_REQUEST_TIMEOUT_MS,
} from './constants.js';
import {
  normalizeColorPalette,
  normalizeLayoutFamily,
  normalizeResolvedColorPalette,
} from './catalog.js';
import { normalizeHexColor } from './color.js';
import { normalizeAiProvider } from './providers.js';
import { normalizeArticleLayoutCacheEntry } from './state-cache.js';
import { clampNumber, isRecord, toRecord } from './utils.js';
import { VALID_DEFAULT_CARD_COVER_MODES } from '../card-cover-model.js';

/** @returns {AiSettingsLike & {defaultStylePack: string}} */
function createDefaultAiSettings() {
  return {
    enabled: true,
    defaultProviderId: '',
    defaultImageProviderId: '',
    cardCoverImageStyle: '3d-clay',
    // 新卡片默认「主题自适应版式」：有图融入卡片主题（相框/拱门/杂志），
    // 无图显示精致占位框而非硬套一张全屏大图。用户可在 AI 设置里改回 mixed。
    cardCoverMode: 'adaptive',
    defaultLayoutFamily: AI_LAYOUT_SELECTION_AUTO,
    defaultColorPalette: AI_LAYOUT_SELECTION_AUTO,
    defaultStylePack: AI_LAYOUT_DEFAULT_COLOR_PALETTE,
    customColor: '#7c3aed',
    includeImagesInLayout: true,
    requestTimeoutMs: DEFAULT_AI_REQUEST_TIMEOUT_MS,
    providers: [],
    articleLayoutsByPath: {},
  };
}

/** @param {unknown} raw @returns {AiSettingsLike & {defaultStylePack: string}} */
function normalizeAiSettings(raw = {}) {
  const source = toRecord(raw);
  const defaults = createDefaultAiSettings();
  /** @type {AiProviderLike[]} */
  const providers = Array.isArray(source.providers) ? source.providers.map(normalizeAiProvider) : defaults.providers;
  /** @type {Record<string, AiLayoutCacheEntryLike>} */
  const articleLayoutsByPath = {};
  if (isRecord(source.articleLayoutsByPath)) {
    for (const [path, value] of Object.entries(source.articleLayoutsByPath)) {
      if (!path || typeof path !== 'string') continue;
      const normalized = normalizeArticleLayoutCacheEntry(value);
      if (normalized) {
        articleLayoutsByPath[path] = normalized;
      }
    }
  }

  let defaultProviderId = typeof source.defaultProviderId === 'string' ? source.defaultProviderId : defaults.defaultProviderId;
  if (defaultProviderId && !providers.some((provider) => provider.id === defaultProviderId && provider.enabled !== false)) {
    defaultProviderId = '';
  }

  let defaultImageProviderId = typeof source.defaultImageProviderId === 'string' ? source.defaultImageProviderId : defaults.defaultImageProviderId;
  if (defaultImageProviderId && !providers.some((provider) => provider.id === defaultImageProviderId && provider.enabled !== false && provider.supportsImage === true)) {
    defaultImageProviderId = '';
  }

  const cardCoverImageStyle = typeof source.cardCoverImageStyle === 'string' && source.cardCoverImageStyle.trim()
    ? source.cardCoverImageStyle.trim()
    : defaults.cardCoverImageStyle;

  const cardCoverMode = typeof source.cardCoverMode === 'string' && VALID_DEFAULT_CARD_COVER_MODES.some(mode => mode === source.cardCoverMode)
    ? source.cardCoverMode
    : defaults.cardCoverMode;

  return {
    enabled: Object.prototype.hasOwnProperty.call(source, 'enabled')
      ? source.enabled === true
      : defaults.enabled,
    defaultProviderId,
    defaultImageProviderId,
    cardCoverImageStyle,
    cardCoverMode,
    defaultLayoutFamily: normalizeLayoutFamily(source.defaultLayoutFamily, AI_LAYOUT_SELECTION_AUTO),
    defaultColorPalette: normalizeColorPalette(
      source.defaultColorPalette ?? source.defaultStylePack,
      AI_LAYOUT_SELECTION_AUTO
    ),
    defaultStylePack: normalizeResolvedColorPalette(source.defaultStylePack, AI_LAYOUT_DEFAULT_COLOR_PALETTE),
    customColor: normalizeHexColor(source.customColor, defaults.customColor),
    includeImagesInLayout: source.includeImagesInLayout !== false,
    requestTimeoutMs: clampNumber(source.requestTimeoutMs, defaults.requestTimeoutMs, 5000, 180000),
    providers,
    articleLayoutsByPath,
  };
}

export {
  createDefaultAiSettings,
  normalizeAiSettings,
};
