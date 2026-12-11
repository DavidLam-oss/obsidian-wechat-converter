/*
## 核心功能

验证卡片发布桥接：一次排版、多页捕获顺序、独立 styleId、逐页回调、
Abort 取消，以及成功/失败/取消三条路径的 DOM、样式与资源释放。

## 输入

接收注入的排版/捕获/资源替身、冻结上下文与 AbortSignal。

## 输出

输出自动化断言结果，保护卡片发布桥接的生命周期边界。

## 定位

位于 tests/，是 views/converter/card-publish-bridge.js 的单元测试。

## 依赖

关键依赖：Vitest、jsdom、tests/helpers/input-module.cjs。

## 维护规则

- 桥接生命周期、styleId 或释放顺序变化时同步更新断言。
- 不运行真实排版/截图；全部依赖通过 deps 注入。
*/

import { describe, expect, it, vi } from 'vitest';
import { createCardPublishBridge } from '../views/converter/card-publish-bridge.js';

const { loadInputModule } = require('./helpers/input-module.cjs');

function createBridgeHarness(options = {}) {
  const pages = [document.createElement('div'), document.createElement('div')];
  const coverPage = document.createElement('div');
  const detach = vi.fn();
  const releasePageStyle = vi.fn();
  const releaseResources = vi.fn();
  const resetSession = vi.fn();
  const resources = {
    hasBlockingFailures: false,
    diagnostics: [],
    release: releaseResources,
  };
  const prepare = vi.fn().mockResolvedValue(resources);
  const waitForFonts = vi.fn().mockResolvedValue(undefined);
  const renderCardPages = vi.fn().mockResolvedValue({
    ok: true,
    pages,
    coverPage,
    hasCover: true,
    detach,
  });
  const capturePage = options.capturePage || vi.fn().mockResolvedValue(
    new Blob(['page'], { type: 'image/png' }),
  );
  const deps = {
    renderCardPages,
    capturePage,
    releasePageStyle,
    createCardDocument: vi.fn(() => ({ blocks: [] })),
    createCardResourceSession: vi.fn(() => ({ reset: resetSession })),
    createCardResourcePool: vi.fn(() => ({ prepare, waitForFonts })),
    appendCoverImageRef: vi.fn((refs) => refs),
    createInlineSnapshotResolver: vi.fn(() => () => null),
    hashBlob: vi.fn(async (blob) => `hash-${blob.size}`),
    getCardTheme: vi.fn(() => ({ id: 'test-theme' })),
    RATIO_PRESETS: { '3:4': { width: 750, height: 1000, heightExact: 1000 } },
    CAPTURE_LIBRARY_IDS: ['test-capture'],
    computeCardPixelSize: vi.fn(() => ({ width: 1125, height: 1500 })),
  };
  const bridge = createCardPublishBridge({ deps, document });
  return {
    bridge,
    deps,
    pages,
    coverPage,
    detach,
    releasePageStyle,
    releaseResources,
    resetSession,
    prepare,
    waitForFonts,
    renderCardPages,
    capturePage,
  };
}

function context(overrides = {}) {
  return {
    markdown: '# 标题',
    sourcePath: 'notes/a.md',
    layoutKey: 'c1k1t1r1',
    settings: {
      themeId: 'test-theme',
      ratioId: '3:4',
      fontSize: 16,
      lineHeight: 1.6,
      pagePadding: 24,
      pageNumberEnabled: true,
      watermarkText: '',
      coverEnabled: false,
    },
    coverFields: null,
    aiDefaults: {},
    ...overrides,
  };
}

