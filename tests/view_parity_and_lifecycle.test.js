/*
## 核心功能

覆盖 AppleStyleView native render + lifecycle 相关行为的 Vitest 测试用例。

## 输入

接收被测模块、mock 的 Obsidian/jsdom 环境、fixture Markdown/HTML 和断言数据。

## 输出

输出自动化断言结果，保护渲染、同步入口、滚动同步、切换文章和关闭清理行为不回归。

## 定位

位于 tests/，是回归测试层；测试应描述用户可见或服务契约行为。

## 依赖

关键依赖：Vitest、项目 mock/helper，以及被测的 AppleStyleView 模块。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 tests 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import { describe, it, expect, vi, afterEach } from 'vitest';

const {
  AppleStyleView,
  createObsidianLikeElement,
  resetViewTestGlobals,
} = require('./helpers/view-test-helpers.js');

describe('AppleStyleView native render + lifecycle', () => {
  afterEach(() => {
    resetViewTestGlobals(vi);
  });

  it('getDisplayText should keep the unified plugin title', () => {
    const view = new AppleStyleView(null, { settings: {} });
    expect(view.getDisplayText()).toBe('Obsidian 发布助手');
  });

  it('onOpen should keep the landing placeholder until a markdown note is clicked', async () => {
    vi.useFakeTimers();
    /** @type {(leaf?: LeafLike) => Promise<void>} */
    let activeLeafHandler = async () => { throw new Error('Leaf handler not registered'); };
    const recentFile = {
      path: 'notes/first-open.md',
      basename: 'first-open',
      extension: 'md',
    };
    const view = new AppleStyleView(null, {
      settings: { usePhoneFrame: false },
    });
    view.containerEl.appendChild(createObsidianLikeElement());
    view.containerEl.appendChild(createObsidianLikeElement());
    view.app = {
      workspace: {
        getActiveViewOfType: vi.fn(() => null),
        getActiveFile: vi.fn(() => recentFile),
        on: vi.fn((eventName, handler) => {
          if (eventName === 'active-leaf-change') activeLeafHandler = handler;
          return { eventName };
        }),
      },
      vault: {
        read: vi.fn(async () => '# first open'),
      },
    };
    view.registerEvent = vi.fn();
    vi.spyOn(view, 'loadDependencies').mockImplementation(async () => {
      view.converter = {};
    });
    vi.spyOn(view, 'createSettingsPanel').mockImplementation((container) => {
      view.docTitleText = createObsidianLikeElement();
      view.docTitleText.textContent = '未选择文档';
      container.appendChild(view.docTitleText);
    });
    vi.spyOn(view, 'renderMarkdownForPreview').mockResolvedValue('<section><p>first open</p></section>');
    vi.spyOn(view, 'registerScrollSync').mockImplementation(() => {});

    await view.onOpen();

    // 打开后保留 Landing 占位页，只做状态识别，不渲染
    expect(view.landingGateActive).toBe(true);
    expect(view.lastActiveFile).toBe(recentFile);
    expect(view.docTitleText.textContent).toBe('first-open');
    expect(view.currentHtml).toBeNull();
    expect(view.previewContainer.querySelector('.apple-placeholder')).toBeTruthy();

    // 不再有打开时的 500ms 自动转换
    await vi.advanceTimersByTimeAsync(500);
    expect(view.currentHtml).toBeNull();
    expect(view.previewContainer.querySelector('.apple-placeholder')).toBeTruthy();

    // 焦点切到非笔记 leaf（如本侧栏）不解除门控：回落链路不触发渲染
    await activeLeafHandler({ view: { getViewType: () => 'apple-style-converter' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(view.landingGateActive).toBe(true);
    expect(view.currentHtml).toBeNull();

    // 布局归位期补发的笔记 leaf 事件（无真实用户交互）同样不解除门控
    await activeLeafHandler({
      view: {
        getViewType: () => 'markdown',
        file: recentFile,
        editor: { getValue: () => '# first open' },
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(view.landingGateActive).toBe(true);
    expect(view.currentHtml).toBeNull();

    // 用户真实交互（点击笔记 = 指针按下）→ 再切到笔记 leaf → 解除门控并渲染
    document.dispatchEvent(new Event('pointerdown'));
    await activeLeafHandler({
      view: {
        getViewType: () => 'markdown',
        file: recentFile,
        editor: { getValue: () => '# first open' },
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => {
      expect(view.currentHtml).toContain('first open');
    });

    expect(view.landingGateActive).toBe(false);
    // leaf 点击路径带编辑器实时内容渲染（sourceOverride），不读 vault 缓存
    expect(view.renderMarkdownForPreview).toHaveBeenCalledWith('# first open', 'notes/first-open.md');
    expect(view.previewContainer.classList.contains('apple-has-content')).toBe(true);
  });

  it('onOpen should unlock landing gate and render when user interacts and note is already active', async () => {
    const recentFile = {
      path: 'notes/active-interact.md',
      basename: 'active-interact',
      extension: 'md',
    };
    const view = new AppleStyleView(null, {
      settings: { usePhoneFrame: false },
    });
    view.containerEl.appendChild(createObsidianLikeElement());
    view.containerEl.appendChild(createObsidianLikeElement());
    view.app = {
      workspace: {
        getActiveViewOfType: vi.fn(() => ({
          file: recentFile,
          editor: { getValue: () => '# active interact' },
          contentEl: createObsidianLikeElement(),
        })),
        getActiveFile: vi.fn(() => recentFile),
        on: vi.fn(() => ({ eventName: 'registered' })),
      },
      vault: {
        read: vi.fn(async () => '# active interact'),
      },
    };
    view.registerEvent = vi.fn();
    view.loadDependencies = vi.fn(async () => {});
    view.converter = Object.assign(view.converter || {}, {
      convert: vi.fn(async (md) => `<p>${md}</p>`),
    });
    view.renderMarkdownForPreview = vi.fn(async (md) => `<p>${md}</p>`);

    await view.onOpen();
    expect(view.landingGateActive).toBe(true);

    // 用户交互触发 pointerdown
    document.dispatchEvent(new Event('pointerdown'));

    expect(view.landingGateActive).toBe(false);
    expect(view.landingGateUserInteracted).toBe(true);
    await vi.waitFor(() => {
      expect(view.currentHtml).toContain('active interact');
    });

    view.onClose();
  });

  it('onOpen should keep the preview shell when a non-core settings control throws', async () => {
    const recentFile = {
      path: 'notes/settings-failure.md',
      basename: 'settings-failure',
      extension: 'md',
    };
    const view = new AppleStyleView(null, {
      settings: { usePhoneFrame: false },
    });
    view.containerEl.appendChild(createObsidianLikeElement());
    view.containerEl.appendChild(createObsidianLikeElement());
    view.app = {
      workspace: {
        getActiveViewOfType: vi.fn(() => null),
        getActiveFile: vi.fn(() => recentFile),
        on: vi.fn(() => ({ eventName: 'registered' })),
      },
      vault: {
        read: vi.fn(async () => '# settings failure'),
      },
    };
    view.registerEvent = vi.fn();
    vi.spyOn(view, 'loadDependencies').mockImplementation(async () => {
      view.converter = {};
    });
    vi.spyOn(view, 'createSettingsPanel').mockImplementation(() => {
      throw new Error('theme API unavailable');
    });

    await view.onOpen();

    expect(view.previewContainer).toBeTruthy();
    expect(view.previewContainer.textContent).toContain('当前面板用于预览微信公众号排版');
    expect(view.docTitleText).toBeNull();
    expect(view.lastActiveFile).toBe(recentFile);
    expect(view.containerEl.children[1].lastElementChild?.classList.contains('apple-preview-wrapper')).toBe(true);
  });

  it('convertCurrent should render native html in silent mode', async () => {
    const view = new AppleStyleView(null, { settings: {} });
    view.previewContainer = createObsidianLikeElement();
    view.app = {
      workspace: {
        getActiveViewOfType: vi.fn(() => ({
          editor: { getValue: () => '# micro sample' },
          file: { path: 'fixtures/micro.md', basename: 'micro' },
        })),
      },
    };

    vi.spyOn(view, 'renderMarkdownForPreview').mockResolvedValue('<section><p>native</p></section>');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await view.convertCurrent(true);

    expect(view.currentHtml).toBe('<section><p>native</p></section>');
    expect(view.previewContainer.classList.contains('apple-has-content')).toBe(true);
    expect(view.previewContainer.innerHTML).toContain('<p>native</p>');
  });

  it('convertCurrent should invalidate stale html on silent render failure', async () => {
    const view = new AppleStyleView(null, { settings: {} });
    view.previewContainer = createObsidianLikeElement();
    view.previewContainer.addClass('apple-has-content');
    view.previewContainer.innerHTML = '<section><p>stale</p></section>';
    view.currentHtml = '<section><p>stale</p></section>';
    view.app = {
      workspace: {
        getActiveViewOfType: vi.fn(() => ({
          editor: { getValue: () => '# micro sample' },
          file: { path: 'fixtures/micro.md', basename: 'micro' },
        })),
      },
    };

    vi.spyOn(view, 'renderMarkdownForPreview').mockRejectedValue(new Error('native boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await view.convertCurrent(true);

    expect(view.currentHtml).toBeNull();
    expect(view.lastRenderError).toBe('native boom');
    expect(view.previewContainer.classList.contains('apple-has-content')).toBe(false);
    expect(view.previewContainer.textContent).toContain('渲染失败');
    expect(view.previewContainer.textContent).toContain('native boom');
  });

  it('onSyncToWechat should stop before sync when render result is unavailable', async () => {
    const view = new AppleStyleView(null, {
      settings: {
        wechatAccounts: [{ id: 'acc-1', name: '账号1', appId: 'wx-1', appSecret: 'sec-1' }],
        defaultAccountId: 'acc-1',
        proxyUrl: '',
      },
    });
    view.currentHtml = null;
    view.lastRenderError = 'native boom';
    view.selectedAccountId = 'acc-1';

    const processAllImagesSpy = vi.spyOn(view, 'processAllImages');

    await view.onSyncToWechat();

    expect(processAllImagesSpy).not.toHaveBeenCalled();
  });

  it('onClose should detach listeners and clear all view-level caches', async () => {
    const view = new AppleStyleView(null, { settings: {} });
    const removeEditorScroll = vi.fn();
    const removePreviewScroll = vi.fn();
    vi.spyOn(console, 'log').mockImplementation(() => {});

    view.activeEditorScroller = createObsidianLikeElement();
    view.activeEditorScroller.removeEventListener = removeEditorScroll;
    view.editorScrollListener = vi.fn();

    view.previewContainer = createObsidianLikeElement();
    view.previewContainer.innerHTML = '<p>preview</p>';
    view.previewContainer.removeEventListener = removePreviewScroll;
    view.previewScrollListener = vi.fn();

    view.articleStates = new Map([['note-a', { coverBase64: 'x', digest: 'd' }]]);
    view.svgUploadCache = new Map([['svg-hash', { url: 'https://wx/svg.png' }]]);
    view.imageUploadCache = new Map([['acc-1::app://img', 'https://wx/img.png']]);
    view.coverUploadCache = new Map([['acc-1::cover::app://cover', { mediaId: 'thumb-1', fingerprint: 'fp' }]]);
    view.mermaidImageCache = new Map([['mermaid-hash', { dataUrl: 'data:image/png;base64,abc' }]]);

    await view.onClose();

    expect(removeEditorScroll).toHaveBeenCalledWith('scroll', view.editorScrollListener);
    expect(removePreviewScroll).toHaveBeenCalledWith('scroll', view.previewScrollListener);
    expect(view.previewContainer.innerHTML).toBe('');
    expect(view.articleStates.size).toBe(0);
    expect(view.svgUploadCache.size).toBe(0);
    expect(view.imageUploadCache.size).toBe(0);
    expect(view.coverUploadCache.size).toBe(0);
    expect(view.mermaidImageCache.size).toBe(0);
  });

  it('registerScrollSync should coalesce rapid preview scroll events into one animation frame', () => {
    let scheduledFrame = () => { throw new Error('No frame scheduled'); };
    const requestAnimationFrame = vi.fn((callback) => {
      scheduledFrame = callback;
      return 7;
    });
    vi.stubGlobal('requestAnimationFrame', requestAnimationFrame);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const view = new AppleStyleView(null, { settings: {} });
    Object.defineProperty(view.containerEl, 'offsetParent', { value: {}, configurable: true });

    const editorScroller = createObsidianLikeElement();
    Object.defineProperties(editorScroller, {
      scrollHeight: { value: 2000, configurable: true },
      clientHeight: { value: 200, configurable: true },
    });
    editorScroller.scrollTop = 0;

    view.previewContainer = createObsidianLikeElement();
    Object.defineProperties(view.previewContainer, {
      scrollHeight: { value: 1000, configurable: true },
      clientHeight: { value: 100, configurable: true },
    });
    view.previewContainer.scrollTop = 0;

    view.registerScrollSync({
      contentEl: Object.assign(document.createElement('div'), { querySelector: vi.fn(() => editorScroller) }),
    });

    view.previewContainer.scrollTop = 180;
    view.previewContainer.dispatchEvent(new Event('scroll'));
    view.previewContainer.scrollTop = 270;
    view.previewContainer.dispatchEvent(new Event('scroll'));

    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(editorScroller.scrollTop).toBe(0);

    scheduledFrame();

    expect(editorScroller.scrollTop).toBe(540);
  });

  it('registerScrollSync should ignore matching programmatic scroll callbacks without blocking later user scrolls', () => {
    const frames = [];
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback) => {
      frames.push(callback);
      return frames.length;
    }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const view = new AppleStyleView(null, { settings: {} });
    Object.defineProperty(view.containerEl, 'offsetParent', { value: {}, configurable: true });

    const editorScroller = createObsidianLikeElement();
    Object.defineProperties(editorScroller, {
      scrollHeight: { value: 2000, configurable: true },
      clientHeight: { value: 200, configurable: true },
    });
    editorScroller.scrollTop = 0;

    view.previewContainer = createObsidianLikeElement();
    Object.defineProperties(view.previewContainer, {
      scrollHeight: { value: 1000, configurable: true },
      clientHeight: { value: 100, configurable: true },
    });
    view.previewContainer.scrollTop = 0;

    view.registerScrollSync({
      contentEl: Object.assign(document.createElement('div'), { querySelector: vi.fn(() => editorScroller) }),
    });

    view.previewContainer.scrollTop = 225;
    view.previewContainer.dispatchEvent(new Event('scroll'));
    frames.shift()();
    expect(editorScroller.scrollTop).toBe(450);

    editorScroller.dispatchEvent(new Event('scroll'));
    editorScroller.dispatchEvent(new Event('scroll'));
    expect(frames).toHaveLength(0);

    editorScroller.scrollTop = 900;
    editorScroller.dispatchEvent(new Event('scroll'));
    expect(frames).toHaveLength(1);
    frames.shift()();

    expect(view.previewContainer.scrollTop).toBe(450);
  });

  it('onResize should not auto-render while the landing gate is active', async () => {
    vi.useFakeTimers();
    const view = new AppleStyleView(null, { settings: {} });
    view.previewContainer = createObsidianLikeElement();
    view.containerEl = createObsidianLikeElement();
    // offsetParent 在 jsdom 是只读 getter，用 defineProperty 模拟「视图可见」
    Object.defineProperty(view.containerEl, 'offsetParent', { value: {} });
    const convertSpy = vi.spyOn(view, 'convertCurrent').mockResolvedValue();

    // 门控期间（占位页展示中）：resize 不触发渲染
    view.landingGateActive = true;
    view.onResize();
    await vi.advanceTimersByTimeAsync(300);
    expect(convertSpy).not.toHaveBeenCalled();

    // 门控解除后：resize 照旧 300ms 防抖渲染
    view.landingGateActive = false;
    view.onResize();
    await vi.advanceTimersByTimeAsync(300);
    expect(convertSpy).toHaveBeenCalledTimes(1);
  });

  it('scheduleActiveLeafRender should debounce and call convertCurrent with loading options', async () => {
    vi.useFakeTimers();
    const view = new AppleStyleView(null, { settings: {} });
    view.app = { workspace: { getActiveViewOfType: vi.fn(() => null) } };
    const convertSpy = vi.spyOn(view, 'convertCurrent').mockResolvedValue();

    view.scheduleActiveLeafRender();
    view.scheduleActiveLeafRender();

    expect(convertSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);

    expect(convertSpy).toHaveBeenCalledTimes(1);
    expect(convertSpy).toHaveBeenCalledWith(true, {
      showLoading: true,
      loadingText: '正在切换文章预览...',
      loadingDelay: 120,
      sourceOverride: null,
    });
    expect(view.activeLeafRenderTimer).toBeNull();
  });

  it('active converter leaf should render the workspace recent Markdown file on first use', async () => {
    vi.useFakeTimers();
    /** @type {(leaf?: LeafLike) => Promise<void>} */
    let activeLeafHandler = async () => { throw new Error('Leaf handler not registered'); };
    const recentFile = {
      path: 'notes/first-use.md',
      basename: 'first-use',
      extension: 'md',
    };
    const view = new AppleStyleView(null, { settings: {} });
    view.previewContainer = createObsidianLikeElement();
    view.converter = {};
    view.app = {
      workspace: {
        getActiveViewOfType: vi.fn(() => null),
        getActiveFile: vi.fn(() => recentFile),
        on: vi.fn((eventName, handler) => {
          if (eventName === 'active-leaf-change') activeLeafHandler = handler;
          return { eventName };
        }),
      },
      vault: {
        read: vi.fn(async () => '# first use'),
      },
    };
    view.registerEvent = vi.fn();
    vi.spyOn(view, 'renderMarkdownForPreview').mockResolvedValue('<section><p>first use</p></section>');

    view.registerActiveFileChange();
    await activeLeafHandler({
      view: { getViewType: () => 'apple-style-converter' },
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => {
      expect(view.currentHtml).toContain('first use');
    });

    expect(view.lastActiveFile).toBe(recentFile);
    expect(view.app.vault.read).toHaveBeenCalledWith(recentFile);
    expect(view.previewContainer.classList.contains('apple-has-content')).toBe(true);
  });

  it('active leaf change should refresh AI panel only after preview render settles', async () => {
    vi.useFakeTimers();
    /** @type {(leaf?: LeafLike) => Promise<void>} */
    let activeLeafHandler = async () => { throw new Error('Leaf handler not registered'); };
    /** @type {() => void} */
    let resolveRender = () => { throw new Error('Render not started'); };
    const activeView = {
      editor: { getValue: () => '# next' },
      file: { path: 'fixtures/next.md', basename: 'next' },
    };
    const view = new AppleStyleView(null, { settings: {} });
    view.previewContainer = createObsidianLikeElement();
    view.converter = {};
    view.aiLayoutOverlay = createObsidianLikeElement();
    view.aiLayoutOverlay.addClass('visible');
    view.app = {
      workspace: {
        getActiveViewOfType: vi.fn(() => activeView),
        on: vi.fn((eventName, handler) => {
          if (eventName === 'active-leaf-change') activeLeafHandler = handler;
          return { eventName };
        }),
      },
    };
    view.registerEvent = vi.fn();
    vi.spyOn(view, 'registerScrollSync').mockImplementation(() => {});
    vi.spyOn(view, 'renderMarkdownForPreview').mockImplementation(() => new Promise((resolve) => {
      resolveRender = () => resolve('<section><p>next</p></section>');
    }));
    const refreshSpy = vi.spyOn(view, 'refreshAiLayoutPanel').mockImplementation(() => {});

    view.registerActiveFileChange();
    await activeLeafHandler();

    expect(view.renderMarkdownForPreview).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(view.renderMarkdownForPreview).toHaveBeenCalledWith('# next', 'fixtures/next.md');
    expect(refreshSpy).not.toHaveBeenCalled();

    resolveRender();
    await vi.waitFor(() => {
      expect(refreshSpy).toHaveBeenCalledTimes(1);
    });
    vi.clearAllTimers();
  });

  it('scheduleSidePaddingPreview should debounce convertCurrent calls', async () => {
    vi.useFakeTimers();
    const view = new AppleStyleView(null, { settings: {} });
    const convertSpy = vi.spyOn(view, 'convertCurrent').mockResolvedValue();

    view.scheduleSidePaddingPreview(120);
    view.scheduleSidePaddingPreview(120);

    expect(convertSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(119);
    expect(convertSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(convertSpy).toHaveBeenCalledTimes(1);
    expect(convertSpy).toHaveBeenCalledWith(true);
    expect(view.sidePaddingPreviewTimer).toBeNull();
  });

  it('convertCurrent should avoid showing loading class when render finishes before loadingDelay', async () => {
    const view = new AppleStyleView(null, { settings: {} });
    view.previewContainer = createObsidianLikeElement();
    view.app = {
      workspace: {
        getActiveViewOfType: vi.fn(() => ({
          editor: { getValue: () => '# fast' },
          file: { path: 'fixtures/fast.md', basename: 'fast' },
        })),
      },
    };

    vi.spyOn(view, 'renderMarkdownForPreview').mockResolvedValue('<section><p>fast</p></section>');
    const setLoadingSpy = vi.spyOn(view, 'setPreviewLoading');

    await view.convertCurrent(true, {
      showLoading: true,
      loadingDelay: 150,
      loadingText: 'testing',
    });

    expect(setLoadingSpy).not.toHaveBeenCalledWith(true, 'testing');
    expect(setLoadingSpy).toHaveBeenCalledWith(false);
    expect(view.loadingVisibilityTimer).toBeNull();
    expect(view.previewContainer.classList.contains('apple-preview-loading')).toBe(false);
  });

  it('convertCurrent should reuse last resolved markdown when no active view is available', async () => {
    const activeView = {
      editor: { getValue: () => '# cached markdown' },
      file: { path: 'fixtures/cached.md', basename: 'cached' },
    };
    const getActiveViewOfType = vi
      .fn()
      .mockReturnValueOnce(activeView)
      .mockReturnValueOnce(null);

    const view = new AppleStyleView(null, { settings: {} });
    view.previewContainer = createObsidianLikeElement();
    view.app = {
      workspace: { getActiveViewOfType },
      vault: { read: vi.fn() },
    };

    const renderSpy = vi
      .spyOn(view, 'renderMarkdownForPreview')
      .mockImplementation(async (markdown) => `<section><p>${markdown}</p></section>`);

    await view.convertCurrent(true);
    await view.convertCurrent(true);

    expect(renderSpy).toHaveBeenNthCalledWith(1, '# cached markdown', 'fixtures/cached.md');
    expect(renderSpy).toHaveBeenNthCalledWith(2, '# cached markdown', 'fixtures/cached.md');
    expect(view.currentHtml).toContain('# cached markdown');
  });

  it('convertCurrent should prefer sourceOverride on note switching path', async () => {
    const getActiveViewOfType = vi.fn(() => null);
    const view = new AppleStyleView(null, { settings: {} });
    view.previewContainer = createObsidianLikeElement();
    view.app = {
      workspace: { getActiveViewOfType },
      vault: { read: vi.fn() },
    };

    const renderSpy = vi
      .spyOn(view, 'renderMarkdownForPreview')
      .mockImplementation(async (markdown) => `<section><p>${markdown}</p></section>`);

    await view.convertCurrent(true, {
      sourceOverride: {
        markdown: '# overridden',
        sourcePath: 'fixtures/override.md',
      },
    });

    expect(renderSpy).toHaveBeenCalledWith('# overridden', 'fixtures/override.md');
    expect(view.app.vault.read).not.toHaveBeenCalled();
    expect(view.currentHtml).toContain('# overridden');
  });

  it('convertCurrent should not expose the new source hash before switched note rendering finishes', async () => {
    const view = new AppleStyleView(null, { settings: {} });
    view.previewContainer = createObsidianLikeElement();
    view.lastResolvedSourcePath = 'fixtures/old.md';
    view.lastResolvedMarkdown = '# old';
    view.lastResolvedSourceHash = String(view.simpleHash('# old'));
    view.app = {
      workspace: {
        getActiveFile: vi.fn(() => ({ path: 'fixtures/new.md', basename: 'new' })),
        getActiveViewOfType: vi.fn(() => null),
      },
    };

    /** @type {() => void} */
    let resolveRender = () => { throw new Error('Render not started'); };
    vi.spyOn(view, 'renderMarkdownForPreview').mockImplementation(() => new Promise((resolve) => {
      resolveRender = () => resolve('<section><p>new</p></section>');
    }));

    const renderPromise = view.convertCurrent(true, {
      sourceOverride: {
        markdown: '# new',
        sourcePath: 'fixtures/new.md',
      },
    });

    const pendingContext = view.getCurrentLayoutContext();
    expect(pendingContext.sourcePath).toBe('fixtures/new.md');
    expect(pendingContext.sourceHash).toBe('');
    expect(pendingContext.isSourcePending).toBe(true);

    resolveRender();
    await renderPromise;

    const settledContext = view.getCurrentLayoutContext();
    expect(settledContext.sourceHash).toBe(String(view.simpleHash('# new')));
    expect(settledContext.isSourcePending).toBe(false);
  });

  it('convertCurrent should skip AI panel refresh when AI UI is inactive', async () => {
    const activeView = {
      editor: { getValue: () => '# 普通预览' },
      file: { path: 'fixtures/plain.md', basename: 'plain' },
    };

    const view = new AppleStyleView(null, {
      settings: {
        ai: {
          enabled: true,
          defaultStylePack: 'tech-green',
          includeImagesInLayout: true,
          requestTimeoutMs: 45000,
          providers: [],
          articleLayoutsByPath: {},
        },
      },
      getArticleLayoutState: vi.fn(() => ({
        sourceHash: '123',
        layoutJson: { blocks: [{ type: 'hero', title: 'AI' }] },
      })),
    });
    view.previewContainer = createObsidianLikeElement();
    view.aiLayoutOverlay = createObsidianLikeElement();
    view.app = {
      workspace: {
        getActiveViewOfType: vi.fn(() => activeView),
      },
    };
    view.aiPreviewApplied = false;
    view.aiLayoutLoading = false;

    const refreshSpy = vi.spyOn(view, 'refreshAiLayoutPanel').mockImplementation(() => {});
    vi.spyOn(view, 'renderMarkdownForPreview').mockResolvedValue('<section><p>plain</p></section>');

    await view.convertCurrent(true);

    expect(refreshSpy).not.toHaveBeenCalled();
    expect(view.plugin.getArticleLayoutState).not.toHaveBeenCalled();
  });

  it('convertCurrent should refresh AI panel when AI panel is visible', async () => {
    const activeView = {
      editor: { getValue: () => '# AI 面板' },
      file: { path: 'fixtures/ai.md', basename: 'ai' },
    };

    const view = new AppleStyleView(null, {
      settings: {
        ai: {
          enabled: true,
          defaultStylePack: 'tech-green',
          includeImagesInLayout: true,
          requestTimeoutMs: 45000,
          providers: [],
          articleLayoutsByPath: {},
        },
      },
      getArticleLayoutState: vi.fn(() => null),
    });
    view.previewContainer = createObsidianLikeElement();
    view.aiLayoutOverlay = createObsidianLikeElement();
    view.aiLayoutOverlay.addClass('visible');
    view.app = {
      workspace: {
        getActiveViewOfType: vi.fn(() => activeView),
      },
    };

    const refreshSpy = vi.spyOn(view, 'refreshAiLayoutPanel').mockImplementation(() => {});
    vi.spyOn(view, 'renderMarkdownForPreview').mockResolvedValue('<section><p>ai</p></section>');

    await view.convertCurrent(true);

    expect(refreshSpy).toHaveBeenCalled();
  });

  it('onClose should clear active leaf/loading/side-padding timers', async () => {
    vi.useFakeTimers();
    const view = new AppleStyleView(null, { settings: {} });
    view.previewContainer = createObsidianLikeElement();
    const convertSpy = vi.spyOn(view, 'convertCurrent').mockResolvedValue();

    view.scheduleActiveLeafRender();
    view.scheduleSidePaddingPreview(120);
    view.loadingVisibilityTimer = window.setTimeout(() => {}, 200);
    view.aiLayoutStaleSuppressTimer = window.setTimeout(() => {}, 200);

    await view.onClose();
    await vi.runAllTimersAsync();

    expect(convertSpy).not.toHaveBeenCalled();
    expect(view.activeLeafRenderTimer).toBeNull();
    expect(view.sidePaddingPreviewTimer).toBeNull();
    expect(view.loadingVisibilityTimer).toBeNull();
    expect(view.aiLayoutStaleSuppressTimer).toBeNull();
  });
});
