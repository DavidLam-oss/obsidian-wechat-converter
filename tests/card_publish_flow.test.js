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
  const coverPreviewDispose = vi.fn();
  view.openCardPublishCoverPreview = vi.fn(async () => ({
    pixelSize: { width: 1125, height: 1500 },
    capturePage: vi.fn(async (pageId) => ({
      pageId,
      blob: { size: 128, type: 'image/png' },
      width: 1125,
      height: 1500,
    })),
    dispose: coverPreviewDispose,
  }));
  view.createCardPublishPreviewUrl = vi.fn(() => 'blob:card-preview');
  view.revokeCardPublishPreviewUrl = vi.fn();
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

  it('opens a card-only modal with derived title, content, pages, and output summary', () => {
    const { view } = createReadyView(AppleStyleView);
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    expect(modal.titleEl.textContent).toBe('发到公众号草稿');
    expect(modal.modalEl.classList.contains('icard-publish-modal')).toBe(true);
    expect(modal.contentEl.querySelectorAll('.icard-publish-page-row')).toHaveLength(2);
    expect(modal.contentEl.querySelector('.icard-publish-title-input').value).toBe('卡片标题');
    expect(modal.contentEl.querySelector('.icard-publish-content-input').value).toBe('第一段配文。');
    const summary = modal.contentEl.querySelector('.icard-publish-summary').textContent;
    expect(summary).toContain('输出 3:4');
    expect(summary).toContain('1125 × 1500');
    expect(summary).toContain('第 1 张（第 1 页）将作为公众号封面');
  });

  it('shows cover crop preview, switches anchor/ratio, and sends cover_info', async () => {
    const { view } = createReadyView(AppleStyleView, { api });
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    await vi.waitFor(() => {
      expect(modal.contentEl.querySelector('.icard-publish-cover-preview-image').classList.contains('is-visible'))
        .toBe(true);
    });
    expect(modal.contentEl.querySelectorAll('.icard-publish-cover-ratio')).toHaveLength(3);
    expect(modal.contentEl.querySelectorAll('.icard-publish-cover-anchor')).toHaveLength(3);
    expect(modal.contentEl.querySelector('[data-anchor="center"]').classList.contains('is-on')).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-cover-ratio[data-ratio="16_9"]').classList.contains('is-on')).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-cover-preview-frame').getAttribute('data-ratio'))
      .toBe('16_9');

    modal.contentEl.querySelector('[data-anchor="top"]').click();
    modal.contentEl.querySelector('.icard-publish-cover-ratio[data-ratio="1_1"]').click();
    expect(view.cardPublishController.getValues().coverCropAnchor).toBe('top');
    expect(modal.contentEl.querySelector('.icard-publish-cover-preview-frame').getAttribute('data-ratio'))
      .toBe('1_1');

    modal.contentEl.querySelector('.icard-publish-create').click();
    await vi.waitFor(() => {
      expect(api.createImageDraft).toHaveBeenCalledTimes(1);
    });
    expect(api.createImageDraft.mock.calls[0][0].coverInfo).toEqual({
      crop_percent_list: [
        { ratio: '1_1', x1: '0', y1: '0', x2: '1', y2: '0.75' },
        { ratio: '16_9', x1: '0', y1: '0', x2: '1', y2: '0.421875' },
        { ratio: '2.35_1', x1: '0', y1: '0', x2: '1', y2: '0.319149' },
      ],
    });
  });

  it('creates a draft from the local publish selection without writing the export session', async () => {
    const { view, session } = createReadyView(AppleStyleView, { api });
    session.setSelection(['page-2']);
    view.showCardPublishModal();

    const modal = modalMock.getLast();
    const pageOne = modal.contentEl.querySelector('[data-page="page-1"]');
    expect(pageOne.classList.contains('is-on')).toBe(false);
    pageOne.click();
    expect(modal.contentEl.querySelector('[data-page="page-1"]').classList.contains('is-on')).toBe(true);

    modal.contentEl.querySelector('.icard-publish-create').click();

    expect(view.cardPublishController.isBusy()).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-title-input').disabled).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-content-input').disabled).toBe(true);
    expect(modal.contentEl.querySelector('.icard-publish-create').disabled).toBe(true);

    await vi.waitFor(() => {
      expect(api.createImageDraft).toHaveBeenCalledTimes(1);
    });
    expect(view.runCardPublishBridge).toHaveBeenCalledTimes(1);
    expect(view.runCardPublishBridge.mock.calls[0][1].pageIds).toEqual(['page-1', 'page-2']);
    expect(api.createImageDraft.mock.calls[0][0]).toMatchObject({
      title: '卡片标题',
      content: '第一段配文。',
      imageMediaIds: ['media-1', 'media-2'],
    });
    expect(view.cardPublishController.getState()).toBe('success');

    // 发布页选择是局部状态：导出会话仍保持进入弹窗前的选择，导出入口继续可用。
    expect(session.getValidSelection().pageIds).toEqual(['page-2']);
    expect(view.getCardPageSelection()).toEqual(['page-2']);
    expect(view.collectCardExportInput({}).ok).toBe(true);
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
    expect(createBtn.disabled).toBe(true);
    expect(createBtn.textContent).toBe('请先确认草稿箱');

    view.closeCardPublishModal();
    view.showCardPublishModal();
    const reopened = modalMock.getLast();
    const reopenedCreate = reopened.contentEl.querySelector('.icard-publish-create');
    expect(reopened.contentEl.querySelector('.icard-publish-uncertain').classList.contains('is-visible'))
      .toBe(true);
    expect(reopenedCreate.disabled).toBe(true);
    expect(api.createImageDraft).toHaveBeenCalledTimes(1);

    const confirm = reopened.contentEl.querySelector('.icard-publish-uncertain-check input');
    confirm.checked = true;
    confirm.dispatchEvent(new Event('change'));
    expect(reopenedCreate.disabled).toBe(false);
    expect(reopenedCreate.textContent).toBe('重新创建草稿');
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

  it('guides to account setup when no WeChat account is configured', () => {
    const { view } = createReadyView(AppleStyleView, {
      settings: { wechatAccounts: [], defaultAccountId: '' },
    });
    view.plugin.settings.wechatAccounts = [];
    view.promptConfigureWechatAccount = vi.fn();

    view.showCardPublishModal();

    expect(view.promptConfigureWechatAccount).toHaveBeenCalledTimes(1);
    expect(view.cardPublishModal).toBeUndefined();
  });
});
