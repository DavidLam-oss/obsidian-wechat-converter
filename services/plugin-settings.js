/*
## 核心功能

归一化插件设置，校验本机 CLI 草稿授权与默认公众号的绑定。

## 输入

接收持久化设置、默认值、历史版本字段和用户表单输入。

## 输出

输出 `createDefaultSettings`、`normalizeLoadedSettings`（含图片卡片全局默认 `cardDefaults`
与文章图片边框开关的归一化、迁移标记），供入口、设置页和同步服务共享。

## 定位

位于 services/，属于设置数据层；不直接渲染 UI。

## 依赖

关键依赖：`./path-utils.js`、`./wechatsync-settings.js`、`./feishu-settings.js`、`./wechat-draft-cache.js`、`./ai-layout.js`、`./card-settings-model.js`（卡片默认排版归一化）、`./card-export-paths.js`（默认导出根目录）。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 services 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import { normalizeVaultPath } from './path-utils.js';
import { DEFAULT_EXPORT_ROOT } from './card-export-paths.js';
import { DEFAULT_CARD_LAYOUT_SETTINGS, normalizeCardLayoutSettings } from './card-settings-model.js';
import {
  createDefaultMultiPlatformSyncSettings,
  normalizeMultiPlatformSyncSettings,
} from './wechatsync-settings.js';
import {
  createDefaultFeishuSyncSettings,
  normalizeFeishuSyncSettings,
} from './feishu-settings.js';
import {
  createEmptyDraftCache,
  normalizeDraftCache,
} from './wechat-draft-cache.js';
import {
  createDefaultAiSettings,
  normalizeAiSettings,
} from './ai-layout.js';
import { normalizeCustomThemesList } from './theme-token-validator.js';
import { VALID_HEADING_STYLES } from './heading-style-renderer.js';
import {
  DEFAULT_IMAGE_BORDER_ENABLED,
  normalizeImageBorderEnabled,
} from './image-border-settings.js';

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value @returns {Record<string, unknown>} */
function toRecord(value) {
  return isRecord(value) ? value : {};
}

/**
 * 间距微调值校验：合法值 = null/undefined（表示继承主题默认）或在 [min, max] 内的有限数字。
 * 越界 / NaN / 非数 → 重置为 null（继承主题默认）。
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @returns {number | null}
 */
function normalizeSpacingValue(value, min, max) {
  if (value === null || value === undefined) return null;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return null;
  if (num < min || num > max) return null;
  return num;
}

function generateFallbackId() {
  return Math.random().toString(36).substring(2) + Date.now().toString(36);
}

/**
 * 图片卡片全局默认（C02）：排版八项（含 C01③ 封面/页码/水印）+ 导出根目录。
 * 会话创建时读取一次；会话内调整不写回；设置页修改只影响之后新建的会话与导出。
 * @typedef {{ themeId: string, ratioId: string, fontSize: number, lineHeight: number, pagePadding: number, coverEnabled: boolean, pageNumberEnabled: boolean, watermarkText: string, exportRoot: string }} CardGlobalDefaults
 * @returns {CardGlobalDefaults}
 */
export function createDefaultCardSettings() {
  return {
    ...DEFAULT_CARD_LAYOUT_SETTINGS,
    exportRoot: DEFAULT_EXPORT_ROOT,
  };
}

/**
 * 归一化图片卡片全局默认：排版项委托 normalizeCardLayoutSettings（非法枚举回落、
 * 数值钳制）；exportRoot 做 vault 相对路径归一化，空值回落默认根目录。
 * 深度校验（保留目录/绝对路径拒绝）不在本层——导出执行时由路径安全层把守。
 * @param {unknown} value
 * @returns {CardGlobalDefaults}
 */
function normalizeCardGlobalDefaults(value) {
  const src = isRecord(value) ? value : {};
  const layout = normalizeCardLayoutSettings(src, DEFAULT_CARD_LAYOUT_SETTINGS);
  const exportRoot = normalizeVaultPath(typeof src.exportRoot === 'string' ? src.exportRoot : '')
    || DEFAULT_EXPORT_ROOT;
  return { ...layout, exportRoot };
}

