/*
## 核心功能

获取和管理远程活动通知与特惠状态 (Announcement & Promotion)。

## 输入

接收网络响应、插件设置和多平台授权状态。

## 输出

输出 `fetchActiveAnnouncement`、`isAnnouncementEligible`、`dismissAnnouncement`、`appendXiaoweiboxUtm`。

## 定位

位于 services/，属于服务层；不直接创建 DOM 元素。

## 依赖

关键依赖：`./obsidian-compat.js`、`./wechatsync-settings.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书。
- 保证离线或网络故障时静默降级，绝不阻塞主流程。
*/

import { getObsidianRequestUrl } from './obsidian-compat.js';
import { resolveWechatSyncProLicense } from './wechatsync-settings.js';

/**
 * @typedef {Object} AnnouncementPayload
 * @property {string} id
 * @property {boolean} active
 * @property {string} [tag]
 * @property {string} [title]
 * @property {string} [couponCode]
 * @property {string} [highlightPrice]
 * @property {string} [originalPrice]
 * @property {string} [shortText]
 * @property {string} [description]
 * @property {string} [footerTip]
 * @property {string} [actionText]
 * @property {string} [actionUrl]
 * @property {string} [startTime]
 * @property {string} [endTime]
 */

/**
 * @typedef {Object} AnnouncementPricing
 * @property {number} [annual]
 * @property {number} [lifetime]
 * @property {number} [lifetimeOriginal]
 * @property {boolean} [isPromoActive]
 * @property {string} [currency]
 */

/**
 * @typedef {Object} AnnouncementResponse
 * @property {boolean} ok
 * @property {AnnouncementPricing} [pricing]
 * @property {AnnouncementPayload} [announcement]
 */

/**
 * @typedef {Object} RequestUrlResponseLike
 * @property {number} status
 * @property {unknown} [json]
 * @property {string} [text]
 */

const PRIMARY_ANNOUNCEMENT_URL = 'https://license.xiaoweibox.top/announcement';
const CN_FALLBACK_ANNOUNCEMENT_URL = 'https://license-cn.xiaoweibox.top/announcement';
const FALLBACK_ANNOUNCEMENT_URL = 'https://xiaoweibox.top/api/announcement';
const ANNOUNCEMENT_URLS = [
  PRIMARY_ANNOUNCEMENT_URL,
  CN_FALLBACK_ANNOUNCEMENT_URL,
  FALLBACK_ANNOUNCEMENT_URL,
];
const UPSTREAM_FALLBACK_ANNOUNCEMENT_ID = 'upstream-fallback';
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 小时内存缓存

/** @type {{ data: AnnouncementPayload | null, fetchedAt: number }} */
let memoryCache = {
  data: null,
  fetchedAt: 0,
};

/**
 * @param {string} url
 * @param {number} [timeoutMs=3000]
 * @returns {Promise<AnnouncementResponse | null>}
 */
async function fetchJsonWithTimeout(url, timeoutMs = 3000) {
  const requestUrl = getObsidianRequestUrl();
  if (typeof requestUrl !== 'function') return null;

  let timeoutId = 0;
  /** @type {Promise<AnnouncementResponse | null>} */
  const timeoutPromise = new Promise((resolve) => {
    timeoutId = window.setTimeout(() => resolve(null), timeoutMs);
  });

  /** @type {Promise<AnnouncementResponse | null>} */
  const requestPromise = Promise.resolve(
    requestUrl({
      url,
      method: 'GET',
      headers: { Accept: 'application/json' },
      throw: false,
    })
  )
    .then((res) => {
      window.clearTimeout(timeoutId);
      if (!res || res.status < 200 || res.status >= 300) return null;
      if (res.json && typeof res.json === 'object') {
        const rawJson = /** @type {unknown} */ (res.json);
        return /** @type {AnnouncementResponse} */ (rawJson);
      }
      if (typeof res.text === 'string' && res.text.trim().startsWith('{')) {
        try {
          const parsed = /** @type {unknown} */ (JSON.parse(res.text));
          if (parsed && typeof parsed === 'object') {
            return /** @type {AnnouncementResponse} */ (parsed);
          }
          return null;
        } catch {
          return null;
        }
      }
      return null;
    })
    .catch(() => {
      window.clearTimeout(timeoutId);
      return null;
    });

  const raceResult = /** @type {AnnouncementResponse | null} */ (
    await Promise.race([requestPromise, timeoutPromise])
  );
  return raceResult;
}

