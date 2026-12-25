/*
## 核心功能

验证卡片发布视图流程：专用弹窗默认值、页面局部选择、逐页上传与草稿创建、
uncertain 重开确认、关闭阶段语义、无账号引导，以及发布不污染导出选择。

## 输入

接收 mock Obsidian Modal、mock 微信 API、卡片会话与注入的发布桥接替身。

## 输出

输出自动化断言结果，保护卡片发布入口、状态机与导出隔离。

## 定位

位于 tests/，是 card-publish-action 与 card-publish-content 的集成测试。

## 依赖

关键依赖：Vitest、tests/helpers/input-module.cjs、tests/helpers/obsidian-dom.js。

## 维护规则

- 发布状态机、uncertain 语义或页选择隔离变化时同步更新断言。
- 不调用真实微信 API；WechatAPI 上传/草稿方法全部 mock。
*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { loadInputModule } = require('./helpers/input-module.cjs');
const { createObsidianLikeElement } = require('./helpers/obsidian-dom.js');

function installModalMock(obsidianMock) {
  const opened = [];
  class ModalMock {
    /** @type {(() => void) | undefined} */
    onClose;
    constructor() {
      this.titleEl = createObsidianLikeElement('h2');
      this.contentEl = createObsidianLikeElement('div');
      this.modalEl = createObsidianLikeElement('div');
      opened.push(this);
    }

    open() {
      this.isOpen = true;
    }

    close() {
      this.isOpen = false;
      this.onClose?.();
    }
  }
  obsidianMock.Modal = ModalMock;
  return {
    getLast: () => opened[opened.length - 1],
    opened,
  };
}

function createReadyView(AppleStyleView, overrides = {}) {
  const view = new AppleStyleView({ view: null }, {
    settings: {
      wechatAccounts: [{ id: 'acc-1', name: '账号1', appId: 'wx1', appSecret: 'sec1' }],
      defaultAccountId: 'acc-1',
      proxyUrl: '',
      ...(overrides.settings || {}),
    },
    saveSettings: vi.fn(),
  });
  view.app = { isMobile: false };
  view.containerEl = createObsidianLikeElement();
  view.previewMode = 'card';
  view.cardPreviewPendingInput = {
    markdown: '# 卡片标题\n\n第一段配文。',
    sourcePath: 'notes/a.md',
    sourcePathKey: 'notes/a.md',
  };
  const session = view.getCardSessions().getSession('notes/a.md');
  view.cardPreviewOutcome = {
    ok: true,
    layoutKey: session.currentLayoutKey(),
    pageCount: 2,
    pages: [createObsidianLikeElement(), createObsidianLikeElement()],
    hasCover: false,
    coverPage: null,
  };
  view.runCardPublishBridge = vi.fn(async (_context, options) => {
    for (let index = 0; index < options.pageIds.length; index += 1) {
      const pageId = options.pageIds[index];
      options.onProgress?.({ stage: 'capturing', current: index + 1, total: options.pageIds.length });
      await options.onPage({
        pageId,
        ordinal: index + 1,
        blob: { size: 128, type: 'image/png' },
        bytes: 128,
        width: 1125,
        height: 1500,
        fingerprint: `card::notes/a.md::${_context.layoutKey}::${pageId}::hash`,
        isCover: index === 0,
      });
    }
    return { ok: true, count: options.pageIds.length };
  });
  if (overrides.api) {
    view.createCardPublishApi = vi.fn(() => overrides.api);
  }
  return { view, session };
}

