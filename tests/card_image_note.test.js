import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { getTestHost } from './helpers/obsidian-host.js';
import { describe, expect, it, vi } from 'vitest';
import { loadInputModule } from './helpers/input-module.cjs';
import { createObsidianLikeElement } from './helpers/obsidian-dom.js';
import { createWechatSyncBridgeService } from '../services/wechatsync-bridge.js';
import {
  CARD_IMAGE_NOTE_JPEG_QUALITIES,
  CARD_IMAGE_NOTE_MAX_IMAGES,
  CARD_IMAGE_NOTE_MAX_TOTAL_BYTES,
  createCardImageNoteAssets,
  encodeCardImageNoteImage,
  getCardImageNoteBackgroundColor,
  getCardImageNotePageBudget,
  validateCardImageNoteInput,
} from '../services/card-image-note.js';
import { CardPublishImageError } from '../services/card-publish-image.js';

const red = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const blue = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC';
const jpegBase64 = '/9j/2Q==';
const png = (base64) => new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], { type: 'image/png' });
const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });

/**
 * @template {HTMLElement} ElementType
 * @param {Element} root
 * @param {string} selector
 * @param {new () => ElementType} expected
 */
function control(root, selector, expected) {
  const element = root.querySelector(selector);
  if (!(element instanceof expected)) throw new Error(`Expected ${expected.name}: ${selector}`);
  return element;
}

function installCardModal() {
  const obsidian = getTestHost();
  obsidian.Modal = class {
    titleEl = createObsidianLikeElement('h2');
    contentEl = createObsidianLikeElement('div');
    modalEl = createObsidianLikeElement('div');
    /** @type {(() => void) | undefined} */
    onClose;
    open() {}
    close() { this.onClose?.(); }
  };
  return obsidian;
}