/**
 * 仅当 URL 为 https://xiaoweibox.top 的网页路径（排除 /api/* 及子域）且尚无 utm_source 时，
 * 追加标准 UTM 来源参数（保留原有查询参数与末尾 #hash，不覆盖已有 utm_source）。
 * @param {string} rawUrl
 * @param {{ utm_source?: string, utm_medium?: string, utm_campaign?: string }} utmParams
 * @returns {string}
 */
export function appendXiaoweiboxUtm(rawUrl, utmParams = {}) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }

  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'xiaoweibox.top' || parsed.port) {
    return trimmed;
  }
  if (parsed.pathname === '/api' || parsed.pathname.startsWith('/api/')) {
    return trimmed;
  }
  if (parsed.searchParams.has('utm_source')) {
    return trimmed;
  }

  const params = utmParams && typeof utmParams === 'object' ? utmParams : {};
  const source = typeof params.utm_source === 'string' ? params.utm_source.trim() : '';
  const medium = typeof params.utm_medium === 'string' ? params.utm_medium.trim() : '';
  const campaign = typeof params.utm_campaign === 'string' ? params.utm_campaign.trim() : '';
  if (source) parsed.searchParams.set('utm_source', source);
  if (medium && !parsed.searchParams.has('utm_medium')) {
    parsed.searchParams.set('utm_medium', medium);
  }
  if (campaign && !parsed.searchParams.has('utm_campaign')) {
    parsed.searchParams.set('utm_campaign', campaign);
  }
  return parsed.toString();
}

/**
 * 判断响应是否包含真实的活动载荷（跳过 Worker 故障降级的 upstream-fallback 占位响应）。
 * @param {AnnouncementResponse | null | undefined} body
 * @returns {body is AnnouncementResponse & { announcement: AnnouncementPayload }}
 */
function isUsableAnnouncementResponse(body) {
  if (!body || !body.ok || !body.announcement || typeof body.announcement !== 'object') {
    return false;
  }
  return body.announcement.id !== UPSTREAM_FALLBACK_ANNOUNCEMENT_ID;
}

/**
 * 将顶层 pricing 数值按币种格式化为展示字符串；非正数或非法数值返回空字符串。
 * @param {unknown} amount
 * @param {unknown} currency
 * @returns {string}
 */
function formatPricingAmount(amount, currency) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return '';
  }
  const code = typeof currency === 'string' && currency.trim()
    ? currency.trim().toUpperCase()
    : 'CNY';
  const symbol = code === 'CNY' ? '¥' : (code === 'USD' ? '$' : `${code} `);
  return `${symbol}${amount}`;
}

/**
 * 仅当活动文案同时缺少 highlightPrice 与 originalPrice 时，从顶层 pricing 成对兜底补齐，
 * 避免半截覆盖造成“原价低于现价”或失真折扣；已有任一价格字段时原样保留。
 * @param {AnnouncementPayload} announcement
 * @param {AnnouncementPricing | undefined} pricing
 * @returns {AnnouncementPayload}
 */
function hydrateAnnouncementPricing(announcement, pricing) {
  if (!pricing || typeof pricing !== 'object') {
    return announcement;
  }

  const hasHighlight = typeof announcement.highlightPrice === 'string' && announcement.highlightPrice.trim() !== '';
  const hasOriginal = typeof announcement.originalPrice === 'string' && announcement.originalPrice.trim() !== '';
  if (hasHighlight || hasOriginal) {
    return announcement;
  }

  const lifetimeText = formatPricingAmount(pricing.lifetime, pricing.currency);
  if (!lifetimeText) {
    return announcement;
  }

  const hydrated = { ...announcement, highlightPrice: lifetimeText };
  if (
    pricing.isPromoActive !== false
    && typeof pricing.lifetimeOriginal === 'number'
    && Number.isFinite(pricing.lifetimeOriginal)
    && pricing.lifetimeOriginal > /** @type {number} */ (pricing.lifetime)
  ) {
    const originalText = formatPricingAmount(pricing.lifetimeOriginal, pricing.currency);
    if (originalText) hydrated.originalPrice = originalText;
  }
  return hydrated;
}

