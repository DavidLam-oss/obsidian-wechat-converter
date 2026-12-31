/*
## 核心功能

覆盖 announcement-service 与多平台特惠展示相关行为的 Vitest 测试用例。

## 输入

接收被测 announcement-service 模块、Mock 插件设置与特惠活动数据。

## 输出

输出自动化断言结果，保证活动时效判断、Pro 用户免打扰、用户关闭持久化和引导卡片渲染逻辑可靠。

## 定位

位于 tests/，是回归测试层。

## 依赖

关键依赖：Vitest、`../services/announcement-service.js`、`../views/settings/multi-platform-onboarding.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书。
*/

import { describe, it, expect, vi } from 'vitest';
import {
  isAnnouncementEligible,
  dismissAnnouncement,
  appendXiaoweiboxUtm,
} from '../services/announcement-service.js';
import {
  renderMultiPlatformOnboardingGuide,
  mountPromoCard,
} from '../views/settings/multi-platform-onboarding.js';

const baseAnnouncement = {
  id: '2026-double-11',
  active: true,
  tag: '🎉 11.11 特惠',
  startTime: '2026-11-01T00:00:00+08:00',
  endTime: '2026-11-30T23:59:59+08:00',
};

describe('announcement-service', () => {

  it('allows eligible announcement during active period for non-pro user', () => {
    const midNov = new Date('2026-11-15T12:00:00+08:00').getTime();
    const settings = {
      multiPlatformSync: { connectedClients: [] },
      dismissedPromoIds: [],
    };
    expect(isAnnouncementEligible(baseAnnouncement, settings, midNov)).toBe(true);
  });

  it('rejects when active is false', () => {
    const midNov = new Date('2026-11-15T12:00:00+08:00').getTime();
    expect(isAnnouncementEligible({ ...baseAnnouncement, active: false }, {}, midNov)).toBe(false);
  });

  it('rejects when past endTime', () => {
    const dec1 = new Date('2026-12-01T00:00:00+08:00').getTime();
    expect(isAnnouncementEligible(baseAnnouncement, {}, dec1)).toBe(false);
  });

  it('rejects when before startTime', () => {
    const oct30 = new Date('2026-10-30T00:00:00+08:00').getTime();
    expect(isAnnouncementEligible(baseAnnouncement, {}, oct30)).toBe(false);
  });

  it('fails closed when startTime or endTime is invalid', () => {
    const midNov = new Date('2026-11-15T12:00:00+08:00').getTime();
    expect(isAnnouncementEligible({ ...baseAnnouncement, startTime: 'not-a-date' }, {}, midNov)).toBe(false);
    expect(isAnnouncementEligible({ ...baseAnnouncement, endTime: '2026-13-99' }, {}, midNov)).toBe(false);
  });

  it('never shows promo banner to already-licensed Pro user', () => {
    const midNov = new Date('2026-11-15T12:00:00+08:00').getTime();
    const proSettings = {
      multiPlatformSync: {
        connectedClients: [
          {
            extensionInstanceId: 'client_1',
            status: 'connected',
            license: { state: 'pro', observedAt: midNov },
          },
        ],
      },
      dismissedPromoIds: [],
    };
    expect(isAnnouncementEligible(baseAnnouncement, proSettings, midNov)).toBe(false);
  });

  it('rejects when user has already dismissed the promotion', () => {
    const midNov = new Date('2026-11-15T12:00:00+08:00').getTime();
    const settings = {
      multiPlatformSync: {},
      dismissedPromoIds: ['2026-double-11'],
    };
    expect(isAnnouncementEligible(baseAnnouncement, settings, midNov)).toBe(false);
  });

  it('records dismissedPromoIds and invokes saveSettings', async () => {
    const saveSettings = vi.fn().mockResolvedValue(undefined);
    const mockPlugin = {
      settings: {
        dismissedPromoIds: [],
      },
      saveSettings,
    };

    await dismissAnnouncement(mockPlugin, '2026-double-11');
    expect(mockPlugin.settings.dismissedPromoIds).toEqual(['2026-double-11']);
    expect(saveSettings).toHaveBeenCalledTimes(1);

    // Repeated dismiss should be idempotent
    await dismissAnnouncement(mockPlugin, '2026-double-11');
    expect(mockPlugin.settings.dismissedPromoIds).toEqual(['2026-double-11']);
    expect(saveSettings).toHaveBeenCalledTimes(1);
  });

  describe('fetchActiveAnnouncement failover', () => {
    it('falls back through license-cn and main site when primary returns upstream-fallback', async () => {
      vi.resetModules();
      const compat = await import('../services/obsidian-compat.js');
      const originalRequestUrl = compat.obsidianApi.requestUrl;
      const requestedUrls = [];
      compat.obsidianApi.requestUrl = /** @type {typeof originalRequestUrl} */ (/** @type {unknown} */ (vi.fn(async ({ url }) => {
        requestedUrls.push(url);
        if (url === 'https://license.xiaoweibox.top/announcement') {
          return {
            status: 200,
            json: { ok: true, announcement: { id: 'upstream-fallback', active: false } },
          };
        }
        if (url === 'https://license-cn.xiaoweibox.top/announcement') {
          return { status: 502, json: null };
        }
        return {
          status: 200,
          json: { ok: true, announcement: { ...baseAnnouncement, id: 'real-promo' } },
        };
      })));

      try {
        const fresh = await import('../services/announcement-service.js');
        const result = await fresh.fetchActiveAnnouncement(true);
        expect(requestedUrls).toEqual([
          'https://license.xiaoweibox.top/announcement',
          'https://license-cn.xiaoweibox.top/announcement',
          'https://xiaoweibox.top/api/announcement',
        ]);
        expect(result?.id).toBe('real-promo');
      } finally {
        compat.obsidianApi.requestUrl = originalRequestUrl;
      }
    });

    it('uses license-cn backup node before falling back to main site API', async () => {
      vi.resetModules();
      const compat = await import('../services/obsidian-compat.js');
      const originalRequestUrl = compat.obsidianApi.requestUrl;
      const requestedUrls = [];
      compat.obsidianApi.requestUrl = /** @type {typeof originalRequestUrl} */ (/** @type {unknown} */ (vi.fn(async ({ url }) => {
        requestedUrls.push(url);
        if (url === 'https://license.xiaoweibox.top/announcement') {
          return {
            status: 200,
            json: { ok: true, announcement: { id: 'upstream-fallback', active: false } },
          };
        }
        return {
          status: 200,
          json: { ok: true, announcement: { ...baseAnnouncement, id: 'cn-promo' } },
        };
      })));

      try {
        const fresh = await import('../services/announcement-service.js');
        const result = await fresh.fetchActiveAnnouncement(true);
        expect(requestedUrls).toEqual([
          'https://license.xiaoweibox.top/announcement',
          'https://license-cn.xiaoweibox.top/announcement',
        ]);
        expect(result?.id).toBe('cn-promo');
      } finally {
        compat.obsidianApi.requestUrl = originalRequestUrl;
      }
    });

    it('does not cache upstream-fallback responses when every node returns fallback', async () => {
      vi.resetModules();
      const compat = await import('../services/obsidian-compat.js');
      const originalRequestUrl = compat.obsidianApi.requestUrl;
      let serveReal = false;
      const requestMock = vi.fn(async () => ({
        status: 200,
        json: {
          ok: true,
          announcement: serveReal
            ? { ...baseAnnouncement, id: 'recovered-promo' }
            : { id: 'upstream-fallback', active: false },
        },
      }));
      compat.obsidianApi.requestUrl = /** @type {typeof originalRequestUrl} */ (/** @type {unknown} */ (requestMock));

      try {
        const fresh = await import('../services/announcement-service.js');
        expect(await fresh.fetchActiveAnnouncement()).toBeNull();
        expect(requestMock).toHaveBeenCalledTimes(3);

        serveReal = true;
        const recovered = await fresh.fetchActiveAnnouncement();
        expect(recovered?.id).toBe('recovered-promo');
        expect(requestMock).toHaveBeenCalledTimes(4);
      } finally {
        compat.obsidianApi.requestUrl = originalRequestUrl;
      }
    });

    it('hydrates missing highlightPrice and originalPrice from top-level pricing without overriding existing fields', async () => {
      vi.resetModules();
      const compat = await import('../services/obsidian-compat.js');
      const originalRequestUrl = compat.obsidianApi.requestUrl;
      const makeMock = (payload) => /** @type {typeof originalRequestUrl} */ (/** @type {unknown} */ (
        vi.fn(async () => ({ status: 200, json: payload }))
      ));

      try {
        const fresh = await import('../services/announcement-service.js');

        // 1. 缺失价格字段时用顶层 CNY pricing 补齐
        compat.obsidianApi.requestUrl = makeMock({
          ok: true,
          pricing: { annual: 99, lifetime: 129, lifetimeOriginal: 299, isPromoActive: true, currency: 'CNY' },
          announcement: { ...baseAnnouncement, id: 'pricing-fill' },
        });
        const filled = await fresh.fetchActiveAnnouncement(true);
        expect(filled?.highlightPrice).toBe('¥129');
        expect(filled?.originalPrice).toBe('¥299');

        // 2. 已有价格字段绝不覆盖
        compat.obsidianApi.requestUrl = makeMock({
          ok: true,
          pricing: { lifetime: 199, lifetimeOriginal: 399, currency: 'CNY' },
          announcement: { ...baseAnnouncement, id: 'pricing-keep', highlightPrice: '¥88', originalPrice: '¥288' },
        });
        const kept = await fresh.fetchActiveAnnouncement(true);
        expect(kept?.highlightPrice).toBe('¥88');
        expect(kept?.originalPrice).toBe('¥288');

        // 3. 原价 <= 现价时不误填 originalPrice，且支持 USD 币种符号
        compat.obsidianApi.requestUrl = makeMock({
          ok: true,
          pricing: { lifetime: 29, lifetimeOriginal: 29, currency: 'USD' },
          announcement: { ...baseAnnouncement, id: 'pricing-flat' },
        });
        const flat = await fresh.fetchActiveAnnouncement(true);
        expect(flat?.highlightPrice).toBe('$29');
        expect(flat?.originalPrice).toBeUndefined();

        // 4. 现价非法（0 / 负数 / 缺失）时连原价也不误填
        compat.obsidianApi.requestUrl = makeMock({
          ok: true,
          pricing: { lifetime: 0, lifetimeOriginal: 299, currency: 'CNY' },
          announcement: { ...baseAnnouncement, id: 'pricing-zero' },
        });
        const zero = await fresh.fetchActiveAnnouncement(true);
        expect(zero?.highlightPrice).toBeUndefined();
        expect(zero?.originalPrice).toBeUndefined();

        compat.obsidianApi.requestUrl = makeMock({
          ok: true,
          pricing: { lifetime: -10, lifetimeOriginal: 299, currency: 'CNY' },
          announcement: { ...baseAnnouncement, id: 'pricing-neg' },
        });
        const neg = await fresh.fetchActiveAnnouncement(true);
        expect(neg?.highlightPrice).toBeUndefined();
        expect(neg?.originalPrice).toBeUndefined();

        // 5. 已有 highlightPrice 但缺 originalPrice 时不盲补（防价格倒挂）；isPromoActive=false 时不补原价
        compat.obsidianApi.requestUrl = makeMock({
          ok: true,
          pricing: { lifetime: 129, lifetimeOriginal: 159, isPromoActive: true, currency: 'CNY' },
          announcement: { ...baseAnnouncement, id: 'pricing-partial', highlightPrice: '¥199' },
        });
        const partial = await fresh.fetchActiveAnnouncement(true);
        expect(partial?.highlightPrice).toBe('¥199');
        expect(partial?.originalPrice).toBeUndefined();

        compat.obsidianApi.requestUrl = makeMock({
          ok: true,
          pricing: { lifetime: 99, lifetimeOriginal: 299, isPromoActive: false, currency: 'CNY' },
          announcement: { ...baseAnnouncement, id: 'pricing-non-promo' },
        });
        const nonPromo = await fresh.fetchActiveAnnouncement(true);
        expect(nonPromo?.highlightPrice).toBe('¥99');
        expect(nonPromo?.originalPrice).toBeUndefined();
      } finally {
        compat.obsidianApi.requestUrl = originalRequestUrl;
      }
    });
  });

  describe('appendXiaoweiboxUtm', () => {
    const utm = {
      utm_source: 'obsidian-plugin',
      utm_medium: 'banner',
      utm_campaign: 'announcement',
    };

    it('appends UTM params to plain https://xiaoweibox.top page URLs', () => {
      expect(appendXiaoweiboxUtm('https://xiaoweibox.top/obsidian-publisher/pro', utm))
        .toBe('https://xiaoweibox.top/obsidian-publisher/pro?utm_source=obsidian-plugin&utm_medium=banner&utm_campaign=announcement');
    });

    it('preserves existing query params and keeps #hash at the end', () => {
      expect(appendXiaoweiboxUtm('https://xiaoweibox.top/obsidian-publisher/guide/?from=obsidian-plugin#bridge', utm))
        .toBe('https://xiaoweibox.top/obsidian-publisher/guide/?from=obsidian-plugin&utm_source=obsidian-plugin&utm_medium=banner&utm_campaign=announcement#bridge');
    });

    it('does not override existing utm_source', () => {
      const existing = 'https://xiaoweibox.top/obsidian-publisher/pro?utm_source=server&utm_campaign=spring#pricing';
      expect(appendXiaoweiboxUtm(existing, utm)).toBe(existing);
    });

    it('skips /api/* paths, subdomains, non-https, and other hosts', () => {
      const skippedUrls = [
        'https://xiaoweibox.top/api/announcement',
        'https://xiaoweibox.top/api',
        'https://dl.xiaoweibox.top/releases/latest.zip',
        'https://wechat-api.xiaoweibox.top/proxy?token=abc',
        'https://license.xiaoweibox.top/policy',
        'https://license-cn.xiaoweibox.top/policy',
        'https://xiaoweibox.top:8443/obsidian-publisher/pro',
        'http://xiaoweibox.top/obsidian-publisher/pro',
        'https://example.com/page',
        'not-a-valid-url',
      ];
      for (const url of skippedUrls) {
        expect(appendXiaoweiboxUtm(url, utm)).toBe(url);
      }
      expect(appendXiaoweiboxUtm('https://xiaoweibox.top/obsidian-publisher/pro', /** @type {any} */ (null)))
        .toBe('https://xiaoweibox.top/obsidian-publisher/pro');
      expect(appendXiaoweiboxUtm('', utm)).toBe('');
    });
  });
});