/** @returns {PluginSettingsLike & {cardDefaults: CardGlobalDefaults}} */
export function createDefaultSettings() {
  return {
    theme: 'github',
    themeColor: 'blue',
    customColor: '#0366d6',
    quoteCalloutStyleMode: 'theme',
    fontFamily: 'sans-serif',
    fontSize: 3,
    macCodeBlock: true,
    codeLineNumber: true,
    avatarUrl: '',
    avatarBase64: '',
    enableWatermark: false,
    showImageCaption: true,
    imageBorderEnabled: DEFAULT_IMAGE_BORDER_ENABLED,
    normalizeChinesePunctuation: true,
    wechatAccounts: [],
    defaultAccountId: '',
    agentDraftAccountId: '',
    agentDraftAppId: '',
    agentDraftPending: null,
    agentPublishPending: null,
    agentBrowserEnabled: false,
    agentImagesEnabled: false,
    agentFeishuEnabled: false,
    proxyUrl: '',
    clientId: '',
    draftCache: createEmptyDraftCache(),
    usePhoneFrame: true,
    sidePadding: 16,
    // 间距微调（全局覆盖；null = 跟随当前主题默认）
    lineHeight: null,
    paragraphGap: null,
    letterSpacing: null,
    // 两端对齐（text-align: justify）。默认开启：这是 2.5.5 起延续至今的既有观感
    // （主题里 p / section 一直硬编码 justify），关掉会让正文变成普通左对齐，
    // 实测观感差异明显。仅当用户明确关闭时才输出 text-align: left。
    // 独立于主题——切主题不重置（它是排版意图，不是主题风格）。
    justifyText: true,
    coloredHeader: false,
    cleanupAfterSync: false,
    cleanupUseSystemTrash: true,
    cleanupDirTemplate: '',
    // 自定义 CSS（Phase 1）
    enableCustomCss: false,
    customCss: '',
    customCssNote: '',
    // 文章末尾互动三连卡（Opt-in，默认关闭）
    enableEngagementCard: false,
    engagementCtaText: '',
    // 自定义主题 Token 预设库（Phase 2）
    customThemes: [],
    // 标题分节样式扩展（Phase 3）
    headingStyle: 'default',
    // 动态 Frontmatter 变量插值（Phase 3，默认开启）
    enableFrontmatterInterpolation: true,
    multiPlatformSync: createDefaultMultiPlatformSyncSettings(),
    feishuSync: createDefaultFeishuSyncSettings(),
    wechatAppId: '',
    wechatAppSecret: '',
    ai: createDefaultAiSettings(),
    unsplashAccessKey: '',
    // 图片卡片全局默认（C02）：新会话/新导出的初值，会话内调整不写回
    cardDefaults: createDefaultCardSettings(),
    // 已关闭的活动通知 ID 列表
    dismissedPromoIds: [],
  };
}

/**
 * @param {unknown} loadedData
 * @param {{ generateId?: () => string, isVirginInstall?: boolean }} [options]
 * @returns {{ settings: PluginSettingsLike, didMigrate: boolean }}
 */