/**
 * 拉取当前活动通知（1 小时内存缓存、三节点容灾、跳过 upstream-fallback，并用顶层 pricing 兜底补齐价格）
 * @param {boolean} [forceRefresh=false]
 * @returns {Promise<AnnouncementPayload | null>}
 */
export async function fetchActiveAnnouncement(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && memoryCache.data && now - memoryCache.fetchedAt < CACHE_TTL_MS) {
    return memoryCache.data;
  }

  // 按顺序尝试主节点、国内备用节点与主站 Vercel API；跳过 upstream-fallback 故障降级响应
  for (const url of ANNOUNCEMENT_URLS) {
    const body = await fetchJsonWithTimeout(url, 1200);
    if (isUsableAnnouncementResponse(body)) {
      const hydrated = hydrateAnnouncementPricing(body.announcement, body.pricing);
      memoryCache = {
        data: hydrated,
        fetchedAt: now,
      };
      return hydrated;
    }
  }

  return null;
}

/**
 * 判断某个通知对当前用户是否有效且应展示
 * @param {AnnouncementPayload | null | undefined} announcement
 * @param {Record<string, unknown> | null | undefined} settings
 * @param {number} [now=Date.now()]
 * @param {{ ignoreDismissed?: boolean }} [options={}]
 * @returns {boolean}
 */
export function isAnnouncementEligible(announcement, settings, now = Date.now(), options = {}) {
  if (!announcement || !announcement.id || !announcement.active) {
    return false;
  }

  // 1. 时间校验（非法日期字符串一律 Fail-Closed，避免异常配置导致活动无限期展示）
  if (announcement.startTime) {
    const start = new Date(announcement.startTime).getTime();
    if (!Number.isFinite(start) || now < start) return false;
  }
  if (announcement.endTime) {
    const end = new Date(announcement.endTime).getTime();
    if (!Number.isFinite(end) || now > end) return false;
  }

  // 2. 已激活 Pro 的尊贵用户完全免打扰
  const multiPlatform = (settings && typeof settings === 'object') ? /** @type {Record<string, unknown>} */ (settings.multiPlatformSync) : {};
  if (resolveWechatSyncProLicense(multiPlatform, now).pro) {
    return false;
  }

  // 3. 用户是否已主动点击关闭（在设置页等常驻入口可选择忽略已关闭标记，保持入口可用）
  const ignoreDismissed = Boolean(options && typeof options === 'object' && options.ignoreDismissed);
  if (!ignoreDismissed) {
    const dismissed = (settings && Array.isArray(settings.dismissedPromoIds))
      ? /** @type {string[]} */ (settings.dismissedPromoIds)
      : [];
    if (dismissed.includes(announcement.id)) {
      return false;
    }
  }

  return true;
}

/**
 * 记录用户关闭通知状态
 * @param {{ settings?: Record<string, unknown>, saveSettings?: () => Promise<unknown> } | null | undefined} plugin
 * @param {string} announcementId
 * @returns {Promise<void>}
 */
export async function dismissAnnouncement(plugin, announcementId) {
  if (!plugin || !announcementId || !plugin.settings) return;
  const settings = plugin.settings;
  if (!Array.isArray(settings.dismissedPromoIds)) {
    settings.dismissedPromoIds = [];
  }
  const dismissed = /** @type {string[]} */ (settings.dismissedPromoIds);
  if (!dismissed.includes(announcementId)) {
    dismissed.push(announcementId);
    try {
      if (typeof plugin.saveSettings === 'function') {
        await plugin.saveSettings();
      }
    } catch (e) {
      console.warn('[Announcement] 保存关闭状态失败', e);
    }
  }
}
