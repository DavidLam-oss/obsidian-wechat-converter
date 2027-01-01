/*
## 核心功能

覆盖 file-menu 统一入口注册、Markdown 过滤、标签页复用、landing gate 解除与报错提示的 Vitest 测试用例。

## 输入

接收模拟的 Obsidian workspace、Menu、Leaf、ConverterView 与文件对象。

## 输出

输出自动化断言结果，保护移动端与桌面端文件菜单入口行为不回归。

## 定位

位于 tests/，是回归测试层；测试应描述用户可见或服务契约行为。

## 依赖

关键依赖：Vitest、`./helpers/input-module.cjs`、`../services/file-menu.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 tests 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import { describe, it, expect, vi, beforeEach } from 'vitest';
const { loadInputModule } = require('./helpers/input-module.cjs');

const { default: AppleStylePlugin } = loadInputModule();
const obsidian = require('obsidian');
const {
  FILE_MENU_TITLE,
  isMarkdownNoteFile,
  openFileInConverter,
  registerFileMenu,
} = require('../services/file-menu.js');

function createMenuHarness() {
  const items = [];
  const menu = {
    addItem(callback) {
      const item = {
        title: '',
        icon: '',
        onClickHandler: null,
        setTitle(value) {
          this.title = value;
          return this;
        },
        setIcon(value) {
          this.icon = value;
          return this;
        },
        onClick(handler) {
          this.onClickHandler = handler;
          return this;
        },
      };
      callback(item);
      items.push(item);
      return menu;
    },
  };
  return { menu, items };
}

function createConverterViewMock(overrides = {}) {
  return {
    activeLeafRenderTimer: null,
    landingPointerArmListener: null,
    landingGateActive: true,
    landingGateUserInteracted: false,
    lastActiveFile: null,
    lastResolvedSourcePath: '',
    markAiLayoutSourceSwitch: vi.fn(),
    updateCurrentDoc: vi.fn(),
    registerScrollSync: vi.fn(),
    convertCurrent: vi.fn(async () => {}),
    ...overrides,
  };
}

describe('file-menu integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    if (globalThis.__obsidianNoticeRegistry) {
      globalThis.__obsidianNoticeRegistry.length = 0;
    }
  });

  it('returns false when plugin or workspace event APIs are unavailable', () => {
    expect(registerFileMenu(null)).toBe(false);
    expect(registerFileMenu({ app: { workspace: {} } })).toBe(false);
    expect(registerFileMenu({ app: { workspace: { on: () => ({}) } } })).toBe(false);
  });

  it('registers a single Markdown-only file-menu entry with title 打开 Obsidian 发布助手', () => {
    const handlers = new Map();
    const eventRef = { id: 'file-menu-ref' };
    const plugin = {
      app: {
        workspace: {
          on: vi.fn((name, cb) => {
            handlers.set(name, cb);
            return eventRef;
          }),
          getActiveFile: vi.fn(() => null),
          getLeaf: vi.fn(() => null),
          getLeavesOfType: vi.fn(() => []),
        },
      },
      registerEvent: vi.fn(),
      openConverter: vi.fn(async () => {}),
    };

    expect(registerFileMenu(plugin)).toBe(true);
    expect(plugin.registerEvent).toHaveBeenCalledTimes(1);
    expect(plugin.registerEvent).toHaveBeenCalledWith(eventRef);
    const handler = handlers.get('file-menu');
    expect(typeof handler).toBe('function');

    // Non-markdown files, missing extensions, and folders should be ignored.
    const pngHarness = createMenuHarness();
    handler(pngHarness.menu, { path: 'assets/demo.png', extension: 'png' });
    expect(pngHarness.items).toHaveLength(0);

    const noExtHarness = createMenuHarness();
    handler(noExtHarness.menu, { path: 'README', extension: '' });
    expect(noExtHarness.items).toHaveLength(0);

    const folderHarness = createMenuHarness();
    handler(folderHarness.menu, { path: 'notes', children: [] });
    expect(folderHarness.items).toHaveLength(0);

    // Markdown file receives exactly one entry with expected label and icon.
    const mdHarness = createMenuHarness();
    handler(mdHarness.menu, { path: 'notes/demo.md', extension: 'md' });
    expect(mdHarness.items).toHaveLength(1);
    expect(mdHarness.items[0].title).toBe(FILE_MENU_TITLE);
    expect(FILE_MENU_TITLE).toBe('打开 Obsidian 发布助手');
    expect(mdHarness.items[0].icon).toBe('wand');
  });

  it('invokes openConverter from onClickHandler and surfaces a Notice on failure', async () => {
    const handlers = new Map();
    const openConverter = vi.fn(async () => {});
    const plugin = {
      app: {
        workspace: {
          on: vi.fn((name, cb) => {
            handlers.set(name, cb);
            return { name };
          }),
          getActiveFile: () => ({ path: 'notes/demo.md', extension: 'md' }),
          getLeaf: () => null,
          getLeavesOfType: () => [],
        },
      },
      registerEvent: vi.fn(),
      openConverter,
      getConverterView: () => createConverterViewMock(),
    };

    registerFileMenu(plugin);
    const harness = createMenuHarness();
    handlers.get('file-menu')(harness.menu, { path: 'notes/demo.md', extension: 'md' });
    harness.items[0].onClickHandler();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(openConverter).toHaveBeenCalledTimes(1);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    openConverter.mockRejectedValueOnce(new Error('boom'));
    harness.items[0].onClickHandler();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warnSpy).toHaveBeenCalled();
    expect(globalThis.__obsidianNoticeRegistry.length).toBeGreaterThan(0);
    warnSpy.mockRestore();
  });

  it('respects TFile instanceof checks and restores mock cleanly', () => {
    const hadOwnTFile = Object.prototype.hasOwnProperty.call(obsidian, 'TFile');
    const originalTFile = obsidian.TFile;
    class FakeTFile {
      /** @param {string} path @param {string} extension */
      constructor(path, extension) {
        this.path = path;
        this.extension = extension;
      }
    }
    Object.assign(obsidian, { TFile: FakeTFile });
    try {
      expect(isMarkdownNoteFile(new FakeTFile('a.md', 'MD'))).toBe(true);
      expect(isMarkdownNoteFile(new FakeTFile('a.pdf', 'pdf'))).toBe(false);
      expect(isMarkdownNoteFile({ path: 'spoof.md', extension: 'md' })).toBe(false);
    } finally {
      if (hadOwnTFile) {
        Object.assign(obsidian, { TFile: originalTFile });
      } else {
        delete /** @type {Record<string, unknown>} */ (obsidian).TFile;
      }
    }
  });

  it('disarms landing gate, cancels stale timer, and renders active unsaved buffer directly', async () => {
    const targetFile = { path: 'notes/current.md', extension: 'md' };
    const armListener = vi.fn();
    document.addEventListener('pointerdown', armListener, true);
    document.addEventListener('keydown', armListener, true);

    const pendingTimer = window.setTimeout(() => {}, 10000);
    const activeView = {
      file: targetFile,
      editor: { getValue: () => '# Unsaved Heading' },
      getViewType: () => 'markdown',
    };
    const converterView = createConverterViewMock({
      activeLeafRenderTimer: pendingTimer,
      landingPointerArmListener: armListener,
      lastResolvedSourcePath: 'notes/previous.md',
    });
    const openFile = vi.fn(async () => {});
    const plugin = {
      app: {
        workspace: {
          getActiveFile: () => targetFile,
          getLeaf: () => ({ view: activeView, openFile }),
          getLeavesOfType: () => [{ view: activeView, openFile }],
        },
      },
      openConverter: vi.fn(async () => {}),
      getConverterView: () => converterView,
    };

    try {
      await openFileInConverter(plugin, targetFile);
      expect(openFile).not.toHaveBeenCalled();
      expect(plugin.openConverter).toHaveBeenCalledTimes(1);
      expect(converterView.activeLeafRenderTimer).toBeNull();
      expect(converterView.landingPointerArmListener).toBeNull();
      expect(converterView.landingGateActive).toBe(false);
      expect(converterView.landingGateUserInteracted).toBe(true);
      expect(converterView.markAiLayoutSourceSwitch).toHaveBeenCalledWith('notes/current.md');
      expect(converterView.updateCurrentDoc).toHaveBeenCalledTimes(1);
      expect(converterView.registerScrollSync).toHaveBeenCalledWith(activeView);
      expect(converterView.convertCurrent).toHaveBeenCalledWith(true, expect.objectContaining({
        sourceOverride: { markdown: '# Unsaved Heading', sourcePath: 'notes/current.md' },
        activeViewOverride: activeView,
      }));
    } finally {
      window.clearTimeout(pendingTimer);
      document.removeEventListener('pointerdown', armListener, true);
      document.removeEventListener('keydown', armListener, true);
    }
  });

  it('reuses an already-open background Markdown tab without navigating the active note', async () => {
    const targetFile = { path: 'notes/other.md', extension: 'md' };
    const activeLeaf = {
      view: { file: { path: 'notes/current.md' }, getViewType: () => 'markdown' },
      openFile: vi.fn(async () => {}),
    };
    const otherView = {
      file: targetFile,
      editor: { getValue: () => '# Background Draft' },
      getViewType: () => 'markdown',
    };
    const otherLeaf = {
      view: otherView,
      openFile: vi.fn(async () => {}),
    };
    const setActiveLeaf = vi.fn();
    const converterView = createConverterViewMock();
    const plugin = {
      app: {
        workspace: {
          getActiveFile: () => ({ path: 'notes/current.md', extension: 'md' }),
          getLeaf: vi.fn(() => activeLeaf),
          getLeavesOfType: vi.fn((type) => (type === 'markdown' ? [activeLeaf, otherLeaf] : [])),
          setActiveLeaf,
        },
      },
      openConverter: vi.fn(async () => {}),
      getConverterView: () => converterView,
    };

    await openFileInConverter(plugin, targetFile);

    expect(activeLeaf.openFile).not.toHaveBeenCalled();
    expect(otherLeaf.openFile).not.toHaveBeenCalled();
    expect(setActiveLeaf).toHaveBeenCalledWith(otherLeaf, { focus: false });
    expect(converterView.convertCurrent).toHaveBeenCalledWith(true, expect.objectContaining({
      sourceOverride: { markdown: '# Background Draft', sourcePath: 'notes/other.md' },
    }));
  });

  it('skips pinned and converter leaves and falls back to a new tab when none are reusable', async () => {
    const targetFile = { path: 'notes/other.md', extension: 'md' };
    const converterLeaf = {
      view: { getViewType: () => 'apple-style-converter' },
      openFile: vi.fn(async () => {}),
    };
    const pinnedLeaf = {
      pinned: true,
      view: { file: { path: 'notes/pinned.md' }, getViewType: () => 'markdown' },
      openFile: vi.fn(async () => {}),
    };
    const newTabLeaf = {
      view: { getViewType: () => 'empty' },
      openFile: vi.fn(async () => {}),
    };
    const getLeaf = vi.fn((arg) => (arg === 'tab' ? newTabLeaf : converterLeaf));
    const plugin = {
      app: {
        workspace: {
          getActiveFile: () => ({ path: 'notes/current.md', extension: 'md' }),
          getLeaf,
          getLeavesOfType: vi.fn((type) => (type === 'markdown' ? [pinnedLeaf] : [])),
        },
      },
      openConverter: vi.fn(async () => {}),
      getConverterView: () => createConverterViewMock(),
    };

    await openFileInConverter(plugin, targetFile);

    expect(converterLeaf.openFile).not.toHaveBeenCalled();
    expect(pinnedLeaf.openFile).not.toHaveBeenCalled();
    expect(getLeaf).toHaveBeenCalledWith('tab');
    expect(newTabLeaf.openFile).toHaveBeenCalledWith(targetFile, { active: true });
    expect(plugin.openConverter).toHaveBeenCalledTimes(1);
  });

  it('switches to the selected note with active: true before opening converter', async () => {
    const callOrder = [];
    const targetFile = { path: 'notes/other.md', extension: 'md' };
    const noteLeaf = {
      view: { file: { path: 'notes/current.md' }, getViewType: () => 'markdown' },
      openFile: vi.fn(async (file, state) => {
        callOrder.push(['openFile', file.path, state]);
      }),
    };
    const plugin = {
      app: {
        workspace: {
          getActiveFile: () => ({ path: 'notes/current.md', extension: 'md' }),
          getLeaf: () => noteLeaf,
          getLeavesOfType: () => [noteLeaf],
        },
      },
      openConverter: vi.fn(async () => {
        callOrder.push(['openConverter']);
      }),
      getConverterView: () => createConverterViewMock(),
    };

    await openFileInConverter(plugin, targetFile);

    expect(callOrder).toEqual([
      ['openFile', 'notes/other.md', { active: true }],
      ['openConverter'],
    ]);
  });

  it('wires registerFileMenu during AppleStylePlugin onload and registers the event ref', async () => {
    const events = [];
    const eventRef = { id: 'onload-file-menu-ref' };
    const plugin = new AppleStylePlugin();
    plugin.app = {
      vault: { read: async () => '', getConfig: () => 'zh-CN' },
      workspace: {
        on: (name, cb) => {
          events.push({ name, cb });
          return name === 'file-menu' ? eventRef : { name };
        },
        getRightLeaf: () => null,
        getActiveViewOfType: () => null,
        getLeavesOfType: () => [],
        onLayoutReady: () => {},
      },
    };
    plugin.loadData = async () => ({});
    plugin.saveData = async () => {};
    plugin.registerView = () => {};
    plugin.registerEvent = vi.fn();
    plugin.addRibbonIcon = () => document.createElement('div');
    plugin.addCommand = (command) => command;
    plugin.addSettingTab = () => {};
    plugin.startWechatSyncBridgeInBackground = () => {};

    await plugin.onload();

    const fileMenuEvent = events.find((entry) => entry.name === 'file-menu');
    expect(fileMenuEvent).toBeDefined();
    expect(plugin.registerEvent).toHaveBeenCalledWith(eventRef);

    const harness = createMenuHarness();
    fileMenuEvent.cb(harness.menu, { path: 'notes/hello.md', extension: 'md' });
    expect(harness.items).toHaveLength(1);
    expect(harness.items[0].title).toBe('打开 Obsidian 发布助手');
  });
});