export function normalizeLoadedSettings(loadedData, options = {}) {
  const data = toRecord(loadedData);
  const settings = Object.assign(createDefaultSettings(), data);
  const generateId = typeof options.generateId === 'function'
    ? options.generateId
    : generateFallbackId;
  const isVirginInstall = Boolean(options.isVirginInstall);
  let didMigrate = false;

  if (!settings.clientId) {
    settings.clientId = `wp_dev_${generateId()}`;
    if (!isVirginInstall && isRecord(loadedData) && Object.keys(loadedData).length > 0) {
      didMigrate = true;
    }
  }

  settings.multiPlatformSync = normalizeMultiPlatformSyncSettings(settings.multiPlatformSync);
  settings.feishuSync = normalizeFeishuSyncSettings(settings.feishuSync);

  const normalizedDraftCache = normalizeDraftCache(settings.draftCache);
  settings.draftCache = normalizedDraftCache.cache;
  if (normalizedDraftCache.changed) {
    didMigrate = true;
  }

  const rawAiSettings = data.ai;
  settings.ai = normalizeAiSettings(rawAiSettings || settings.ai || {});
  if (rawAiSettings !== undefined) {
    const normalizedRawAi = normalizeAiSettings(toRecord(rawAiSettings));
    if (JSON.stringify(normalizedRawAi) !== JSON.stringify(rawAiSettings)) {
      didMigrate = true;
    }
  }

  if (!Array.isArray(settings.dismissedPromoIds)) {
    settings.dismissedPromoIds = [];
    if (data.dismissedPromoIds !== undefined) {
      didMigrate = true;
    }
  }

  if (!Array.isArray(settings.wechatAccounts)) {
    settings.wechatAccounts = [];
    didMigrate = true;
  }

  if (settings.wechatAppId && settings.wechatAccounts.length === 0) {
    const migratedAccount = {
      id: 'wx_legacy_primary',
      name: '我的公众号',
      appId: String(settings.wechatAppId || ''),
      appSecret: String(settings.wechatAppSecret || ''),
    };
    settings.wechatAccounts.push(migratedAccount);
    settings.defaultAccountId = migratedAccount.id;
    settings.wechatAppId = '';
    settings.wechatAppSecret = '';
    didMigrate = true;
    console.debug('[设置迁移] 已将旧账号配置迁移到新格式');
  }

  settings.wechatAccounts = settings.wechatAccounts.map((account) => {
    if (!isRecord(account)) {
      didMigrate = true;
      return { id: '', name: '', appId: '', appSecret: '' };
    }
    /** @type {WechatAccountLike & {enableOriginal?: unknown, allowReprint?: unknown}} */
    const nextAccount = { ...account };
    let changed = false;

    if (Object.prototype.hasOwnProperty.call(nextAccount, 'enableOriginal')) {
      delete nextAccount.enableOriginal;
      changed = true;
    }
    if (Object.prototype.hasOwnProperty.call(nextAccount, 'allowReprint')) {
      delete nextAccount.allowReprint;
      changed = true;
    }

    if (changed) {
      didMigrate = true;
    }
    return nextAccount;
  });

  const { agentDraftAccountId, agentDraftAppId } = settings;
  if ((agentDraftAccountId !== '' || agentDraftAppId !== '') && !(
    typeof agentDraftAccountId === 'string' && agentDraftAccountId.trim() &&
    typeof agentDraftAppId === 'string' && agentDraftAppId.trim() &&
    agentDraftAccountId === settings.defaultAccountId &&
    settings.wechatAccounts.some(account => account.id === agentDraftAccountId && account.appId === agentDraftAppId)
  )) {
    settings.agentDraftAccountId = '';
    settings.agentDraftAppId = '';
    didMigrate = true;
  }

  const currentTemplate = normalizeVaultPath(settings.cleanupDirTemplate || '');
  const legacyRootDir = normalizeVaultPath(settings.cleanupRootDir || '');
  const legacyTarget = settings.cleanupTarget;

  if (!currentTemplate && legacyRootDir && legacyTarget === 'folder') {
    settings.cleanupDirTemplate = `${legacyRootDir}/{{note}}_img`;
    didMigrate = true;
    console.debug('[设置迁移] 已将旧清理配置迁移为目录模板 cleanupDirTemplate');
  }

  if (Object.prototype.hasOwnProperty.call(settings, 'cleanupRootDir')) {
    delete settings.cleanupRootDir;
    didMigrate = true;
  }
  if (Object.prototype.hasOwnProperty.call(settings, 'cleanupTarget')) {
    delete settings.cleanupTarget;
    didMigrate = true;
  }

  // 间距微调：越界 / 非数 → 回退继承（null）
  settings.lineHeight = normalizeSpacingValue(settings.lineHeight, 1.4, 2.2);
  settings.paragraphGap = normalizeSpacingValue(settings.paragraphGap, 8, 40);
  settings.letterSpacing = normalizeSpacingValue(settings.letterSpacing, 0, 2);
  // 两端对齐：只有显式 false 才关闭；缺键的旧数据一律按默认「开启」处理。
  // 注意不能写成 `=== true`：那会让缺键的旧数据落到 false，而 2.11.2 之前
  // 主题是硬编码 justify 的，等于凭空改变了老用户的正文观感。
  settings.justifyText = settings.justifyText !== false;

  // 文章末尾互动三连卡（默认关闭）
  settings.enableEngagementCard = Boolean(settings.enableEngagementCard);
  settings.engagementCtaText = typeof settings.engagementCtaText === 'string'
    ? settings.engagementCtaText.trim()
    : '';

  // 自定义主题 Token 预设库（Phase 2）
  settings.customThemes = normalizeCustomThemesList(settings.customThemes);

  // 标题分节样式扩展与动态变量插值（Phase 3）
  settings.headingStyle = typeof settings.headingStyle === 'string' && VALID_HEADING_STYLES.includes(/** @type {any} */ (settings.headingStyle))
    ? settings.headingStyle
    : 'default';
  settings.enableFrontmatterInterpolation = settings.enableFrontmatterInterpolation !== false;

  // 图片边框默认关闭；只有显式 true 才开启，避免旧配置阻断文章渲染。
  const normalizedImageBorderEnabled = normalizeImageBorderEnabled(settings.imageBorderEnabled);
  if (
    settings.imageBorderEnabled !== undefined
    && settings.imageBorderEnabled !== normalizedImageBorderEnabled
  ) {
    didMigrate = true;
  }
  settings.imageBorderEnabled = normalizedImageBorderEnabled;

  // Unsplash Access Key：去除多余空白字符
  const rawUnsplashKey = settings.unsplashAccessKey;
  const normalizedUnsplashKey = typeof rawUnsplashKey === 'string' ? rawUnsplashKey.trim() : '';
  if (settings.unsplashAccessKey !== normalizedUnsplashKey) {
    settings.unsplashAccessKey = normalizedUnsplashKey;
    didMigrate = true;
  }

  // 图片卡片全局默认（C02）：非法枚举/越界/非对象 → 回落钳制；不影响其他键
  const rawCardDefaults = data.cardDefaults;
  settings.cardDefaults = normalizeCardGlobalDefaults(rawCardDefaults ?? settings.cardDefaults);
  if (rawCardDefaults !== undefined) {
    const normalizedRawCard = normalizeCardGlobalDefaults(rawCardDefaults);
    if (JSON.stringify(normalizedRawCard) !== JSON.stringify(rawCardDefaults)) {
      didMigrate = true;
    }
  }

  // C01③ 遗留迁移（一次性）：封面默认由「关闭」改为「开启」。旧版本的封面默认没有任何全局
  // 配置入口（当时「卡片」页签不含该项、侧栏开关只写会话态），所以 data.json 里的
  // coverEnabled:false 只可能来自旧默认值，翻正不会覆盖用户真实选择。
  // 标记只为「不重复翻正」而存在：只有在真的翻正时才触发写盘（避免无谓的 save 副作用）；
  // 未翻正时标记留在内存里，会随用户后续任意一次保存落库。
  if (settings.cardCoverDefaultMigrated !== true) {
    if (settings.cardDefaults.coverEnabled === false) {
      settings.cardDefaults.coverEnabled = true;
      didMigrate = true;
    }
    settings.cardCoverDefaultMigrated = true;
  }

  const deprecatedRenderKeys = [
    'useTripletPipeline',
    'tripletFallbackToPhase2',
    'enforceTripletParity',
    'tripletParityMaxLengthDelta',
    'tripletParityMaxSegmentCount',
    'tripletParityVerboseLog',
    'useNativePipeline',
    'enableLegacyFallback',
    'enforceNativeParity',
  ];
  for (const key of deprecatedRenderKeys) {
    if (Object.prototype.hasOwnProperty.call(settings, key)) {
      delete settings[key];
      didMigrate = true;
    }
  }

  return { settings, didMigrate: isVirginInstall ? false : didMigrate };
}