describe('AppleStyleView - Card Publish Flow', () => {
  let AppleStyleView;
  let modalMock;
  let api;

  beforeEach(() => {
    vi.resetModules();
    const obsidianMock = require('obsidian');
    obsidianMock.requestUrl = vi.fn().mockResolvedValue({ json: {}, status: 200 });
    modalMock = installModalMock(obsidianMock);
    AppleStyleView = loadInputModule().AppleStyleView;
    let uploadCounter = 0;
    api = {
      uploadCover: vi.fn(async () => {
        uploadCounter += 1;
        return { media_id: `media-${uploadCounter}` };
      }),
      createImageDraft: vi.fn(async () => ({ media_id: 'draft-card' })),
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens a card-only modal with derived title, content, and pages', () => {
    const { view } = createReadyView(AppleStyleView);
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    expect(modal.titleEl.textContent).toBe('发布卡片');
    expect(modal.modalEl.classList.contains('icard-publish-modal')).toBe(true);
    expect(modal.contentEl.querySelectorAll('.icard-publish-page-row')).toHaveLength(2);
    expect(modal.contentEl.querySelector('.icard-publish-title-input').value).toBe('卡片标题');
    expect(modal.contentEl.querySelector('.icard-publish-content-input').value).toBe('第一段配文。');
    expect(modal.contentEl.querySelector('.icard-publish-title .icard-publish-count').textContent)
      .toBe('4/20');
    expect(modal.contentEl.querySelector('.icard-publish-content-field .icard-publish-count').textContent)
      .toBe('6/1000');
    expect(modal.contentEl.querySelector('.icard-publish-title-input').getAttribute('aria-describedby'))
      .toBe('icard-publish-title-error');
    expect(modal.contentEl.querySelector('.icard-publish-content-input').getAttribute('aria-describedby'))
      .toBe('icard-publish-content-error');
    expect(modal.contentEl.querySelector('.icard-publish-selection-top')).toBeNull();
    expect(modal.contentEl.querySelector('.icard-publish-cover-preview-frame')).toBeNull();
    expect(modal.contentEl.querySelector('.icard-publish-pages .icard-publish-page-list')).not.toBeNull();
    expect(modal.contentEl.querySelector('.icard-publish-page-count').textContent).toBe('已选 2/20');
    expect(modal.contentEl.querySelector('.icard-publish-cover-badge')).toBeNull();
    expect(modal.contentEl.querySelector('.icard-publish-select-all').hidden).toBe(false);
    expect(modal.contentEl.querySelector('.icard-publish-first-20').hidden).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-selection-meta')).toBeNull();
    expect(modal.contentEl.querySelector('.icard-publish-summary')).toBeNull();
    expect(modal.contentEl.querySelector('.icard-publish-cover-meta')).toBeNull();
    expect(modal.contentEl.querySelector('.icard-publish-page-feedback')).toBeNull();
    const footer = modal.contentEl.querySelector('.icard-publish-footer');
    expect(footer).not.toBeNull();
    expect(footer.parentElement).toBe(modal.contentEl);
    expect(footer.classList.contains('wechat-modal-buttons')).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-body .icard-publish-footer')).toBeNull();
  });

  it('shows frontmatter title/content sources and marks edits', () => {
    const { view } = createReadyView(AppleStyleView);
    view.cardPreviewPendingInput.markdown = [
      '---',
      'title: 属性卡片标题',
      'description: 属性卡片配文',
      '---',
      '',
      '# 正文标题',
      '',
      '正文第一段。',
    ].join('\n');
    view.cardPreviewOutcome.cardDoc = null;

    view.showCardPublishModal();

    const modal = modalMock.getLast();
    const titleInput = modal.contentEl.querySelector('.icard-publish-title-input');
    const contentInput = modal.contentEl.querySelector('.icard-publish-content-input');
    const titleSource = modal.contentEl.querySelector('.wechat-autofill-source[data-field="title"]');
    const contentSource = modal.contentEl.querySelector('.wechat-autofill-source[data-field="content"]');
    const help = modal.contentEl.querySelector('.wechat-autofill-help[data-mode="card"]');

    expect(titleInput.value).toBe('属性卡片标题');
    expect(contentInput.value).toBe('属性卡片配文');
    expect(titleSource.textContent).toBe('来自笔记属性 title');
    expect(contentSource.textContent).toBe('来自笔记属性 description');
    expect(help).not.toBeNull();
    expect(help.textContent).toContain('description: 卡片配文');

    titleInput.value = '手动卡片标题';
    titleInput.dispatchEvent(new Event('input'));
    contentInput.value = '手动卡片配文';
    contentInput.dispatchEvent(new Event('input'));
    expect(titleSource.textContent).toBe('已修改');
    expect(contentSource.textContent).toBe('已修改');
  });

  it('keeps an overlong automatic title and blocks publishing until the user shortens it', () => {
    const { view } = createReadyView(AppleStyleView);
    const longTitle = '字'.repeat(25);
    view.cardPreviewPendingInput = {
      ...view.cardPreviewPendingInput,
      markdown: `# ${longTitle}\n\n第一段配文。`,
    };
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    const titleInput = modal.contentEl.querySelector('.icard-publish-title-input');
    const titleError = modal.contentEl.querySelector('.icard-publish-title .icard-publish-field-error');
    const createBtn = modal.contentEl.querySelector('.icard-publish-create');
    expect(titleInput.value).toBe(longTitle);
    expect(titleInput.value.endsWith('…')).toBe(false);
    expect(titleError.textContent).toContain('20');
    expect(titleError.classList.contains('is-a11y-only')).toBe(false);
    expect(createBtn.disabled).toBe(true);

    titleInput.value = '字'.repeat(20);
    titleInput.dispatchEvent(new Event('input'));
    expect(titleError.textContent).toBe('');
    expect(createBtn.disabled).toBe(false);
  });

  it('starts with all pages selected and expresses over-limit only through the count', () => {
    const { view } = createReadyView(AppleStyleView);
    view.cardPreviewOutcome = {
      ...view.cardPreviewOutcome,
      pageCount: 21,
      pages: Array.from({ length: 21 }, () => createObsidianLikeElement()),
    };
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    const pageCount = modal.contentEl.querySelector('.icard-publish-page-count');
    const pageError = modal.contentEl.querySelector('.icard-publish-selection .icard-publish-field-error');
    const createBtn = modal.contentEl.querySelector('.icard-publish-create');
    expect(pageCount.textContent).toBe('已选 21/20');
    expect(pageCount.classList.contains('is-error')).toBe(true);
    expect(pageError.textContent).toContain('20');
    expect(pageError.classList.contains('is-a11y-only')).toBe(false);
    expect(createBtn.disabled).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-select-all').hidden).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-first-20').hidden).toBe(false);

    modal.contentEl.querySelector('[data-page="page-21"]').click();
    expect(pageCount.textContent).toBe('已选 20/20');
    expect(pageCount.classList.contains('is-error')).toBe(false);
    expect(pageError.textContent).toBe('');
    expect(createBtn.disabled).toBe(false);

    modal.contentEl.querySelector('.icard-publish-first-20').click();
    expect(pageCount.textContent).toBe('已选 20/20');
    expect(pageError.textContent).toBe('');
    expect(createBtn.disabled).toBe(false);
  });

  it('uses the shared account select affordance when multiple accounts exist', () => {
    const { view } = createReadyView(AppleStyleView, {
      settings: {
        wechatAccounts: [
          { id: 'acc-1', name: '账号1', appId: 'wx1', appSecret: 'sec1' },
          { id: 'acc-2', name: '账号2', appId: 'wx2', appSecret: 'sec2' },
        ],
      },
    });
    view.showCardPublishModal();

    const select = modalMock.getLast().contentEl.querySelector('.icard-publish-account-select');
    expect(select?.classList.contains('wechat-account-select')).toBe(true);
    expect(select?.classList.contains('icard-publish-account-select')).toBe(true);
    expect(select?.closest('.icard-publish-account')?.querySelector('.icard-publish-label')?.textContent)
      .toBe('账号');
    expect(select?.querySelector('option[value="acc-1"]')?.textContent).toBe('账号1 (默认)');
  });

  it('shows one merged processing progress track', () => {
    const { view } = createReadyView(AppleStyleView);
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    const controller = view.cardPublishController;
    const panel = modal.contentEl.querySelector('.icard-publish-progress-panel');
    const fill = modal.contentEl.querySelector('.icard-publish-progress-bar');

    controller.setProgress({ stage: 'preparing', current: 0, total: 4 });
    expect(panel.classList.contains('is-active')).toBe(true);
    expect(fill.style.width).toBe('0%');
    expect(modal.contentEl.querySelector('[data-stage]')).toBeNull();

    controller.setProgress({ stage: 'capturing', current: 1, total: 4 });
    expect(fill.style.width).toBe('25%');
    expect(modal.contentEl.querySelector('.icard-publish-status').textContent)
      .toBe('正在处理第 1 / 4 张...');

    controller.setProgress({ stage: 'optimizing', current: 1, total: 4 });
    expect(fill.style.width).toBe('25%');
    expect(modal.contentEl.querySelector('.icard-publish-status').textContent)
      .toBe('正在压缩第 1 / 4 张...');

    controller.setProgress({ stage: 'uploading', current: 1, total: 4 });
    expect(fill.style.width).toBe('25%');
    expect(modal.contentEl.querySelector('.icard-publish-status').textContent)
      .toBe('正在上传第 1 / 4 张...');

    controller.setProgress({ stage: 'creatingDraft', current: 4, total: 4 });
    expect(fill.style.width).toBe('100%');
    expect(modal.contentEl.querySelector('.icard-publish-status').textContent).toBe('正在创建草稿...');
  });

  it('uses one processing copy for Xiaohongshu image notes across capture and compression', () => {
    const { view } = createReadyView(AppleStyleView, {
      settings: {
        wechatAccounts: [],
        defaultAccountId: '',
        multiPlatformSync: {
          enabled: true,
          connection: { status: 'connected', capabilities: { xiaohongshuImageNote: true } },
        },
      },
    });
    view.plugin.settings.wechatAccounts = [];
    view.plugin.getWechatSyncBridgeService = () => ({
      getActiveClientDescriptor: () => ({ status: 'connected', capabilities: { xiaohongshuImageNote: true } }),
    });
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    modal.contentEl.querySelector('.icard-publish-target-tab[data-target="xiaohongshu"]').click();
    const controller = view.cardPublishController;
    const status = modal.contentEl.querySelector('.icard-publish-status');

    controller.setProgress({ stage: 'capturing', current: 1, total: 4 });
    expect(status.textContent).toBe('正在处理第 1 / 4 张...');

    controller.setProgress({ stage: 'optimizing', current: 1, total: 4 });
    expect(status.textContent).toBe('正在处理第 1 / 4 张...');

    controller.setProgress({ stage: 'capturing', current: 1, total: 4 });
    expect(status.textContent).toBe('正在处理第 1 / 4 张...');
  });

  it('does not show a cover picker and sends centered cover_info', async () => {
    const { view } = createReadyView(AppleStyleView, { api });
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    expect(modal.contentEl.querySelector('.icard-publish-cover-preview-frame')).toBeNull();
    expect(modal.contentEl.querySelector('.icard-publish-cover-badge')).toBeNull();
    expect(modal.contentEl.querySelector('.icard-publish-cover')).toBeNull();
    expect(modal.contentEl.querySelector('.icard-publish-cover-meta')).toBeNull();

    modal.contentEl.querySelector('.icard-publish-create').click();
    await vi.waitFor(() => {
      expect(api.createImageDraft).toHaveBeenCalledTimes(1);
    });
    expect(api.createImageDraft.mock.calls[0][0].coverInfo).toEqual({
      crop_percent_list: [
        { ratio: '1_1', x1: '0', y1: '0.125', x2: '1', y2: '0.875' },
        { ratio: '16_9', x1: '0', y1: '0.289063', x2: '1', y2: '0.710938' },
        { ratio: '2.35_1', x1: '0', y1: '0.340426', x2: '1', y2: '0.659574' },
      ],
    });
  });

  it('creates a draft from the local publish selection without writing the export session', async () => {
    const { view, session } = createReadyView(AppleStyleView, { api });
    session.setSelection(['page-2']);
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    const controller = view.cardPublishController;
    const previousNotices = globalThis.__obsidianNoticeRegistry.length;
    const pageOne = modal.contentEl.querySelector('[data-page="page-1"]');
    expect(pageOne.classList.contains('is-on')).toBe(false);
    pageOne.click();
    expect(modal.contentEl.querySelector('[data-page="page-1"]').classList.contains('is-on')).toBe(true);

    modal.contentEl.querySelector('.icard-publish-create').click();

    expect(view.cardPublishController.isBusy()).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-title-input').disabled).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-content-input').disabled).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-create').disabled).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-create').textContent).toBe('创建草稿');

    await vi.waitFor(() => {
      expect(api.createImageDraft).toHaveBeenCalledTimes(1);
      expect(modal.isOpen).toBe(false);
      expect(view.cardPublishAttempt?.settling).toBe(false);
    });
    expect(view.runCardPublishBridge).toHaveBeenCalledTimes(1);
    expect(view.runCardPublishBridge.mock.calls[0][1].pageIds).toEqual(['page-1', 'page-2']);
    expect(api.createImageDraft.mock.calls[0][0]).toMatchObject({
      title: '卡片标题',
      content: '第一段配文。',
      imageMediaIds: ['media-1', 'media-2'],
    });
    expect(controller.getState()).toBe('success');
    expect(modal.contentEl.querySelector('.icard-publish-progress-panel').classList.contains('is-visible'))
      .toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-progress-bar').style.width).toBe('100%');
    expect(modal.contentEl.querySelector('.icard-publish-create').textContent).toBe('创建草稿');
    expect(view.cardPublishModal).toBeNull();
    expect(globalThis.__obsidianNoticeRegistry.slice(previousNotices).at(-1)?.message)
      .toContain('已创建微信图片消息草稿');

    // 发布页选择是局部状态：导出会话仍保持进入弹窗前的选择，导出入口继续可用。
    expect(session.getValidSelection().pageIds).toEqual(['page-2']);
    expect(view.getCardPageSelection()).toEqual(['page-2']);
    expect(view.collectCardExportInput({}).ok).toBe(true);
  });

  it('keeps the publish modal open when draft creation fails', async () => {
    const { view } = createReadyView(AppleStyleView, { api });
    api.createImageDraft.mockRejectedValueOnce(new Error('创建草稿失败: invalid content (40001)'));
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    modal.contentEl.querySelector('.icard-publish-create').click();
    await vi.waitFor(() => {
      expect(view.cardPublishController?.getState?.()).toBe('failed');
    });
    expect(modal.isOpen).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-error').classList.contains('is-visible')).toBe(true);
  });

  it('enters uncertain after a lost draft response and requires explicit confirmation on reopen', async () => {
    const { view } = createReadyView(AppleStyleView, { api });
    api.createImageDraft.mockRejectedValueOnce(new Error('socket hang up'));
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    const createBtn = modal.contentEl.querySelector('.icard-publish-create');
    createBtn.click();
    await vi.waitFor(() => {
      expect(view.cardPublishController.getState()).toBe('uncertain');
    });
    expect(view.cardPublishUncertainLayoutKey).toContain('notes/a.md::');
    expect(modal.contentEl.querySelector('.icard-publish-uncertain').classList.contains('is-visible'))
      .toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-progress-panel').classList.contains('is-visible'))
      .toBe(false);
    expect(modal.contentEl.querySelector('.icard-publish-status').textContent).toBe('');
    expect(createBtn.disabled).toBe(true);
    expect(createBtn.textContent).toBe('创建草稿');
    expect(modal.isOpen).toBe(true);

    view.closeCardPublishModal();
    view.showCardPublishModal();
    const reopened = modalMock.getLast();
    const reopenedCreate = reopened.contentEl.querySelector('.icard-publish-create');
    expect(reopened.contentEl.querySelector('.icard-publish-uncertain').classList.contains('is-visible'))
      .toBe(true);
    expect(reopened.contentEl.querySelector('.icard-publish-progress-panel').classList.contains('is-visible'))
      .toBe(false);
    expect(reopenedCreate.disabled).toBe(true);
    expect(api.createImageDraft).toHaveBeenCalledTimes(1);

    const confirm = reopened.contentEl.querySelector('.icard-publish-uncertain-check input');
    confirm.checked = true;
    confirm.dispatchEvent(new Event('change'));
    expect(reopenedCreate.disabled).toBe(false);
    expect(reopenedCreate.textContent).toBe('创建草稿');
    expect(api.createImageDraft).toHaveBeenCalledTimes(1);
  });

  it('aborts capture/upload close but marks creatingDraft close as uncertain', () => {
    const { view } = createReadyView(AppleStyleView);
    view.showCardPublishModal();
    const attempt = view.cardPublishAttempt;
    const abort = vi.fn();
    attempt.abortController = { abort };
    attempt.status = 'uploading';

    view.handleCardPublishModalClose(attempt);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(attempt.status).toBe('canceled');

    const { view: secondView } = createReadyView(AppleStyleView);
    secondView.showCardPublishModal();
    const secondAttempt = secondView.cardPublishAttempt;
    const secondAbort = vi.fn();
    secondAttempt.abortController = { abort: secondAbort };
    secondAttempt.status = 'creatingDraft';

    secondView.handleCardPublishModalClose(secondAttempt);
    expect(secondAbort).not.toHaveBeenCalled();
    expect(secondAttempt.status).toBe('uncertain');
    expect(secondView.cardPublishUncertainLayoutKey).toBe(secondAttempt.uncertainKey);
  });

  it('keeps WeChat selected without an account and allows the Xiaohongshu target', () => {
    const { view } = createReadyView(AppleStyleView, {
      settings: { wechatAccounts: [], defaultAccountId: '' },
    });
    view.plugin.settings.wechatAccounts = [];
    view.promptConfigureWechatAccount = vi.fn();
    view.plugin.settings.multiPlatformSync = {
      enabled: true,
      connection: { status: 'connected', capabilities: { xiaohongshuImageNote: true } },
    };
    view.plugin.getWechatSyncBridgeService = () => ({
      getActiveClientDescriptor: () => ({ status: 'connected', capabilities: { xiaohongshuImageNote: true } }),
    });

    view.showCardPublishModal();

    expect(view.promptConfigureWechatAccount).not.toHaveBeenCalled();
    const modal = modalMock.getLast();
    expect(view.cardPublishModal).toBeDefined();
    const xhsTab = modal.contentEl.querySelector('.icard-publish-target-tab[data-target="xiaohongshu"]');
    expect(xhsTab).toBeTruthy();
    expect(modal.contentEl.querySelector('.icard-publish-create').disabled).toBe(true);
    xhsTab.click();
    expect(modal.contentEl.querySelector('.icard-publish-account').hidden).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-create').disabled).toBe(false);
  });

  it('isolates WeChat uncertain state from Xiaohongshu and populates uncertain copy on reopen', () => {
    const { view } = createReadyView(AppleStyleView, {
      settings: {
        multiPlatformSync: {
          enabled: true,
          connection: { status: 'connected', capabilities: { xiaohongshuImageNote: true } },
        },
      },
    });
    view.plugin.getWechatSyncBridgeService = () => ({
      getActiveClientDescriptor: () => ({ status: 'connected', capabilities: { xiaohongshuImageNote: true } }),
    });
    view.showCardPublishModal();
    const firstAttempt = view.cardPublishAttempt;
    firstAttempt.status = 'creatingDraft';
    view.handleCardPublishModalClose(firstAttempt);

    view.showCardPublishModal();
    const modal = modalMock.getLast();
    const uncertainBox = modal.contentEl.querySelector('.icard-publish-uncertain');
    const uncertainTitle = modal.contentEl.querySelector('.icard-publish-uncertain-title');
    const uncertainDesc = modal.contentEl.querySelector('.icard-publish-uncertain-desc');
    const createBtn = modal.contentEl.querySelector('.icard-publish-create');

    expect(uncertainBox.classList.contains('is-visible')).toBe(true);
    expect(uncertainTitle.textContent).toBe('草稿创建结果不确定');
    expect(uncertainDesc.textContent).toContain('公众号草稿箱');
    expect(createBtn.disabled).toBe(true);

    modal.contentEl.querySelector('.icard-publish-target-tab[data-target="xiaohongshu"]').click();
    expect(uncertainBox.classList.contains('is-visible')).toBe(false);
    expect(createBtn.disabled).toBe(false);

    view.cardPublishController.setFailed('小红书校验失败');
    modal.contentEl.querySelector('.icard-publish-target-tab[data-target="wechat"]').click();
    expect(uncertainBox.classList.contains('is-visible')).toBe(true);
    expect(uncertainTitle.textContent).toBe('草稿创建结果不确定');
    expect(createBtn.disabled).toBe(true);
  });

  it('keeps enqueuing Xiaohongshu close non-aborting and uses target-specific cancel copy', () => {
    const { view } = createReadyView(AppleStyleView);
    view.showCardPublishModal({ target: 'xiaohongshu' });
    const attempt = view.cardPublishAttempt;
    const abort = vi.fn();
    attempt.abortController = { abort };
    attempt.target = 'xiaohongshu';
    attempt.status = 'enqueuing';
    const before = globalThis.__obsidianNoticeRegistry.length;

    view.handleCardPublishModalClose(attempt);
    expect(abort).not.toHaveBeenCalled();
    expect(attempt.status).toBe('enqueuing');
    expect(globalThis.__obsidianNoticeRegistry.slice(before).at(-1)?.message).toContain('小红书图文任务正在发送');

    const { view: cancelView } = createReadyView(AppleStyleView);
    cancelView.showCardPublishModal({ target: 'xiaohongshu' });
    const cancelAttempt = cancelView.cardPublishAttempt;
    const cancelAbort = vi.fn();
    cancelAttempt.abortController = { abort: cancelAbort };
    cancelAttempt.target = 'xiaohongshu';
    cancelAttempt.status = 'capturing';
    const beforeCancel = globalThis.__obsidianNoticeRegistry.length;

    cancelView.handleCardPublishModalClose(cancelAttempt);
    expect(cancelAbort).toHaveBeenCalledTimes(1);
    expect(cancelAttempt.status).toBe('canceled');
    expect(globalThis.__obsidianNoticeRegistry.slice(beforeCancel).at(-1)?.message).toContain('小红书图文投递');
  });

  it('updates toggled card publish page rows in place to preserve button identity', () => {
    const { view } = createReadyView(AppleStyleView);
    view.showCardPublishModal();
    const modal = modalMock.getLast();
    const pageOne = modal.contentEl.querySelector('[data-page="page-1"]');
    expect(pageOne.classList.contains('is-on')).toBe(true);
    pageOne.click();
    expect(modal.contentEl.querySelector('[data-page="page-1"]')).toBe(pageOne);
    expect(pageOne.classList.contains('is-on')).toBe(false);
    expect(pageOne.getAttribute('aria-pressed')).toBe('false');
  });
});