describe('multi-platform-onboarding', () => {
  const { createObsidianLikeElement: createMockElement } = require('./helpers/obsidian-dom.js');

  it('mountPromoCard renders promo card and CTA button driven by announcement data', () => {
    const slot = createMockElement();
    const openExternalUrl = vi.fn();
    mountPromoCard(slot, baseAnnouncement, {
      openExternalUrl,
      tab: {},
      Notice: class {},
    });

    const promoCard = Array.from(slot.children).find((c) => c.className === 'wechat-multiplatform-promo-card');
    expect(promoCard).toBeDefined();

    const footer = Array.from(promoCard.children).find((c) => c.className === 'wechat-multiplatform-promo-footer');
    const proBtn = Array.from(footer.children).find((c) => c.classList.contains('wechat-multiplatform-pro-cta'));
    expect(proBtn).toBeDefined();

    if (!(proBtn instanceof HTMLElement)) throw new Error('Missing Pro button');
    proBtn.click();
    expect(openExternalUrl).toHaveBeenCalledWith(
      expect.anything(),
      'https://xiaoweibox.top/obsidian-publisher/pro/?from=obsidian-plugin&promo=double11&utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=pro-promo'
    );
  });

  it('mountPromoCard appends settings/announcement UTM to dynamic actionUrl without overriding existing utm_source', () => {
    const slot = createMockElement();
    const openExternalUrl = vi.fn();
    mountPromoCard(
      slot,
      { ...baseAnnouncement, actionUrl: 'https://xiaoweibox.top/obsidian-publisher/pro?promo=winter#buy' },
      { openExternalUrl, tab: {}, Notice: class {} }
    );
    const proBtn = Array.from(slot.querySelectorAll('button')).find((b) => b.classList.contains('wechat-multiplatform-pro-cta'));
    if (!(proBtn instanceof HTMLElement)) throw new Error('Missing Pro button');
    proBtn.click();
    expect(openExternalUrl).toHaveBeenCalledWith(
      expect.anything(),
      'https://xiaoweibox.top/obsidian-publisher/pro?promo=winter&utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=announcement#buy'
    );

    const slotWithUtm = createMockElement();
    const openExternalUrl2 = vi.fn();
    const presetUrl = 'https://xiaoweibox.top/obsidian-publisher/pro?utm_source=custom-campaign&utm_medium=email';
    mountPromoCard(
      slotWithUtm,
      { ...baseAnnouncement, actionUrl: presetUrl },
      { openExternalUrl: openExternalUrl2, tab: {}, Notice: class {} }
    );
    const proBtn2 = Array.from(slotWithUtm.querySelectorAll('button')).find((b) => b.classList.contains('wechat-multiplatform-pro-cta'));
    if (!(proBtn2 instanceof HTMLElement)) throw new Error('Missing Pro button');
    proBtn2.click();
    expect(openExternalUrl2).toHaveBeenCalledWith(expect.anything(), presetUrl);

    const slotWithSpaces = createMockElement();
    const openExternalUrl3 = vi.fn();
    mountPromoCard(
      slotWithSpaces,
      { ...baseAnnouncement, actionUrl: '   ' },
      { openExternalUrl: openExternalUrl3, tab: {}, Notice: class {} }
    );
    const proBtn3 = Array.from(slotWithSpaces.querySelectorAll('button')).find((b) => b.classList.contains('wechat-multiplatform-pro-cta'));
    if (!(proBtn3 instanceof HTMLElement)) throw new Error('Missing Pro button');
    proBtn3.click();
    expect(openExternalUrl3).toHaveBeenCalledWith(
      expect.anything(),
      'https://xiaoweibox.top/obsidian-publisher/pro/?from=obsidian-plugin&promo=double11&utm_source=obsidian-plugin&utm_medium=settings&utm_campaign=pro-promo'
    );
  });

  it('mountPromoCard renders tip wrap and avoids coupon button when couponCode is omitted', () => {
    const slot = createMockElement();
    const openExternalUrl = vi.fn();
    mountPromoCard(
      slot,
      { ...baseAnnouncement, couponCode: '', footerTip: '⚡ 直降优惠 · 免码直享' },
      {
        openExternalUrl,
        tab: {},
        Notice: class {},
      }
    );

    const promoCard = Array.from(slot.children).find((c) => c.className === 'wechat-multiplatform-promo-card');
    const footer = Array.from(promoCard.children).find((c) => c.className === 'wechat-multiplatform-promo-footer');

    const couponWrap = Array.from(footer.children).find((c) => c.className === 'wechat-multiplatform-promo-coupon-wrap');
    expect(couponWrap).toBeUndefined();

    const tipWrap = Array.from(footer.children).find((c) => c.className === 'wechat-multiplatform-promo-tip-wrap');
    expect(tipWrap).toBeDefined();
    const tipText = Array.from(tipWrap.children).find((c) => c.textContent === '⚡ 直降优惠 · 免码直享');
    expect(tipText).toBeDefined();

    const proBtn = Array.from(footer.children).find((c) => c.classList.contains('wechat-multiplatform-pro-cta'));
    expect(proBtn).toBeDefined();
  });

  it('renders promo slot for free users and skips completely for Pro users', () => {
    const freeContainer = createMockElement();
    const openExternalUrl = vi.fn();
    renderMultiPlatformOnboardingGuide({}, freeContainer, {
      isProLicensed: false,
      isProCached: false,
      isPublishingEnabled: false,
      hasEverConnected: false,
      proLicense: {},
      formatProLicenseObservedAgo: () => '',
      openExternalUrl,
      Notice: class {},
    });

    const promoSlot = Array.from(freeContainer.children).find((c) => c.className === 'wechat-multiplatform-promo-slot');
    expect(promoSlot).toBeDefined();

    const proContainer = createMockElement();
    renderMultiPlatformOnboardingGuide({}, proContainer, {
      isProLicensed: true,
      isProCached: false,
      isPublishingEnabled: true,
      hasEverConnected: true,
      proLicense: {},
      formatProLicenseObservedAgo: () => '',
      openExternalUrl,
      Notice: class {},
    });

    const proPromoSlot = Array.from(proContainer.children).find((c) => c.className === 'wechat-multiplatform-promo-slot');
    expect(proPromoSlot).toBeUndefined();

    const guide = Array.from(proContainer.children).find((c) => c.classList.contains('wechat-multiplatform-onboarding'));
    const badge = Array.from(guide.children).find((c) => c.textContent === 'Pro');
    expect(badge).toBeDefined();

    const actions = Array.from(guide.children).find((c) => c.className === 'wechat-multiplatform-onboarding-actions');
    const proBtn = Array.from(actions.children).find((c) => c.textContent === '查看 Pro 权益');
    expect(proBtn).toBeDefined();
  });
});
