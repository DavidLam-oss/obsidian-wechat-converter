import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { loadInputModule } from './helpers/input-module.cjs';
import { createObsidianLikeElement } from './helpers/obsidian-dom.js';
import { createWechatSyncBridgeService } from '../services/wechatsync-bridge.js';
import {
  CARD_IMAGE_NOTE_MAX_IMAGES,
  createCardImageNoteAssets,
  validateCardImageNoteInput,
} from '../services/card-image-note.js';

const red = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const blue = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC';
const png = (base64) => new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], { type: 'image/png' });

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
  });

  it('rejects missing pages, over-limit pages, unsupported images and oversized payloads', async () => {
    expect(() => validateCardImageNoteInput({ title: '卡片', desc: '说明', images: [] })).toThrow(/1 至/);
    expect(() => validateCardImageNoteInput({ title: '卡片', desc: '说明', images: Array(CARD_IMAGE_NOTE_MAX_IMAGES + 1).fill({ blob: png(red) }) })).toThrow(/1 至/);
    await expect(createCardImageNoteAssets([{ blob: new Blob(['not an image'], { type: 'text/plain' }) }], { blobToBase64: vi.fn() })).rejects.toThrow(/PNG\/JPEG/);
  });

  it('requires explicit current-extension image-note capability and enables the target selector', () => {
    const obsidian = require('obsidian');
    class Modal {
      constructor() {
        this.titleEl = createObsidianLikeElement('h2');
        this.contentEl = createObsidianLikeElement('div');
        this.modalEl = createObsidianLikeElement('div');
      }
      open() {}
      close() { this.onClose?.(); }
    }
    obsidian.Modal = Modal;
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
    expect(modal.contentEl.querySelector('.icard-publish-target-tab[data-target="wechat"]').classList.contains('is-active')).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-account').hidden).toBe(false);
    expect(modal.contentEl.querySelector('.icard-publish-target-hint').hidden).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-target-hint').textContent).toBe('');
    expect(modal.contentEl.querySelector('.icard-publish-create').disabled).toBe(true);
    const xhsTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="xiaohongshu"]');
    xhsTab.click();
    expect(xhsTab.classList.contains('is-active')).toBe(true);
    expect(xhsTab.getAttribute('aria-pressed')).toBe('true');
    expect(modal.contentEl.querySelector('.icard-publish-account').hidden).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-target-hint').hidden).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-target-hint').textContent).toBe('');
    expect(modal.contentEl.querySelector('.icard-publish-create').textContent).toBe('投递小红书图文草稿');
    expect(modal.contentEl.querySelector('.icard-publish-create').disabled).toBe(false);

    const wechatTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="wechat"]');
    view.plugin.getWechatSyncBridgeService = () => ({ getActiveClientDescriptor: () => ({ status: 'connected', capabilities: { xiaohongshuImageNote: false } }) });
    wechatTab.click();
    xhsTab.click();
    expect(modal.contentEl.querySelector('.icard-publish-target-hint-text').textContent)
      .toBe('当前配套浏览器插件版本不支持小红书图文消息，请升级到最新版本。');
    expect(modal.contentEl.querySelector('.icard-publish-target-hint-icon')).toBeTruthy();
    expect(modal.contentEl.querySelector('.icard-publish-target-hint').hidden).toBe(false);
    expect(modal.contentEl.querySelector('.icard-publish-create').disabled).toBe(true);
  });

  it('keeps the WeChat account selector under its tab and preserves the selected account after switching', () => {
    const obsidian = require('obsidian');
    class Modal {
      constructor() {
        this.titleEl = createObsidianLikeElement('h2');
        this.contentEl = createObsidianLikeElement('div');
        this.modalEl = createObsidianLikeElement('div');
      }
      open() {}
      close() { this.onClose?.(); }
    }
    obsidian.Modal = Modal;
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
    const accountSection = modal.contentEl.querySelector('.icard-publish-account');
    const accountSelect = accountSection.querySelector('.icard-publish-account-select');
    const xhsTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="xiaohongshu"]');
    const wechatTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="wechat"]');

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
    const obsidian = require('obsidian');
    class Modal {
      constructor() {
        this.titleEl = createObsidianLikeElement('h2');
        this.contentEl = createObsidianLikeElement('div');
        this.modalEl = createObsidianLikeElement('div');
      }
      open() {}
      close() { this.onClose?.(); }
    }
    obsidian.Modal = Modal;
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
    const wechatTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="wechat"]');
    const xhsTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="xiaohongshu"]');
    const button = modal.contentEl.querySelector('.icard-publish-create');
    expect(button.disabled).toBe(false);
    xhsTab.click();
    expect(modal.contentEl.querySelector('.icard-publish-target-hint').textContent).toContain('电脑端');
    expect(modal.contentEl.querySelector('.icard-publish-target-hint').hidden).toBe(false);
    expect(button.disabled).toBe(true);
    wechatTab.click();
    expect(modal.contentEl.querySelector('.icard-publish-account').hidden).toBe(false);
    expect(modal.contentEl.querySelector('.icard-publish-target-hint').hidden).toBe(true);
    expect(button.disabled).toBe(false);
  });

  it('blocks only Xiaohongshu while an image-note task is pending, keeping WeChat available', () => {
    const obsidian = require('obsidian');
    class Modal {
      constructor() {
        this.titleEl = createObsidianLikeElement('h2');
        this.contentEl = createObsidianLikeElement('div');
        this.modalEl = createObsidianLikeElement('div');
      }
      open() {}
      close() { this.onClose?.(); }
    }
    obsidian.Modal = Modal;
    obsidian.Platform = { isMobile: false };
    const { AppleStyleView } = loadInputModule();
    const view = new AppleStyleView({ view: null }, {
      settings: {
        wechatAccounts: [{ id: 'wx', name: '账号', appId: 'app', appSecret: 'secret' }],
        defaultAccountId: 'wx',
        multiPlatformSync: { enabled: true },
      },
      saveSettings: vi.fn(),
    });
    view.app = { isMobile: false };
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
    const wechatTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="wechat"]');
    const xhsTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="xiaohongshu"]');
    const button = modal.contentEl.querySelector('.icard-publish-create');
    const checkbox = modal.contentEl.querySelector('.icard-publish-uncertain-check input');
    view.cardPublishController.setProgress({ stage: 'enqueuing' });
    expect(checkbox.disabled).toBe(true);
    view.cardPublishController.setPending('投递结果未知', false);
    expect(modal.contentEl.querySelector('.icard-publish-uncertain-title').textContent).toBe('投递结果待核对');
    expect(checkbox.disabled).toBe(false);
    expect(wechatTab.disabled).toBe(false);
    expect(xhsTab.disabled).toBe(false);

    expect(button.disabled).toBe(false);
    xhsTab.click();
    expect(button.disabled).toBe(true);
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    expect(button.disabled).toBe(false);
    wechatTab.click();
    expect(button.disabled).toBe(false);
  });

  it('shows the computer message when selected and blocks sending on mobile', async () => {
    const obsidian = require('obsidian');
    class Modal {
      constructor() { this.titleEl = createObsidianLikeElement('h2'); this.contentEl = createObsidianLikeElement('div'); this.modalEl = createObsidianLikeElement('div'); }
      open() {}
      close() { this.onClose?.(); }
    }
    obsidian.Modal = Modal;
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
    const wechatTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="wechat"]');
    const xhsTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="xiaohongshu"]');
    xhsTab.click();
    expect(modal.contentEl.querySelector('.icard-publish-target-hint').textContent).toContain('电脑端');
    expect(modal.contentEl.querySelector('.icard-publish-target-hint').hidden).toBe(false);
    const submit = modal.contentEl.querySelector('.icard-publish-create');
    expect(submit.disabled).toBe(true);
    expect(xhsTab.textContent).toContain('需电脑端');
    expect(view.plugin.getWechatSyncBridgeService).not.toHaveBeenCalled();
    wechatTab.click();
    expect(modal.contentEl.querySelector('.icard-publish-account').hidden).toBe(false);
    expect(modal.contentEl.querySelector('.icard-publish-target-hint').hidden).toBe(true);
    expect(submit.disabled).toBe(false);
  });

  it('shows the 18-card Xiaohongshu limit, then restores WeChat card selection', () => {
    const obsidian = require('obsidian');
    class Modal {
      constructor() { this.titleEl = createObsidianLikeElement('h2'); this.contentEl = createObsidianLikeElement('div'); this.modalEl = createObsidianLikeElement('div'); }
      open() {}
      close() { this.onClose?.(); }
    }
    obsidian.Modal = Modal;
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
    const wechatTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="wechat"]');
    const xhsTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="xiaohongshu"]');
    xhsTab.click();
    expect(modal.contentEl.querySelector('.icard-publish-page-count').textContent).toBe('已选 20/18');
    expect(modal.contentEl.querySelector('.icard-publish-page-count').classList.contains('is-error')).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-title .icard-publish-count').textContent).toContain('/20');
    expect(modal.contentEl.querySelector('.icard-publish-content-field .icard-publish-count').textContent).toContain('/1000');
    expect(modal.contentEl.querySelector('.icard-publish-create').disabled).toBe(true);
    modal.contentEl.querySelector('.icard-publish-first-20').click();
    expect(modal.contentEl.querySelector('.icard-publish-page-count').textContent).toBe('已选 18/18');
    wechatTab.click();
    expect(modal.contentEl.querySelector('.icard-publish-page-count').textContent).toBe('已选 18/20');
  });
});

