/*
## 核心功能

验证 AppleStyleView 卡片模式（第三模式）的接入行为：模式矩阵、操作按钮显隐、
预览状态（空/失败/就绪/移动端）、B01 会话绑定、版本安全源定位、自适应缩放与编辑合并，
以及页选择的会话持有与版本失效回落（缩略图自 2026-09-20 起不挂任何覆盖控件，
挑页改在导出弹窗的「自选页」清单）。

## 输入

接收 mock 的 Obsidian 运行时、注入的排版管线替身与受控 Promise。

## 输出

输出三模式矩阵与卡片预览状态的自动化断言。

## 定位

位于 tests/，保护卡片模式的视图入口、状态隔离与回归边界。

## 依赖

关键依赖：Vitest、tests/helpers/input-module.cjs、tests/helpers/obsidian-dom.js。

## 维护规则

- 模式入口、显隐矩阵或渲染分支变化时同步更新断言。
- 不在测试中运行真实排版管线（runCardLayoutPipeline 注入替身）；管线契约由 A05/A06 套件覆盖。
*/

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { assembleCardCoverPage, RATIO_PRESETS } from '../services/card-render-assembly.js';
import { normalizeCoverFields } from '../services/card-cover-model.js';
import { getCardTheme } from '../services/card-themes.js';

const { loadInputModule } = require('./helpers/input-module.cjs');
const { createObsidianLikeElement } = require('./helpers/obsidian-dom.js');

/** 构造带 classList 的操作按钮替身集合 */
function attachActionButtons(view) {
  const make = () => {
    const el = createObsidianLikeElement();
    el.classList.add('hidden'); // 先置为 hidden，断言 toggle 行为
    el.classList.remove('hidden');
    return el;
  };
  view.aiLayoutBtn = make();
  view.copyBtn = make();
  view.settingsBtn = make();
  view.cardExportBtn = make();
  view.publishBtn = make();
}