describe('card-publish-bridge - lifecycle', () => {
  it('renders once, captures in page order, and releases everything in finally', async () => {
    const harness = createBridgeHarness();
    const seen = [];
    const onProgress = vi.fn();

    const result = await harness.bridge.run(context(), {
      pageIds: ['cover', 'page-1', 'page-2'],
      onProgress,
      onPage: async (item) => {
        seen.push({
          pageId: item.pageId,
          ordinal: item.ordinal,
          bytes: item.bytes,
          fingerprint: item.fingerprint,
          isCover: item.isCover,
          blobType: item.blob.type,
          blobSize: item.blob.size,
        });
      },
    });

    expect(result).toEqual({ ok: true, count: 3 });
    expect(harness.renderCardPages).toHaveBeenCalledTimes(1);
    expect(harness.capturePage).toHaveBeenCalledTimes(3);
    expect(harness.capturePage.mock.calls.map((call) => call[0])).toEqual([
      harness.coverPage,
      harness.pages[0],
      harness.pages[1],
    ]);
    expect(harness.capturePage.mock.calls[0][1]).toMatchObject({
      library: 'test-capture',
      pixelRatio: 3,
    });
    expect(seen).toEqual([
      {
        pageId: 'cover', ordinal: 1, bytes: 4, fingerprint: 'card::notes/a.md::c1k1t1r1::cover::hash-4',
        isCover: true, blobType: 'image/png', blobSize: 4,
      },
      {
        pageId: 'page-1', ordinal: 2, bytes: 4, fingerprint: 'card::notes/a.md::c1k1t1r1::page-1::hash-4',
        isCover: false, blobType: 'image/png', blobSize: 4,
      },
      {
        pageId: 'page-2', ordinal: 3, bytes: 4, fingerprint: 'card::notes/a.md::c1k1t1r1::page-2::hash-4',
        isCover: false, blobType: 'image/png', blobSize: 4,
      },
    ]);
    const renderOptions = harness.renderCardPages.mock.calls[0][1];
    expect(renderOptions.styleId).toMatch(/^icard-theme-style-publish-/);
    expect(renderOptions.styleId).not.toBe('icard-theme-style-export');
    expect(renderOptions.resolveImageSrc).toBeTypeOf('function');
    expect(onProgress).toHaveBeenCalledWith({ stage: 'preparing', current: 0, total: 3 });
    expect(harness.detach).toHaveBeenCalledTimes(1);
    expect(harness.releasePageStyle).toHaveBeenCalledWith(
      document,
      expect.any(Object),
      renderOptions.styleId,
    );
    expect(harness.releaseResources).toHaveBeenCalledTimes(1);
    expect(harness.resetSession).toHaveBeenCalledTimes(1);
  });

  it('stops uploading when a page capture fails and still releases resources', async () => {
    const capturePage = vi.fn()
      .mockResolvedValueOnce(new Blob(['ok'], { type: 'image/png' }))
      .mockRejectedValueOnce(new Error('capture failed'));
    const harness = createBridgeHarness({ capturePage });
    const onPage = vi.fn().mockResolvedValue(undefined);

    await expect(harness.bridge.run(context(), {
      pageIds: ['page-1', 'page-2'],
      onPage,
    })).rejects.toThrow('capture failed');

    expect(onPage).toHaveBeenCalledTimes(1);
    expect(harness.detach).toHaveBeenCalledTimes(1);
    expect(harness.releasePageStyle).toHaveBeenCalledTimes(1);
    expect(harness.releaseResources).toHaveBeenCalledTimes(1);
    expect(harness.resetSession).toHaveBeenCalledTimes(1);
  });

  it('aborts between pages and never continues capture/upload', async () => {
    const controller = new AbortController();
    const harness = createBridgeHarness();
    const onPage = vi.fn(async () => {
      controller.abort();
    });

    await expect(harness.bridge.run(context(), {
      pageIds: ['page-1', 'page-2'],
      signal: controller.signal,
      onPage,
    })).rejects.toMatchObject({ name: 'AbortError' });

    expect(harness.capturePage).toHaveBeenCalledTimes(1);
    expect(onPage).toHaveBeenCalledTimes(1);
    expect(harness.detach).toHaveBeenCalledTimes(1);
    expect(harness.releasePageStyle).toHaveBeenCalledTimes(1);
    expect(harness.releaseResources).toHaveBeenCalledTimes(1);
  });

  it('does not render when the signal is already aborted', async () => {
    const harness = createBridgeHarness();
    const controller = new AbortController();
    controller.abort();

    await expect(harness.bridge.run(context(), {
      pageIds: ['page-1'],
      signal: controller.signal,
      onPage: vi.fn(),
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(harness.renderCardPages).not.toHaveBeenCalled();
    expect(harness.detach).not.toHaveBeenCalled();
  });

  it('rejects empty page selections and missing upload callbacks', async () => {
    const harness = createBridgeHarness();
    await expect(harness.bridge.run(context(), {
      pageIds: [],
      onPage: vi.fn(),
    })).rejects.toThrow('没有选择要发布的卡片页');

    await expect(harness.bridge.run(context(), {
      pageIds: ['page-1'],
    })).rejects.toThrow('缺少逐页上传回调');
  });
});

describe('card-publish-bridge - frozen context', () => {
  it('rejects stale preview versions and freezes a ready card context', () => {
    const AppleStyleView = loadInputModule().AppleStyleView;
    const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
    view.previewMode = 'card';
    view.cardPreviewPendingInput = {
      markdown: '# 标题\n\n正文',
      sourcePath: 'notes/a.md',
      sourcePathKey: 'notes/a.md',
    };
    view.cardPreviewOutcome = {
      ok: true,
      layoutKey: 'stale-key',
      pageCount: 1,
      pages: [document.createElement('div')],
      hasCover: false,
      coverPage: null,
      sourcePath: 'notes/a.md',
    };
    const session = view.getCardSessions().getSession('notes/a.md');
    const key = session.currentLayoutKey();

    expect(view.createCardPublishContext()).toEqual({ ok: false, reason: 'version-changed' });

    view.cardPreviewOutcome.layoutKey = key;
    const created = view.createCardPublishContext();
    expect(created.ok).toBe(true);
    expect(created.context).toMatchObject({
      markdown: '# 标题\n\n正文',
      sourcePath: 'notes/a.md',
      layoutKey: key,
      allPageIds: ['page-1'],
    });

    view.cardPreviewPendingInput.sourcePath = 'notes/b.md';
    expect(() => view.assertCardPublishLayoutCurrent(created.context)).toThrow('当前笔记已切换');
    view.cardPreviewPendingInput.sourcePath = 'notes/a.md';

    session.bumpContent();
    expect(view.createCardPublishContext()).toEqual({ ok: false, reason: 'version-changed' });

    view.cardPreviewOutcome.layoutKey = session.currentLayoutKey();
    view.cardPreviewPendingInput.sourcePath = 'notes/b.md';
    expect(view.createCardPublishContext()).toEqual({ ok: false, reason: 'version-changed' });
  });
});

describe('card-publish-bridge - cover preview', () => {
  it('renders once and captures the requested cover page without re-rendering', async () => {
    const harness = createBridgeHarness();
    const session = await harness.bridge.openPreview(context({
      allPageIds: ['cover', 'page-1', 'page-2'],
    }));

    const cover = await session.capturePage('cover', { pixelRatio: 1 });
    const firstPage = await session.capturePage('page-1', { pixelRatio: 1 });

    expect(harness.renderCardPages).toHaveBeenCalledTimes(1);
    expect(harness.capturePage).toHaveBeenCalledTimes(2);
    expect(harness.capturePage.mock.calls[0][0]).toBe(harness.coverPage);
    expect(harness.capturePage.mock.calls[0][1]).toMatchObject({
      library: 'test-capture',
      pixelRatio: 1,
    });
    expect(harness.capturePage.mock.calls[1][0]).toBe(harness.pages[0]);
    expect(cover).toMatchObject({ pageId: 'cover', width: 1125, height: 1500 });
    expect(firstPage).toMatchObject({ pageId: 'page-1', width: 1125, height: 1500 });

    session.dispose();
    session.dispose();
    expect(harness.detach).toHaveBeenCalledTimes(1);
    expect(harness.releasePageStyle).toHaveBeenCalledTimes(1);
    expect(harness.releaseResources).toHaveBeenCalledTimes(1);
    expect(harness.resetSession).toHaveBeenCalledTimes(1);
  });

  it('rejects captures after the preview session has been disposed', async () => {
    const harness = createBridgeHarness();
    const session = await harness.bridge.openPreview(context({
      allPageIds: ['page-1'],
    }));

    session.dispose();

    await expect(session.capturePage('page-1')).rejects.toThrow('封面预览已释放');
    expect(harness.capturePage).not.toHaveBeenCalled();
  });
});