describe('card image-note request', () => {
  it('preserves selected image order and duplicate pages with distinct IDs', async () => {
    const images = [
      { blob: png(blue), pageId: 'page-2', width: 1, height: 1 },
      { blob: png(red), pageId: 'page-10', width: 1, height: 1 },
      { blob: png(red), pageId: 'page-11', width: 1, height: 1 },
    ];
    const assets = await createCardImageNoteAssets(images, {
      blobToBase64: vi.fn(async (blob) => blob === images[0].blob ? blue : red),
    });
    expect(assets.map(({ filename, base64 }) => [filename, base64])).toEqual([
      ['01.png', blue], ['02.png', red], ['03.png', red],
    ]);
    expect(new Set(assets.map(({ id }) => id)).size).toBe(3);
  });

  it('preserves literal emoji, newlines, hashtags and punctuation', () => {
    const desc = '#话题 a-b_c\n\n🌿 <笔记> & 图片';
    expect(validateCardImageNoteInput({ title: '卡片', desc, images: [{ blob: png(red) }] }).desc).toBe(desc);
    const nearLimitDesc = `${'字'.repeat(998)}   \n`;
    expect(validateCardImageNoteInput({ title: '卡片', desc: nearLimitDesc, images: [{ blob: png(red) }] }).desc)
      .toBe('字'.repeat(998));
  });

  it('rejects missing pages, over-limit pages, unsupported images and oversized payloads', async () => {
    expect(() => validateCardImageNoteInput({ title: '卡片', desc: '说明', images: [] })).toThrow(/1 至/);
    expect(() => validateCardImageNoteInput({ title: '卡片', desc: '说明', images: Array(CARD_IMAGE_NOTE_MAX_IMAGES + 1).fill({ blob: png(red) }) })).toThrow(/1 至/);
    await expect(createCardImageNoteAssets([{ blob: new Blob(['not an image'], { type: 'text/plain' }) }], { blobToBase64: vi.fn() })).rejects.toThrow(/PNG\/JPEG/);
  });

  it('allocates per-page budgets so the maximum 18-page batch stays within 24 MiB', () => {
    expect(getCardImageNotePageBudget(1)).toBe(10 * 1024 * 1024);
    expect(getCardImageNotePageBudget(2)).toBe(10 * 1024 * 1024);
    expect(getCardImageNotePageBudget(3)).toBe(8 * 1024 * 1024);
    expect(getCardImageNotePageBudget(18)).toBe(Math.floor(CARD_IMAGE_NOTE_MAX_TOTAL_BYTES / 18));
    for (const invalid of [0, 19, 1.5, Number.NaN]) {
      expect(() => getCardImageNotePageBudget(invalid)).toThrow(/1 至 18/);
    }
  });

  it('encodes every selected page as a themed JPEG within its page budget', async () => {
    const output = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
    const encodeJpeg = vi.fn(async () => ({
      blob: output,
      originalBytes: 69,
      finalBytes: output.size,
      width: 1125,
      height: 1500,
      quality: CARD_IMAGE_NOTE_JPEG_QUALITIES[0],
      mimeType: 'image/jpeg',
      optimized: true,
    }));

    const result = await encodeCardImageNoteImage(png(red), {
      imageCount: 18,
      ordinal: 2,
      themeId: 'gradient-blue',
      encodeJpeg,
    });

    expect(encodeJpeg).toHaveBeenCalledWith(expect.any(Blob), {
      maxBytes: Math.floor(CARD_IMAGE_NOTE_MAX_TOTAL_BYTES / 18),
      document: undefined,
      signal: undefined,
      backgroundColor: '#ecfdf5',
      qualities: CARD_IMAGE_NOTE_JPEG_QUALITIES,
    });
    expect(result).toMatchObject({
      blob: output,
      width: 1125,
      height: 1500,
      pageBudget: Math.floor(CARD_IMAGE_NOTE_MAX_TOTAL_BYTES / 18),
    });
    expect(getCardImageNoteBackgroundColor('simple-white')).toBe('#f3f4f6');
    expect(getCardImageNoteBackgroundColor('not-a-theme')).toBe('#f3f4f6');
  });

  it('reports the exact page when the lowest JPEG quality still exceeds its budget', async () => {
    const budget = Math.floor(CARD_IMAGE_NOTE_MAX_TOTAL_BYTES / 18);
    const error = new CardPublishImageError('too large', {
      code: 'image-too-large-after-compression',
      originalBytes: 3 * 1024 * 1024,
      finalBytes: 2 * 1024 * 1024,
      maxBytes: budget,
    });
    const pending = encodeCardImageNoteImage(png(red), {
      imageCount: 18,
      ordinal: 2,
      encodeJpeg: vi.fn().mockRejectedValue(error),
    });

    await expect(pending).rejects.toMatchObject({
      name: 'CardPublishImageError',
      code: 'image-too-large-after-compression',
      finalBytes: 2 * 1024 * 1024,
      maxBytes: budget,
    });
    await expect(pending).rejects.toThrow(/第 2 张卡片.*单页预算/);
  });

  it('requires explicit current-extension image-note capability and enables the target selector', () => {
    const obsidian = installCardModal();
    const { AppleStyleView } = loadInputModule();
    const view = new AppleStyleView({ view: null }, {
      settings: {
        wechatAccounts: [], defaultAccountId: '', multiPlatformSync: {
          enabled: true, connection: { status: 'connected', capabilities: { xiaohongshuImageNote: true } },
        },
      },
      saveSettings: vi.fn(),
    });
    view.app = { isMobile: false };
    obsidian.Platform = { isMobile: false };
    view.containerEl = createObsidianLikeElement();
    view.previewMode = 'card';
    view.cardPreviewPendingInput = { markdown: '# Title\n\nDescription', sourcePath: 'a.md', sourcePathKey: 'a.md' };
    const session = view.getCardSessions().getSession('a.md');
    view.cardPreviewOutcome = { ok: true, layoutKey: session.currentLayoutKey(), pages: [createObsidianLikeElement()], coverPage: null };
    view.plugin.getWechatSyncBridgeService = () => ({ getActiveClientDescriptor: () => ({ status: 'connected', capabilities: { xiaohongshuImageNote: false } }) });
    expect(view.isCardImageNoteSupported()).toBe(false);
    view.plugin.getWechatSyncBridgeService = () => ({ getActiveClientDescriptor: () => ({ status: 'connected', capabilities: { xiaohongshuImageNote: true } }) });
    expect(view.isCardImageNoteSupported()).toBe(true);
    expect(view.showCardPublishModal()).toBeTruthy();
    const modal = view.cardPublishModal;
    expect(modal.contentEl.querySelector('.wechat-publish-mode-tabs.icard-publish-tabs')).toBeTruthy();
    expect(modal.contentEl.querySelectorAll('.icard-publish-target-tab')).toHaveLength(2);
    expect(control(modal.contentEl, '.icard-publish-target-tab[data-target="wechat"]', HTMLButtonElement).classList.contains('is-active')).toBe(true);
    expect(control(modal.contentEl, '.icard-publish-account', HTMLDivElement).hidden).toBe(false);
    expect(control(modal.contentEl, '.icard-publish-target-hint', HTMLDivElement).hidden).toBe(true);
    expect(control(modal.contentEl, '.icard-publish-target-hint', HTMLDivElement).textContent).toBe('');
    expect(control(modal.contentEl, '.icard-publish-create', HTMLButtonElement).disabled).toBe(true);
    const xhsTab = control(modal.contentEl, '.icard-publish-target-tab[data-target="xiaohongshu"]', HTMLButtonElement);
    xhsTab.click();
    expect(xhsTab.classList.contains('is-active')).toBe(true);
    expect(xhsTab.getAttribute('aria-pressed')).toBe('true');
    expect(control(modal.contentEl, '.icard-publish-account', HTMLDivElement).hidden).toBe(true);
    expect(control(modal.contentEl, '.icard-publish-target-hint', HTMLDivElement).hidden).toBe(true);
    expect(control(modal.contentEl, '.icard-publish-target-hint', HTMLDivElement).textContent).toBe('');
    expect(control(modal.contentEl, '.icard-publish-create', HTMLButtonElement).textContent).toBe('投递小红书图文草稿');
    expect(control(modal.contentEl, '.icard-publish-create', HTMLButtonElement).disabled).toBe(false);

    const wechatTab = control(modal.contentEl, '.icard-publish-target-tab[data-target="wechat"]', HTMLButtonElement);
    view.plugin.getWechatSyncBridgeService = () => ({ getActiveClientDescriptor: () => ({ status: 'connected', capabilities: { xiaohongshuImageNote: false } }) });
    wechatTab.click();
    xhsTab.click();
    expect(modal.contentEl.querySelector('.icard-publish-target-hint-text').textContent)
      .toBe('当前配套浏览器插件版本不支持小红书图文消息，请升级到最新版本。');
    expect(modal.contentEl.querySelector('.icard-publish-target-hint-icon')).toBeTruthy();
    expect(control(modal.contentEl, '.icard-publish-target-hint', HTMLDivElement).hidden).toBe(false);
    expect(control(modal.contentEl, '.icard-publish-create', HTMLButtonElement).disabled).toBe(true);
  });

  it('distinguishes disconnected bridge, Edge store review pending, and normal upgrade hints', async () => {
    const obsidian = installCardModal();
    const { AppleStyleView } = loadInputModule();
    const cjsCrypto = createRequire(import.meta.url)('crypto');
    const verifySpy = vi.spyOn(cjsCrypto, 'verify').mockReturnValue(true);
    try {
      const pendingPayload = {
        productId: 'obsidian-publisher',
        policyVersion: 2,
        issuedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() - 500).toISOString(),
        quota: { mode: 'daily_platform_count', freeLimit: 3 },
        forceUpgradeExtension: false,
        forceUpgradeObsidianPlugin: false,
        proUpgradeUrl: 'https://xiaoweibox.top/obsidian-publisher/pro',
        edgePendingExtensionVersion: '0.4.1',
      };
      const refreshedPayload = {
        ...pendingPayload,
        policyVersion: 3,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      const validLengthSig = Buffer.alloc(64, 1).toString('base64url');
      const requestUrl = vi.fn(async () => ({
        status: 200,
        json: { payload: refreshedPayload, signature: validLengthSig },
        text: JSON.stringify({ payload: refreshedPayload, signature: validLengthSig }),
        headers: {},
      }));
      const view = new AppleStyleView({ view: null }, {
        obsidianApi: /** @type {any} */ ({ requestUrl }),
        settings: {
          wechatAccounts: [], defaultAccountId: '', multiPlatformSync: {
            enabled: false,
            connection: { status: 'disconnected', capabilities: {} },
          },
        },
        saveSettings: vi.fn(async () => ({ success: true })),
      });
      view.app = { isMobile: false };
      obsidian.Platform = { isMobile: false };
      view.containerEl = createObsidianLikeElement();
      view.previewMode = 'card';
      view.cardPreviewPendingInput = { markdown: '# Title\n\nDescription', sourcePath: 'a.md', sourcePathKey: 'a.md' };
      const session = view.getCardSessions().getSession('a.md');
      view.cardPreviewOutcome = { ok: true, layoutKey: session.currentLayoutKey(), pages: [createObsidianLikeElement()], coverPage: null };

      // 1. Disconnected / disabled multi-platform sync
      view.plugin.getWechatSyncBridgeService = () => ({ getActiveClientDescriptor: () => null });
      expect(view.getCardImageNoteHint()).toContain('尚未连接配套浏览器插件');

      // 2. Edge client older than edgePendingExtensionVersion (stale cache triggers refresh)
      view.plugin.settings.multiPlatformSync = {
        enabled: true,
        policyCache: {
          payload: pendingPayload,
          signature: validLengthSig,
          cachedAt: Math.floor(Date.now() / 1000) - 90_000,
        },
      };
      view.plugin.getWechatSyncBridgeService = () => ({
        getActiveClientDescriptor: () => ({
          status: 'connected',
          browserName: 'edge',
          version: '0.4.0',
          capabilities: { xiaohongshuImageNote: false },
        }),
      });
      const controller = view.showCardPublishModal({ target: 'xiaohongshu' });
      expect(controller).toBeTruthy();
      expect(view.cardPublishModal.contentEl.querySelector('.icard-publish-target-hint-text').textContent)
        .toContain('v0.4.1正在 Edge 商店审核中');

      // Async refresh fires because cache expired; wait a microtask turn
      await vi.waitFor(() => {
        expect(requestUrl).toHaveBeenCalledTimes(1);
        expect(view.plugin.saveSettings).toHaveBeenCalled();
      });

      // 3. Once Edge version catches up, fallback to normal upgrade message (not review pending)
      view.plugin.getWechatSyncBridgeService = () => ({
        getActiveClientDescriptor: () => ({
          status: 'connected',
          browserName: 'edge',
          version: '0.4.1',
          capabilities: { xiaohongshuImageNote: false },
        }),
      });
      /** @type {any} */ (controller)?.refreshTargetHint?.();
      expect(view.cardPublishModal.contentEl.querySelector('.icard-publish-target-hint-text').textContent)
        .toBe('当前配套浏览器插件版本不支持小红书图文消息，请升级到最新版本。');
      expect(view.getCardImageNoteHint({ forRetry: true }))
        .toBe('当前配套浏览器插件版本不支持小红书图文消息，请升级到最新版本后重试。');

      // 4. Refreshing from network updates an initially non-pending Edge modal hint immediately
      view.plugin.settings.multiPlatformSync = {
        enabled: true,
        policyCache: null,
      };
      view.plugin.getWechatSyncBridgeService = () => ({
        getActiveClientDescriptor: () => ({
          status: 'connected',
          browserName: 'edge',
          version: '0.4.0',
          capabilities: { xiaohongshuImageNote: false },
        }),
      });
      const controller2 = view.showCardPublishModal({ target: 'xiaohongshu' });
      expect(controller2).toBeTruthy();
      expect(view.cardPublishModal.contentEl.querySelector('.icard-publish-target-hint-text').textContent)
        .toBe('当前配套浏览器插件版本不支持小红书图文消息，请升级到最新版本。');
      await vi.waitFor(() => {
        expect(view.cardPublishModal.contentEl.querySelector('.icard-publish-target-hint-text').textContent)
          .toContain('Edge 商店审核中');
      });
    } finally {
      verifySpy.mockRestore();
    }
  });

  it('keeps the WeChat account selector under its tab and preserves the selected account after switching', () => {
    const obsidian = installCardModal();
    const { AppleStyleView } = loadInputModule();
    const view = new AppleStyleView({ view: null }, {
      settings: {
        wechatAccounts: [
          { id: 'acc-1', name: '账号1', appId: 'wx1', appSecret: 'sec1' },
          { id: 'acc-2', name: '账号2', appId: 'wx2', appSecret: 'sec2' },
        ],
        defaultAccountId: 'acc-1',
        multiPlatformSync: {
          enabled: true, connection: { status: 'connected', capabilities: { xiaohongshuImageNote: true } },
        },
      },
      saveSettings: vi.fn(),
    });
    view.app = { isMobile: false };
    obsidian.Platform = { isMobile: false };
    view.containerEl = createObsidianLikeElement();
    view.previewMode = 'card';
    view.cardPreviewPendingInput = { markdown: '# Title\n\nDescription', sourcePath: 'a.md', sourcePathKey: 'a.md' };
    const session = view.getCardSessions().getSession('a.md');
    view.cardPreviewOutcome = { ok: true, layoutKey: session.currentLayoutKey(), pages: [createObsidianLikeElement()], coverPage: null };
    view.plugin.getWechatSyncBridgeService = () => ({
      getActiveClientDescriptor: () => ({ status: 'connected', capabilities: { xiaohongshuImageNote: true } }),
    });

    view.showCardPublishModal();
    const modal = view.cardPublishModal;
    const accountSection = control(modal.contentEl, '.icard-publish-account', HTMLDivElement);
    const accountSelect = control(accountSection, '.icard-publish-account-select', HTMLSelectElement);
    const xhsTab = control(modal.contentEl, '.icard-publish-target-tab[data-target="xiaohongshu"]', HTMLButtonElement);
    const wechatTab = control(modal.contentEl, '.icard-publish-target-tab[data-target="wechat"]', HTMLButtonElement);

    expect(accountSelect).toBeTruthy();
    expect(accountSection.hidden).toBe(false);
    accountSelect.value = 'acc-2';
    accountSelect.dispatchEvent(new Event('change'));
    xhsTab.click();
    expect(accountSection.hidden).toBe(true);
    wechatTab.click();
    expect(accountSection.hidden).toBe(false);
    expect(accountSelect.value).toBe('acc-2');
  });

  it('keeps WeChat card drafts on mobile but directs Xiaohongshu users to a computer', () => {
    const obsidian = installCardModal();
    const { AppleStyleView } = loadInputModule();
    const view = new AppleStyleView({ view: null }, {
      settings: { wechatAccounts: [{ id: 'wx', name: '账号', appId: 'app', appSecret: 'secret' }], defaultAccountId: 'wx' },
      saveSettings: vi.fn(),
    });
    view.app = { isMobile: true };
    obsidian.Platform = { isMobile: true };
    view.containerEl = createObsidianLikeElement();
    view.previewMode = 'card';
    view.cardPreviewPendingInput = { markdown: '# Mobile card\n\nDescription', sourcePath: 'mobile.md', sourcePathKey: 'mobile.md' };
    const session = view.getCardSessions().getSession('mobile.md');
    view.cardPreviewOutcome = { ok: true, layoutKey: session.currentLayoutKey(), pages: [createObsidianLikeElement()], coverPage: null };
    view.plugin.getWechatSyncBridgeService = () => ({ getActiveClientDescriptor: () => null });

    expect(view.showCardPublishModal()).toBeTruthy();
    const modal = view.cardPublishModal;
    const wechatTab = control(modal.contentEl, '.icard-publish-target-tab[data-target="wechat"]', HTMLButtonElement);
    const xhsTab = control(modal.contentEl, '.icard-publish-target-tab[data-target="xiaohongshu"]', HTMLButtonElement);
    const button = control(modal.contentEl, '.icard-publish-create', HTMLButtonElement);
    expect(button.disabled).toBe(false);
    xhsTab.click();
    expect(control(modal.contentEl, '.icard-publish-target-hint', HTMLDivElement).textContent).toContain('电脑端');
    expect(control(modal.contentEl, '.icard-publish-target-hint', HTMLDivElement).hidden).toBe(false);
    expect(button.disabled).toBe(true);
    wechatTab.click();
    expect(control(modal.contentEl, '.icard-publish-account', HTMLDivElement).hidden).toBe(false);
    expect(control(modal.contentEl, '.icard-publish-target-hint', HTMLDivElement).hidden).toBe(true);
    expect(button.disabled).toBe(false);
  });

  it('shows the computer message when selected and blocks sending on mobile', async () => {
    const obsidian = installCardModal();
    obsidian.Platform = { isMobile: true };
    const { AppleStyleView } = loadInputModule();
    const view = new AppleStyleView({ view: null }, {
      settings: {
        wechatAccounts: [{ id: 'wx', name: '账号', appId: 'app', appSecret: 'secret' }],
        defaultAccountId: 'wx',
        multiPlatformSync: { enabled: false },
      },
      saveSettings: vi.fn(),
    });
    view.app = { isMobile: true };
    view.containerEl = createObsidianLikeElement();
    view.previewMode = 'card';
    view.cardPreviewPendingInput = { markdown: '# Mobile card\n\nDescription', sourcePath: 'mobile.md', sourcePathKey: 'mobile.md' };
    const session = view.getCardSessions().getSession('mobile.md');
    view.cardPreviewOutcome = { ok: true, layoutKey: session.currentLayoutKey(), pages: [createObsidianLikeElement()], coverPage: null };
    view.plugin.getWechatSyncBridgeService = vi.fn(() => { throw new Error('Mobile must not connect to the extension'); });
    expect(view.showCardPublishModal()).toBeTruthy();
    const modal = view.cardPublishModal;
    const wechatTab = control(modal.contentEl, '.icard-publish-target-tab[data-target="wechat"]', HTMLButtonElement);
    const xhsTab = control(modal.contentEl, '.icard-publish-target-tab[data-target="xiaohongshu"]', HTMLButtonElement);
    xhsTab.click();
    expect(control(modal.contentEl, '.icard-publish-target-hint', HTMLDivElement).textContent).toContain('电脑端');
    expect(control(modal.contentEl, '.icard-publish-target-hint', HTMLDivElement).hidden).toBe(false);
    const submit = control(modal.contentEl, '.icard-publish-create', HTMLButtonElement);
    expect(submit.disabled).toBe(true);
    expect(xhsTab.textContent).toContain('需电脑端');
    expect(view.plugin.getWechatSyncBridgeService).not.toHaveBeenCalled();
    wechatTab.click();
    expect(control(modal.contentEl, '.icard-publish-account', HTMLDivElement).hidden).toBe(false);
    expect(control(modal.contentEl, '.icard-publish-target-hint', HTMLDivElement).hidden).toBe(true);
    expect(submit.disabled).toBe(false);
  });

  it('shows the 18-card Xiaohongshu limit, then restores WeChat card selection', () => {
    const obsidian = installCardModal();
    obsidian.Platform = { isMobile: false };
    const { AppleStyleView } = loadInputModule();
    const view = new AppleStyleView({ view: null }, {
      settings: { wechatAccounts: [{ id: 'wx', name: '账号', appId: 'app', appSecret: 'secret' }], defaultAccountId: 'wx' },
      saveSettings: vi.fn(),
    });
    view.app = { isMobile: false };
    view.containerEl = createObsidianLikeElement();
    view.previewMode = 'card';
    const pageIds = Array.from({ length: 20 }, (_, index) => `page-${index + 1}`);
    view.cardPreviewPendingInput = { markdown: '# Many cards\n\nDescription', sourcePath: 'many.md', sourcePathKey: 'many.md' };
    const session = view.getCardSessions().getSession('many.md');
    view.cardPreviewOutcome = { ok: true, layoutKey: session.currentLayoutKey(), pages: pageIds.map(() => createObsidianLikeElement()), coverPage: null };
    view.plugin.settings.multiPlatformSync = { enabled: true, connection: { status: 'connected' } };
    view.plugin.getWechatSyncBridgeService = () => ({ getActiveClientDescriptor: () => ({ status: 'connected', capabilities: { xiaohongshuImageNote: true } }) });
    view.showCardPublishModal();
    const modal = view.cardPublishModal;
    const wechatTab = control(modal.contentEl, '.icard-publish-target-tab[data-target="wechat"]', HTMLButtonElement);
    const xhsTab = control(modal.contentEl, '.icard-publish-target-tab[data-target="xiaohongshu"]', HTMLButtonElement);
    xhsTab.click();
    expect(modal.contentEl.querySelector('.icard-publish-page-count').textContent).toBe('已选 20/18');
    expect(modal.contentEl.querySelector('.icard-publish-page-count').classList.contains('is-error')).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-title .icard-publish-count').textContent).toContain('/20');
    expect(modal.contentEl.querySelector('.icard-publish-content-field .icard-publish-count').textContent).toContain('/1000');
    expect(control(modal.contentEl, '.icard-publish-create', HTMLButtonElement).disabled).toBe(true);
    control(modal.contentEl, '.icard-publish-first-20', HTMLButtonElement).click();
    expect(modal.contentEl.querySelector('.icard-publish-page-count').textContent).toBe('已选 18/18');
    wechatTab.click();
    expect(modal.contentEl.querySelector('.icard-publish-page-count').textContent).toBe('已选 18/20');
  });
});