describe('AppleStyleView - Card Mode (B02)', () => {
  let AppleStyleView;
  let obsidianMock;

  beforeEach(() => {
    vi.resetModules();
    obsidianMock = require('obsidian');
    obsidianMock.requestUrl = vi.fn().mockResolvedValue({ json: {}, status: 200 });

    const inputModule = loadInputModule();
    AppleStyleView = inputModule.AppleStyleView;
  });

  it('默认仍是 article 模式', () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    expect(view.previewMode).toBe('article');
  });

  it('切换到 card：renderCardPreview 被调用；切回 article 恢复 convertCurrent', () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    view.convertCurrent = vi.fn();
    view.renderStickerPreview = vi.fn();
    view.renderCardPreview = vi.fn();
    view.closeTransientPanels = vi.fn();

    view.switchPreviewMode('card');
    expect(view.previewMode).toBe('card');
    expect(view.renderCardPreview).toHaveBeenCalled();

    view.switchPreviewMode('sticker');
    expect(view.previewMode).toBe('sticker');
    expect(view.renderStickerPreview).toHaveBeenCalled();

    view.switchPreviewMode('article');
    expect(view.previewMode).toBe('article');
    expect(view.convertCurrent).toHaveBeenCalled();
  });

  it('未知模式名不改变当前模式', () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    view.convertCurrent = vi.fn();
    view.switchPreviewMode('bogus');
    expect(view.previewMode).toBe('article');
    expect(view.convertCurrent).not.toHaveBeenCalled();
  });

  it('三模式操作按钮显隐矩阵（集中控制）', () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    attachActionButtons(view);
    view.updateAiToolbarState = vi.fn();

    view.previewMode = 'article';
    view.applyModeActionVisibility();
    expect(view.aiLayoutBtn.classList.contains('hidden')).toBe(false);
    expect(view.copyBtn.classList.contains('hidden')).toBe(false);
    expect(view.settingsBtn.classList.contains('hidden')).toBe(false);
    expect(view.cardExportBtn.classList.contains('hidden')).toBe(true);
    expect(view.publishBtn.classList.contains('hidden')).toBe(false);

    view.previewMode = 'sticker';
    view.applyModeActionVisibility();
    expect(view.aiLayoutBtn.classList.contains('hidden')).toBe(true);
    expect(view.copyBtn.classList.contains('hidden')).toBe(true);
    expect(view.settingsBtn.classList.contains('hidden')).toBe(false);
    expect(view.cardExportBtn.classList.contains('hidden')).toBe(true);
    expect(view.publishBtn.classList.contains('hidden')).toBe(false);

    view.previewMode = 'card';
    view.applyModeActionVisibility();
    expect(view.aiLayoutBtn.classList.contains('hidden')).toBe(true);
    expect(view.copyBtn.classList.contains('hidden')).toBe(true);
    // B03：卡片模式也显示设置入口（打开卡片排版设置浮层），label 随模式切换
    expect(view.settingsBtn.classList.contains('hidden')).toBe(false);
    expect(view.cardExportBtn.classList.contains('hidden')).toBe(false);
    expect(view.publishBtn.classList.contains('hidden')).toBe(false);
    expect(view.publishBtn.getAttribute('aria-label')).toBe('创建微信公众号图片消息草稿');
    expect(view.publishBtn.getAttribute('title')).toBe('发到公众号草稿');
  });

  it('updateAiToolbarState 在 card 模式隐藏 AI 入口', () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    view.aiLayoutBtn = createObsidianLikeElement();
    view.previewMode = 'card';
    view.updateAiToolbarState();
    expect(view.aiLayoutBtn.classList.contains('hidden')).toBe(true);
  });

  it('移动端：卡片模式支持正常进入排版管线', async () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    view.app = { isMobile: true, vault: {} };
    view.previewMode = 'card';
    view.previewContainer = createObsidianLikeElement();
    view.resolveCardMarkdownSource = vi.fn().mockResolvedValue({
      ok: true,
      markdown: '# 标题\n移动端卡片测试',
      sourcePath: 'notes/test.md',
    });
    view.runCardLayoutPipeline = vi.fn().mockResolvedValue({
      ok: true,
      pageCount: 1,
      pages: [createObsidianLikeElement()],
    });

    await view.renderCardPreview();

    expect(view.runCardLayoutPipeline).toHaveBeenCalled();
  });

  it('无文档/空正文：显示空态', async () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    view.previewMode = 'card';
    view.previewContainer = createObsidianLikeElement();
    view.resolveCardMarkdownSource = vi.fn().mockResolvedValue({ ok: false });

    await view.renderCardPreview();
    expect(view.previewContainer.querySelector('.icard-preview-empty-title')?.textContent)
      .toBe('暂无可排版的卡片内容');
  });

  it('就绪态：摘要、省略 chip、缩略页与缩放（管线替身）', async () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    view.previewMode = 'card';
    view.previewContainer = createObsidianLikeElement();
    view.simpleHash = () => 'h1';
    view.resolveCardMarkdownSource = vi.fn().mockResolvedValue({
      ok: true, markdown: '# 标题\n\n正文', sourcePath: 'notes/a.md',
    });
    const pageEl = createObsidianLikeElement();
    view.runCardLayoutPipeline = vi.fn(async (ctx) => ({
      ok: true,
      stale: false,
      pages: [pageEl],
      plan: { ok: true, pages: [{ index: 1, entries: [{ blockId: 'b1' }] }], diagnostics: [] },
      cardDoc: { blocks: [{ id: 'b1', sourceStart: 3 }] },
      resources: { hasBlockingFailures: false },
      diagnostics: [],
      omissionSummary: { total: 1, codeBlock: 1 },
      pageCount: 1,
      layoutKey: ctx.layoutKey,
      sourcePath: 'notes/a.md',
    }));

    await view.renderCardPreview();

    expect(view.runCardLayoutPipeline).toHaveBeenCalledTimes(1);
    const shell = view.previewContainer.querySelector('.icard-preview-shell');
    expect(shell).not.toBeNull();
    expect(view.previewContainer.querySelector('.icard-preview-summary-count')?.textContent).toBe('共 1 页');
    expect(view.previewContainer.querySelector('.icard-preview-chip.is-warning')?.textContent).toBe('1 处内容未进入卡片');
    const item = view.previewContainer.querySelector('.icard-preview-page-item');
    expect(item).not.toBeNull();
    // 缩放只改展示（默认 0.6；逻辑宽 375，750 是 2× 输出像素）
    expect(view.getCardPreviewZoom()).toBeCloseTo(0.6);
    expect(item.style.width).toBe(`${Math.round(375 * 0.6)}px`);
  });

  it('排版失败：落账为失败态并展示诊断信息', async () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    view.previewMode = 'card';
    view.previewContainer = createObsidianLikeElement();
    view.simpleHash = () => 'h1';
    view.resolveCardMarkdownSource = vi.fn().mockResolvedValue({
      ok: true, markdown: '# 标题', sourcePath: 'a.md',
    });
    view.runCardLayoutPipeline = vi.fn(async (ctx) => ({
      ok: false,
      diagnostics: [
        { blockId: '', reason: 'oversized-atomic', message: '布局在 3 轮内未能消除溢出。' },
        { blockId: 'table-1', reason: 'oversized-atomic', message: '单元过大无法在单页内布局（首单元 426px > 页高 416px）。' },
      ],
      pageCount: 0,
      layoutKey: ctx.layoutKey,
    }));

    await view.renderCardPreview();
    expect(view.previewContainer.querySelector('.icard-preview-empty-title')?.textContent).toBe('卡片排版失败');
    expect(view.previewContainer.querySelector('.icard-preview-empty-desc')?.textContent)
      .toBe('布局在 3 轮内未能消除溢出；单元过大无法在单页内布局（首单元 426px > 页高 416px）。');
  });

  it('编辑合并：连续 scheduleCardPreviewUpdate 只在停顿后触发一次渲染', async () => {
    vi.useFakeTimers();
    try {
      const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
      view.previewMode = 'card';
      view.renderCardPreview = vi.fn().mockResolvedValue(undefined);
      view.scheduleCardPreviewUpdate();
      view.scheduleCardPreviewUpdate();
      view.scheduleCardPreviewUpdate();
      await vi.advanceTimersByTimeAsync(299);
      expect(view.renderCardPreview).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      expect(view.renderCardPreview).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('缩放始终自适应：每次渲染按容器宽度重算，无手动控件（2026-09-20 David）', () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    // 无手动缩放方法（控件已整体移除）
    expect(typeof view.setCardPreviewZoom).toBe('undefined');
    expect(typeof view.adjustCardPreviewZoom).toBe('undefined');
    // 侧栏宽 431 → 可用 375 → 375/375 = 100%（钳制上限内）
    view.cardPreviewShell = { clientWidth: 431 };
    view.maybeAutoFitCardPreviewZoom(375);
    expect(view.getCardPreviewZoom()).toBeCloseTo(1);
    // 侧栏变窄 → 每次渲染重算，取不产生横向滚动的最大缩放
    view.cardPreviewShell = { clientWidth: 231 };
    view.maybeAutoFitCardPreviewZoom(375);
    expect(view.getCardPreviewZoom()).toBeCloseTo(175 / 375, 5);
  });

  it('源定位版本安全：结果过期后不跳转编辑器；版本一致才定位', async () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    view.previewMode = 'card';
    view.previewContainer = createObsidianLikeElement();
    view.simpleHash = () => 'h1';
    view.resolveCardMarkdownSource = vi.fn().mockResolvedValue({
      ok: true, markdown: '# 标题', sourcePath: 'a.md',
    });
    view.runCardLayoutPipeline = vi.fn(async (ctx) => ({
      ok: true,
      pages: [createObsidianLikeElement()],
      plan: { ok: true, pages: [{ index: 1, entries: [{ blockId: 'b1' }] }], diagnostics: [] },
      cardDoc: { blocks: [{ id: 'b1', sourceStart: 7 }] },
      resources: { hasBlockingFailures: false },
      diagnostics: [],
      omissionSummary: { total: 0 },
      pageCount: 1,
      layoutKey: ctx.layoutKey,
      sourcePath: 'a.md',
    }));
    const editor = { setCursor: vi.fn(), scrollIntoView: vi.fn() };
    view.app = { workspace: { getActiveViewOfType: vi.fn().mockReturnValue({ editor }) } };

    await view.renderCardPreview();
    view.locateCardPageSource(1);
    expect(editor.setCursor).toHaveBeenCalledWith({ line: 6, ch: 0 });

    // 正文变化 → bump → 结果过期 → 不再跳转
    const session = view.getCardSessions().getSession('a.md');
    session.bumpContent();
    editor.setCursor.mockClear();
    view.locateCardPageSource(1);
    expect(editor.setCursor).not.toHaveBeenCalled();
  });

  it('disposeCardPreview：销毁会话注册表；同路径再取得新身份', async () => {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    view.previewMode = 'card';
    view.simpleHash = () => 'h1';
    view.resolveCardMarkdownSource = vi.fn().mockResolvedValue({ ok: true, markdown: 'x', sourcePath: 'a.md' });
    view.runCardLayoutPipeline = vi.fn(async (ctx) => ({
      ok: true, pages: [], plan: { ok: true, pages: [] }, cardDoc: { blocks: [] },
      resources: null, diagnostics: [], omissionSummary: { total: 0 }, pageCount: 0,
      layoutKey: ctx.layoutKey, sourcePath: 'a.md',
    }));
    view.previewContainer = createObsidianLikeElement();
    await view.renderCardPreview();
    const before = view.getCardSessions().getSession('a.md');
    view.disposeCardPreview();
    expect(view.cardSessionRegistry).toBeNull();
    const after = view.getCardSessions().getSession('a.md');
    expect(after.noteId).not.toBe(before.noteId);
  });
});