describe('card image-note action', () => {
  function createActionHarness() {
    const obsidian = require('obsidian');
    obsidian.Modal = class {
      constructor() {
        this.titleEl = createObsidianLikeElement('h2');
        this.contentEl = createObsidianLikeElement('div');
        this.modalEl = createObsidianLikeElement('div');
      }
      open() {}
      close() { this.onClose?.(); }
    };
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
    view.blobToBase64 = vi.fn(async () => red);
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
    const controller = {
      setProgress: vi.fn(),
      setPending: vi.fn(),
      setFailed: vi.fn(),
      setCanceled: vi.fn(),
    };
    return {
      view,
      bridge,
      context,
      attempt,
      controller,
      setDescriptor: (next) => { descriptor = next; },
    };
  }

  async function connectInMemoryBridge(view, respond, capabilities = { enqueueSyncArticle: true, xiaohongshuImageNote: true }) {
    class Server extends EventEmitter {
      listen(_options, ready) { ready(); }
      close(done) { done(); }
    }
    const server = new Server();
    const service = createWechatSyncBridgeService({
      token: 'fixture',
      logger: {},
      WebSocketServer: class {
        constructor() {
          queueMicrotask(() => server.emit('listening'));
          return server;
        }
      },
      http: { createServer: () => new Server() },
    });
    await service.start();
    const socket = new EventEmitter();
    const requests = [];
    socket.readyState = 1;
    socket.send = raw => {
      const { id, method, params } = JSON.parse(raw);
      if (!method) return;
      requests.push({ method, params });
      const reply = respond(socket);
      if (reply) socket.emit('message', JSON.stringify({ id, ...reply }));
    };
    server.emit('connection', socket);
    socket.emit('message', JSON.stringify({
      type: 'extension_hello', token: 'fixture', extensionInstanceId: 'cards',
      capabilities,
    }));
    view.plugin.getWechatSyncBridgeService = () => service;
    return { service, requests };
  }

  it('serializes ordered duplicate pages and plain text through the real enqueue RPC', async () => {
    const { view, context, attempt, controller } = createActionHarness();
    const { service, requests } = await connectInMemoryBridge(view, () => ({
      result: { accepted: true, syncId: 'sync-1' },
    }));
    const desc = '纯文本配文 #话题\n第二行 🌿 a-b_c';
    const timeout = vi.spyOn(window, 'setTimeout');
    try {
      await view.startCardPublish({
        target: 'xiaohongshu', title: '卡片标题', content: desc, selectedPageIds: ['page-2', 'page-1'],
      }, controller, context);
      expect(view.runCardPublishBridge.mock.calls[0][1].pageIds).toEqual(['page-1', 'page-2']);
      expect(requests).toEqual([{
        method: 'enqueueSyncArticle',
        params: {
          platforms: ['xiaohongshu'],
          source: 'obsidian',
          article: {
            publishFormat: 'image_note', title: '卡片标题', desc, cover: 'asset://card-01',
            assets: ['01', '02'].map(number => ({
              id: `card-${number}`, filename: `card-${number}.png`, mimeType: 'image/png',
              base64: red, size: 69, width: 1, height: 1,
            })),
          },
        },
      }]);
      expect(timeout).toHaveBeenCalledWith(expect.any(Function), 120000);
    } finally {
      timeout.mockRestore();
      await service.stop();
    }
    expect(attempt.status).toBe('pending');
    expect(attempt.title).toBe('卡片标题');
    expect(controller.setPending).toHaveBeenCalledWith(expect.stringContaining('sync-1'));
    expect(controller.setFailed).not.toHaveBeenCalled();
    expect(view.plugin.saveSettings).toHaveBeenCalled();
  });

  it.each([
    ['timeout', () => undefined],
    ['disconnect', socket => { socket.emit('close'); }],
    ['missing acceptance', () => ({ result: { syncId: 'unconfirmed' } })],
    ['missing task ID', () => ({ result: { accepted: true } })],
  ])('keeps an unconfirmed enqueue pending after %s', async (_name, respond) => {
    const { view, context, attempt, controller } = createActionHarness();
    const { service, requests } = await connectInMemoryBridge(view, respond);
    vi.useFakeTimers();
    try {
      const sent = view.sendCardImageNote({ title: '卡片' }, context, ['page-1'], controller, attempt);
      await vi.advanceTimersByTimeAsync(120000);
      await sent;
      expect(requests).toHaveLength(1);
      expect(attempt.status).toBe('uncertain');
      expect(controller.setPending).toHaveBeenCalledWith(expect.stringContaining('核对'), false);
      expect(controller.setFailed).not.toHaveBeenCalled();
      expect(view.plugin.saveSettings).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await service.stop();
    }
  });

  it.each([
    { result: { accepted: false, syncId: 'blocked', message: '额度不足' } },
    { error: '额度不足' },
    { error: 'Unknown method: enqueueSyncArticle' },
  ])('preserves a definite rejection from the browser plugin', async response => {
    const { view, context, attempt, controller } = createActionHarness();
    const { service, requests } = await connectInMemoryBridge(view, () => response);
    try {
      await view.sendCardImageNote({ title: '卡片' }, context, ['page-1'], controller, attempt);
      expect(requests).toHaveLength(1);
      expect(attempt.status).toBe('failed');
      expect(controller.setFailed).toHaveBeenCalledWith(response.error || response.result.message);
      expect(controller.setPending).not.toHaveBeenCalled();
      expect(view.plugin.saveSettings).not.toHaveBeenCalled();
    } finally {
      await service.stop();
    }
  });

  it('refuses image notes on old connections and synchronous routes', async () => {
    const { view } = createActionHarness();
    const { service, requests } = await connectInMemoryBridge(view, () => ({}), { enqueueSyncArticle: true });
    const note = { platforms: ['xiaohongshu'], publishFormat: 'image_note', title: '卡片' };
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
    const obsidian = require('obsidian');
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
    const { view, bridge, context, attempt, controller, setDescriptor } = createActionHarness();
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
  });

  it.each(['reject', 'failure result'])('keeps the task pending after a settings write %s', async failure => {
    const { view, context, attempt, controller } = createActionHarness();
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

    expect(attempt.status).toBe('pending');
    expect(controller.setPending).toHaveBeenCalled();
    expect(controller.setFailed).not.toHaveBeenCalled();
    expect(globalThis.__obsidianNoticeRegistry.slice(previousNotices)).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining('记录本地最近任务失败') }),
    );
  });
});