describe('card image-note action', () => {
  function createActionHarness() {
    const obsidian = installCardModal();
    obsidian.Platform = { isMobile: false };
    const { AppleStyleView } = loadInputModule();
    const view = new AppleStyleView({ view: null }, {
      settings: {
        wechatAccounts: [],
        defaultAccountId: '',
        multiPlatformSync: { enabled: true },
      },
      saveSettings: vi.fn(),
    });
    view.app = { isMobile: false };
    view.plugin.settings.multiPlatformSync = { enabled: true };
    let descriptor = {
      connectionId: 'conn-1',
      status: 'connected',
      capabilities: { xiaohongshuImageNote: true },
    };
    const bridge = {
      getActiveClientDescriptor: vi.fn(() => descriptor),
      enqueueSyncArticle: vi.fn(async () => ({ syncId: 'sync-1', accepted: true })),
    };
    view.plugin.getWechatSyncBridgeService = () => bridge;
    view.blobToBase64 = vi.fn(async blob => blob?.type === 'image/jpeg' ? jpegBase64 : red);
    view.encodeCardImageNotePage = vi.fn(async blob => {
      const encoded = jpeg();
      return {
        blob: encoded,
        originalBytes: Number(blob?.size) || 0,
        finalBytes: encoded.size,
        width: 1,
        height: 1,
        quality: 0.92,
        mimeType: 'image/jpeg',
        optimized: true,
        pageBudget: 10 * 1024 * 1024,
      };
    });
    view.assertCardPublishLayoutCurrent = vi.fn();
    view.runCardPublishBridge = vi.fn(async (_context, options) => {
      for (let index = 0; index < options.pageIds.length; index += 1) {
        await options.onPage({
          pageId: options.pageIds[index],
          ordinal: index + 1,
          blob: png(red),
          bytes: 69,
          width: 1,
          height: 1,
          fingerprint: `hash-${index}`,
          isCover: index === 0,
        });
      }
      return { ok: true, count: options.pageIds.length };
    });
    const context = {
      sourcePath: 'notes/a.md',
      sourcePathKey: 'notes/a.md',
      layoutKey: 'layout-1',
      allPageIds: ['page-1', 'page-2'],
    };
    const attempt = {
      layoutKey: 'layout-1',
      uncertainKey: 'notes/a.md::layout-1',
      status: 'idle',
      modalClosed: false,
      settling: false,
      abortController: null,
    };
    view.cardPublishAttempt = attempt;
    const closeCardPublishModal = vi.fn();
    view.closeCardPublishModal = closeCardPublishModal;
    view.showWechatsyncEnqueueAcceptedModal = vi.fn();
    view.showMultiPlatformQuotaBlockedModal = vi.fn();
    view.showMultiPlatformSyncResultModal = vi.fn();
    view.getWechatsyncTaskSnapshot = vi.fn(async () => null);
    const controller = {
      getValues: vi.fn(),
      getTarget: vi.fn(() => 'xiaohongshu'),
      setState: vi.fn(),
      setSuccess: vi.fn(),
      setUncertain: vi.fn(),
      isBusy: vi.fn(() => false),
      getState: vi.fn(() => 'idle'),
      setProgress: vi.fn(),
      setFailed: vi.fn(),
      setCanceled: vi.fn(),
    };
    return {
      view,
      bridge,
      context,
      attempt,
      controller,
      closeCardPublishModal,
      setDescriptor: (next) => { descriptor = next; },
    };
  }

  /** @param {{ enqueueSyncArticle: boolean, xiaohongshuImageNote?: boolean }} capabilities */
  async function connectInMemoryBridge(view, respond, capabilities = { enqueueSyncArticle: true, xiaohongshuImageNote: true }) {
    class Server extends EventEmitter {
      listen(_options, ready) { ready(); }
      close(done) { done(); }
    }
    const server = new Server();
    const service = createWechatSyncBridgeService({
      token: 'fixture',
      logger: {},
      WebSocketServer: class extends Server {
        constructor() {
          super();
          queueMicrotask(() => server.emit('listening'));
          return server;
        }
      },
      http: { createServer: () => new Server() },
    });
    await service.start();
    const socket = Object.assign(new EventEmitter(), { readyState: 1, send });
    const requests = [];
    function send(raw) {
      const { id, method, params } = JSON.parse(raw);
      if (!method) return;
      requests.push({ method, params });
      const reply = respond(socket);
      if (reply) socket.emit('message', JSON.stringify({ id, ...reply }));
    }
    server.emit('connection', socket);
    socket.emit('message', JSON.stringify({
      type: 'extension_hello', token: 'fixture', extensionInstanceId: 'cards',
      capabilities,
    }));
    view.plugin.getWechatSyncBridgeService = () => service;
    return { service, requests };
  }

  it('serializes ordered duplicate pages and plain text through the real enqueue RPC', async () => {
    const { view, context, attempt, controller, closeCardPublishModal } = createActionHarness();
    const { service, requests } = await connectInMemoryBridge(view, () => ({
      result: { accepted: true, syncId: 'sync-1' },
    }));
    const desc = '纯文本配文 #话题\n第二行 🌿 a-b_c';
    const timeout = vi.spyOn(window, 'setTimeout');
    try {
      await view.startCardPublish({
        target: 'xiaohongshu', title: '卡片标题', content: desc, selectedPageIds: ['page-2', 'page-1'],
      }, controller, context);
      expect(vi.mocked(view.runCardPublishBridge).mock.calls[0][1].pageIds).toEqual(['page-1', 'page-2']);
      expect(view.encodeCardImageNotePage).toHaveBeenCalledTimes(2);
      expect(view.encodeCardImageNotePage).toHaveBeenNthCalledWith(
        1,
        expect.any(Blob),
        expect.objectContaining({
          imageCount: 2,
          ordinal: 1,
          themeId: '',
          signal: expect.any(AbortSignal),
        }),
      );
      expect(requests).toEqual([{
        method: 'enqueueSyncArticle',
        params: {
          platforms: ['xiaohongshu'],
          source: 'obsidian',
          article: {
            publishFormat: 'image_note', title: '卡片标题', desc, cover: 'asset://card-01',
            assets: ['01', '02'].map(number => ({
              id: `card-${number}`, filename: `card-${number}.jpg`, mimeType: 'image/jpeg',
              base64: jpegBase64, size: 4, width: 1, height: 1,
            })),
          },
        },
      }]);
      expect(timeout).toHaveBeenCalledWith(expect.any(Function), 120000);
    } finally {
      timeout.mockRestore();
      await service.stop();
    }
    expect(attempt.status).toBe('accepted');
    expect(attempt.title).toBe('卡片标题');
    expect(closeCardPublishModal).toHaveBeenCalled();
    expect(view.showWechatsyncEnqueueAcceptedModal).toHaveBeenCalledWith(expect.objectContaining({
      syncId: 'sync-1',
      title: '卡片标题',
      platforms: ['xiaohongshu'],
      task: null,
    }));
    expect(controller.setFailed).not.toHaveBeenCalled();
    expect(view.plugin.saveSettings).toHaveBeenCalled();
  });

  it('reports a JPEG encoding failure before enqueueing the task', async () => {
    const { view, bridge, context, attempt, controller, closeCardPublishModal } = createActionHarness();
    view.encodeCardImageNotePage = vi.fn().mockRejectedValue(
      new CardPublishImageError('第 1 张卡片压缩到最低 JPEG 质量后仍超过单页预算'),
    );

    await view.sendCardImageNote(
      { title: '卡片标题', content: '配文' },
      context,
      ['page-1'],
      controller,
      attempt,
    );

    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
    expect(attempt.status).toBe('failed');
    expect(controller.setFailed).toHaveBeenCalledWith(expect.stringContaining('第 1 张卡片'));
    expect(closeCardPublishModal).not.toHaveBeenCalled();
    expect(view.showMultiPlatformSyncResultModal).not.toHaveBeenCalled();
  });

  it.each([
    ['timeout', () => undefined],
    ['disconnect', socket => { socket.emit('close'); }],
    ['missing acceptance', () => ({ result: { syncId: 'unconfirmed' } })],
    ['missing task ID', () => ({ result: { accepted: true } })],
  ])('shows the shared plugin result modal after %s', async (_name, respond) => {
    const { view, context, attempt, controller, closeCardPublishModal } = createActionHarness();
    const { service, requests } = await connectInMemoryBridge(view, respond);
    vi.useFakeTimers();
    try {
      const sent = view.sendCardImageNote({ title: '卡片' }, context, ['page-1'], controller, attempt);
      await vi.advanceTimersByTimeAsync(120000);
      await sent;
      expect(requests).toHaveLength(1);
      expect(attempt.status).toBe('failed');
      expect(closeCardPublishModal).toHaveBeenCalled();
      expect(view.showMultiPlatformSyncResultModal).toHaveBeenCalledWith(expect.objectContaining({
        requestedPlatformIds: ['xiaohongshu'],
        retryLabel: '重新发布',
        onRetry: expect.any(Function),
        fatalError: expect.any(Error),
      }));
      expect(view.showWechatsyncEnqueueAcceptedModal).not.toHaveBeenCalled();
      expect(controller.setFailed).not.toHaveBeenCalled();
      expect(controller.setCanceled).not.toHaveBeenCalled();
      expect(view.plugin.saveSettings).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await service.stop();
    }
  });

  it('shows the quota blocked modal when the browser plugin rejects the image note', async () => {
    const { view, context, attempt, controller, closeCardPublishModal } = createActionHarness();
    const { service, requests } = await connectInMemoryBridge(view, () => ({
      result: { accepted: false, syncId: 'blocked', message: '额度不足' },
    }));
    try {
      await view.sendCardImageNote({ title: '卡片' }, context, ['page-1'], controller, attempt);
      expect(requests).toHaveLength(1);
      expect(attempt.status).toBe('rejected');
      expect(closeCardPublishModal).toHaveBeenCalled();
      expect(view.showMultiPlatformQuotaBlockedModal).toHaveBeenCalledWith(expect.objectContaining({
        requestedPlatformIds: ['xiaohongshu'],
        quotaResult: expect.objectContaining({ accepted: false, message: '额度不足' }),
      }));
      expect(view.showMultiPlatformSyncResultModal).not.toHaveBeenCalled();
      expect(view.showWechatsyncEnqueueAcceptedModal).not.toHaveBeenCalled();
      expect(view.plugin.saveSettings).not.toHaveBeenCalled();
    } finally {
      await service.stop();
    }
  });

  it.each([
    { error: '额度不足' },
    { error: 'Unknown method: enqueueSyncArticle' },
  ])('renders enqueue errors through the shared result modal for %o', async response => {
    const { view, context, attempt, controller, closeCardPublishModal } = createActionHarness();
    const { service, requests } = await connectInMemoryBridge(view, () => response);
    try {
      await view.sendCardImageNote({ title: '卡片' }, context, ['page-1'], controller, attempt);
      expect(requests).toHaveLength(1);
      expect(attempt.status).toBe('failed');
      expect(closeCardPublishModal).toHaveBeenCalled();
      expect(view.showMultiPlatformSyncResultModal).toHaveBeenCalledWith(expect.objectContaining({
        requestedPlatformIds: ['xiaohongshu'],
        retryLabel: '重新发布',
        fatalError: expect.any(Error),
      }));
      expect(view.showWechatsyncEnqueueAcceptedModal).not.toHaveBeenCalled();
      expect(controller.setFailed).not.toHaveBeenCalled();
      expect(view.plugin.saveSettings).not.toHaveBeenCalled();
      const resultOptions = vi.mocked(view.showMultiPlatformSyncResultModal).mock.calls[0][0];
      view.previewMode = 'card';
      const showCardPublishModal = vi.fn();
      view.showCardPublishModal = showCardPublishModal;
      resultOptions?.onRetry?.();
      expect(showCardPublishModal).toHaveBeenCalledWith({ target: 'xiaohongshu' });
    } finally {
      await service.stop();
    }
  });

  it('refuses image notes on old connections and synchronous routes', async () => {
    const { view } = createActionHarness();
    const { service, requests } = await connectInMemoryBridge(view, () => ({}), { enqueueSyncArticle: true });
    const note = /** @type {const} */ ({ platforms: ['xiaohongshu'], publishFormat: 'image_note', title: '卡片' });
    try {
      await expect(service.enqueueSyncArticle(note)).rejects.toThrow('不支持小红书图文');
      await expect(service.sendArticle(note)).rejects.toThrow('异步');
      await expect(service.syncArticle(note)).rejects.toThrow('异步');
      expect(requests).toHaveLength(0);
    } finally {
      await service.stop();
    }
  });

  it('blocks on mobile without touching the browser bridge', async () => {
    const obsidian = getTestHost();
    const { view, context, attempt, controller } = createActionHarness();
    obsidian.Platform = { isMobile: true };
    view.app = { isMobile: true };
    view.plugin.getWechatSyncBridgeService = vi.fn();

    await view.sendCardImageNote(
      { title: '卡片标题', content: '配文' },
      context,
      ['page-1'],
      controller,
      attempt,
    );

    expect(view.plugin.getWechatSyncBridgeService).not.toHaveBeenCalled();
    expect(controller.setFailed).toHaveBeenCalledWith(expect.stringContaining('电脑端'));
    expect(attempt.settling).toBe(false);
  });

  it('refuses to enqueue when the browser connection changes during capture', async () => {
    const { view, bridge, context, attempt, controller, closeCardPublishModal, setDescriptor } = createActionHarness();
    view.runCardPublishBridge = vi.fn(async (_context, options) => {
      await options.onPage({
        pageId: options.pageIds[0],
        ordinal: 1,
        blob: png(red),
        bytes: 69,
        width: 1125,
        height: 1500,
        fingerprint: 'hash',
        isCover: true,
      });
      setDescriptor({
        connectionId: 'conn-2',
        status: 'connected',
        capabilities: { xiaohongshuImageNote: true },
      });
      return { ok: true, count: 1 };
    });

    await view.sendCardImageNote(
      { title: '卡片标题', content: '配文' },
      context,
      ['page-1'],
      controller,
      attempt,
    );

    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
    expect(controller.setFailed).toHaveBeenCalledWith(expect.stringContaining('连接已变更'));
    expect(attempt.status).toBe('failed');
    expect(closeCardPublishModal).not.toHaveBeenCalled();
  });

  it.each(['reject', 'failure result'])('shows the accepted result after a settings write %s', async failure => {
    const { view, context, attempt, controller, closeCardPublishModal } = createActionHarness();
    view.plugin.saveSettings = failure === 'reject'
      ? vi.fn().mockRejectedValue(new Error('disk full'))
      : vi.fn().mockResolvedValue({ success: false });
    const previousNotices = globalThis.__obsidianNoticeRegistry.length;

    await view.sendCardImageNote(
      { title: '卡片标题', content: '配文' },
      context,
      ['page-1'],
      controller,
      attempt,
    );

    expect(attempt.status).toBe('accepted');
    expect(closeCardPublishModal).toHaveBeenCalled();
    expect(view.showWechatsyncEnqueueAcceptedModal).toHaveBeenCalledWith(expect.objectContaining({
      syncId: 'sync-1',
      title: '卡片标题',
      platforms: ['xiaohongshu'],
    }));
    expect(controller.setFailed).not.toHaveBeenCalled();
    expect(globalThis.__obsidianNoticeRegistry.slice(previousNotices)).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining('记录本地最近任务失败') }),
    );
  });
});