describe('AppleStyleView - Card Page Selection (B05)', () => {
  let AppleStyleView;

  beforeEach(() => {
    vi.resetModules();
    const obsidianMock = require('obsidian');
    obsidianMock.requestUrl = vi.fn().mockResolvedValue({ json: {}, status: 200 });

    AppleStyleView = loadInputModule().AppleStyleView;
  });

  /** 两页就绪态视图（排版管线替身，不跑真实排版） */
  function twoPageView() {
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    view.previewMode = 'card';
    view.previewContainer = createObsidianLikeElement();
    view.simpleHash = () => 'h1';
    view.resolveCardMarkdownSource = vi.fn().mockResolvedValue({
      ok: true, markdown: '# 标题\n\n正文', sourcePath: 'notes/a.md',
    });
    view.runCardLayoutPipeline = vi.fn(async (ctx) => ({
      ok: true,
      stale: false,
      pages: [createObsidianLikeElement(), createObsidianLikeElement()],
      plan: { ok: true, pages: [{ index: 1, entries: [{ blockId: 'b1' }] }, { index: 2, entries: [{ blockId: 'b2' }] }], diagnostics: [] },
      cardDoc: { blocks: [{ id: 'b1', sourceStart: 3 }, { id: 'b2', sourceStart: 9 }] },
      resources: { hasBlockingFailures: false },
      diagnostics: [],
      omissionSummary: { total: 0 },
      pageCount: 2,
      layoutKey: ctx.layoutKey,
      sourcePath: 'notes/a.md',
    }));
    return view;
  }

  /** 冒泡点击（模拟真实点击：验证页面本体的源定位不被覆盖控件拦截） */
  function clickBubbling(el) {
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  }

  it('预览缩略图不挂覆盖控件：点击页面本体只做源定位，不改任何选择', async () => {
    const view = twoPageView();
    const editor = { setCursor: vi.fn(), scrollIntoView: vi.fn() };
    view.app = { workspace: { getActiveViewOfType: vi.fn().mockReturnValue({ editor }) } };
    await view.renderCardPreview();

    // 勾选与单张复制都已移出缩略图（2026-09-20）：挑页改在导出弹窗的「自选页」清单
    expect(view.previewContainer.querySelectorAll('.icard-preview-page-check')).toHaveLength(0);
    expect(view.previewContainer.querySelectorAll('.icard-preview-page-copy')).toHaveLength(0);
    expect(view.previewContainer.querySelector('.icard-preview-chip.is-selection')).toBeNull();

    const items = view.previewContainer.querySelectorAll('.icard-preview-page-item');
    expect(items).toHaveLength(2);
    clickBubbling(items[1]);
    expect(editor.setCursor).toHaveBeenCalledWith({ line: 8, ch: 0 });
  });

  it('页选择仍由会话持有：预览不渲染选择态，选择读写照常生效', async () => {
    const view = twoPageView();
    await view.renderCardPreview();
    const session = view.getCardSessions().getSession('notes/a.md');

    // 多选（规范化为页序升序）
    view.applyCardPageSelection(['page-2', 'page-1']);
    expect(view.getCardPageSelection()).toEqual(['page-1', 'page-2']);
    expect(session.getValidSelection()?.pageIds).toEqual(['page-1', 'page-2']);

    // 重绘预览不产生选择类覆盖控件（选择只在导出弹窗里表达）
    await view.renderCardPreview();
    expect(view.previewContainer.querySelectorAll('.icard-preview-page-item.is-selected')).toHaveLength(0);

    // 全部取消 → 会话选择清空（null = 未自选，回落「全部」），不留「空选中」状态
    view.applyCardPageSelection([]);
    expect(view.getCardPageSelection()).toBeNull();
    expect(session.getValidSelection()).toBeNull();
  });

  it('编辑事件到达即标记 stale（§5.6 ≤250ms）：提示即时出现，不等 300ms 合并', async () => {
    vi.useFakeTimers();
    try {
      const view = twoPageView();
      await view.renderCardPreview();
      const session = view.getCardSessions().getSession('notes/a.md');
      expect(session.getPreviewState()).toMatchObject({ state: 'ready', stale: false });

      // 编辑事件：不推进定时器，标记应已即时出现（会话状态 + 摘要条提示）
      view.scheduleCardPreviewUpdate();
      expect(session.getPreviewState()).toMatchObject({ state: 'updating', stale: true });
      const marker = () => view.previewContainer.querySelector('.icard-preview-summary-stale');
      expect(marker()?.textContent).toBe('正文已更新，正在重新排版…');

      // 连续编辑不重复插入提示
      view.scheduleCardPreviewUpdate();
      expect(view.previewContainer.querySelectorAll('.icard-preview-summary-stale')).toHaveLength(1);

      // 合并窗口后排版完成 → 状态回 ready，提示随整树重绘摘除
      await vi.advanceTimersByTimeAsync(310);
      expect(session.getPreviewState()).toMatchObject({ state: 'ready', stale: false });
      expect(marker()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('版本 bump 使页选择失效：回落全部（§5.2 不把旧页号对应新内容）', async () => {
    const view = twoPageView();
    await view.renderCardPreview();
    view.applyCardPageSelection(['page-1']);
    expect(view.getCardPageSelection()).toEqual(['page-1']);

    // 正文变化 → bumpContent → 会话选择自动失效
    const session = view.getCardSessions().getSession('notes/a.md');
    session.bumpContent();
    expect(view.getCardPageSelection()).toBeNull();
  });

  it('拖拽封面文字偏移后保持 layoutKey 同步，发布上下文仍可直接使用', async () => {
    const view = twoPageView();
    const coverPage = assembleCardCoverPage({
      theme: getCardTheme('simple-white'),
      fields: normalizeCoverFields({ title: '封面标题', excerpt: '封面摘要', coverMode: 'none' }),
      size: RATIO_PRESETS['3:4'],
      document,
    });
    const titleEl = /** @type {HTMLElement} */ (coverPage.querySelector('.icard-cover-title'));
    coverPage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 250, right: 200, bottom: 250, x: 0, y: 0, toJSON() {} });
    titleEl.getBoundingClientRect = () => ({ left: 50, top: 100, width: 100, height: 30, right: 150, bottom: 130, x: 50, y: 100, toJSON() {} });

    const basePipeline = view.runCardLayoutPipeline;
    view.runCardLayoutPipeline = vi.fn(async (ctx) => ({
      ...(await basePipeline(ctx)),
      coverPage,
      hasCover: true,
    }));

    await view.renderCardPreview();
    const session = view.getCardSessions().getSession('notes/a.md');
    const keyBefore = session.currentLayoutKey();

    titleEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 80, clientY: 110 }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 85 }));
    window.dispatchEvent(new MouseEvent('mouseup'));

    const keyAfter = session.currentLayoutKey();
    expect(keyAfter).not.toBe(keyBefore);
    expect(view.cardPreviewOutcome.layoutKey).toBe(keyAfter);
    expect(view.cardRenderedLayoutKey).toBe(keyAfter);
    expect(session.getPreviewState()).toMatchObject({ state: 'ready', stale: false, layoutKey: keyAfter });
    expect(view.createCardPublishContext().ok).toBe(true);
  });
});
