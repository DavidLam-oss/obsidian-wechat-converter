/*
## 核心功能

小红书卡片平台能力隔离与移动端降级验证（C04）：
1. 移动端环境（isMobileClient 为 true）严格展示说明态并阻断排版管线；
2. 移动端环境下原文章与贴图模式完全正常运行、不受卡片影响；
3. 访达/文件管理器定位（shell 不可用时优雅返回 reveal-unavailable）；
4. 插件加载/卸载在无 Electron 环境下零异常运行。

单张卡片复制已在 2026-09-20 移除（缩略图不再挂覆盖控件，挑页改在导出弹窗），
其剪贴板能力检测断言随 services/card-clipboard.js 一并删除。

## 维护规则

- 保持单文件在 800 行软限制以内。
- 契约对齐 views/converter/card-preview.js、card-export-bridge.js。
*/

import { describe, it, expect, vi } from "vitest";
import { getPluginSettings, isMobileClient } from "../views/apple-style-view-shared.js";

const { loadInputModule } = require("./helpers/input-module.cjs");
const { createObsidianLikeElement } = require("./helpers/obsidian-dom.js");

describe("C04 平台能力隔离与降级验证", () => {
  describe("移动端能力判断与排版隔离（isMobileClient）", () => {
    it("app.isMobile 为 true 时判定为移动端客户端", () => {
      const mockApp = { isMobile: true };
      expect(isMobileClient(mockApp)).toBe(true);
    });

    it("app.isMobile 为 false 且 Platform 不为 mobile 时判定为桌面端客户端", () => {
      const mockApp = { isMobile: false };
      expect(isMobileClient(mockApp)).toBe(false);
    });

    it("移动端环境下 renderCardPreview 正常执行排版管线，支持卡片预览", async () => {
      const { AppleStyleView } = loadInputModule();
      const mockApp = { isMobile: true };
      const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
      view.app = mockApp;
      view.previewContainer = createObsidianLikeElement();

      let resolveSourceCalled = false;
      view.resolveCardMarkdownSource = async () => {
        resolveSourceCalled = true;
        return { ok: true, markdown: "# 标题\n测试正文内容", sourcePath: "a.md" };
      };

      await view.renderCardPreview();

      // 验证移动端已打通排版管线
      expect(resolveSourceCalled).toBe(true);
    }, 15000);

    it("移动端环境下 buildCardExportFsAdapter 支持虚拟根路径解析，不抛 realpath-unavailable", async () => {
      const { AppleStyleView } = loadInputModule();
      const mockApp = {
        isMobile: true,
        vault: {
          read: vi.fn(async () => ''),
          adapter: {
            exists: async () => true,
          },
        },
      };
      const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
      view.app = mockApp;
      const fs = view.buildCardExportFsAdapter();
      const rootPath = await fs.realpath('');
      expect(rootPath).toBe('/__vault__');
      const subPath = await fs.realpath('卡片导出/test');
      expect(subPath).toBe('/__vault__/卡片导出/test');
    });

    it("移动端环境下文章与贴图模式不受影响", () => {
      const { AppleStylePlugin, createImageSwipeCalloutMarkdown } = loadInputModule();
      expect(typeof AppleStylePlugin).toBe("function");

      // 贴图 callout 生成是纯文本函数，移动端与桌面端一致
      const markdown = createImageSwipeCalloutMarkdown("image-swipe", "![[img1.png|图1]]\n![[img2.png|图2]]");
      expect(markdown).toContain("图1");
      expect(markdown).toContain("图2");
    });
  });

  describe("系统文件定位能力降级（revealCardExportOutput）", () => {
    it("无法解析绝对路径时优雅返回 path-unresolved", () => {
      const { AppleStyleView } = loadInputModule();
      const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
      view.resolveCardExportAbsPath = () => null;

      const outcome = view.revealCardExportOutput("卡片导出/test");

      expect(outcome.ok).toBe(false);
      expect(outcome.absPath).toBeNull();
      expect(outcome.reason).toBe("path-unresolved");
    });

    it("有绝对路径但 shell 不可用时优雅返回 reveal-unavailable 并附绝对路径供用户手动复制", () => {
      const { AppleStyleView } = loadInputModule();
      const view = new AppleStyleView({ view: null }, { settings: { wechatAccounts: [] } });
      const absPath = "/mock/vault/卡片导出/test";
      view.resolveCardExportAbsPath = () => absPath;

      // 在测试环境中 Electron shell 默认为 null
      const outcome = view.revealCardExportOutput("卡片导出/test");

      expect(outcome.ok).toBe(false);
      expect(outcome.absPath).toBe(absPath);
      expect(outcome.reason).toBe("reveal-unavailable");
    });
  });

  describe("插件完整生命周期无 Electron 依赖安全测试", () => {
    it("Plugin onload 与 onunload 在纯 node/移动端模拟环境下不依赖顶层 Electron 加载", async () => {
      const { AppleStylePlugin } = loadInputModule();
      let layoutReadyCallback = () => { throw new Error('Layout callback not registered'); };
      const fakeApp = {
        workspace: {
          getLeavesOfType: () => [],
          onLayoutReady: vi.fn((callback) => {
            layoutReadyCallback = callback;
          }),
        },
        vault: {
          read: vi.fn(async () => ''),
          on: vi.fn(),
        },
      };
      const fakeManifest = { id: "obsidian-wechat-converter", version: "2.10.9" };
      const plugin = new AppleStylePlugin(fakeApp, fakeManifest);
      plugin.app = fakeApp;

      plugin.loadData = vi.fn().mockResolvedValue({});
      plugin.saveData = vi.fn().mockResolvedValue(undefined);
      plugin.addRibbonIcon = vi.fn();
      plugin.addCommand = vi.fn();
      plugin.registerView = vi.fn();
      plugin.registerEvent = vi.fn();
      plugin.addSettingTab = vi.fn();
      plugin.startWechatSyncBridgeInBackground = vi.fn();

      // 执行 onload
      await expect(plugin.onload()).resolves.not.toThrow();
      expect(plugin.startWechatSyncBridgeInBackground).not.toHaveBeenCalled();

      expect(layoutReadyCallback).toBeTypeOf("function");
      layoutReadyCallback();
      expect(plugin.startWechatSyncBridgeInBackground).toHaveBeenCalledWith("layout-ready");

      // 执行 onunload
      await expect(plugin.onunload()).resolves.not.toThrow();
    });

    it("Plugin onunload 后，延迟到达的 layout-ready 回调不会启动 bridge", async () => {
      const { AppleStylePlugin } = loadInputModule();
      let layoutReadyCallback = () => { throw new Error('Layout callback not registered'); };
      const fakeApp = {
        workspace: {
          getLeavesOfType: () => [],
          onLayoutReady: vi.fn((callback) => {
            layoutReadyCallback = callback;
          }),
        },
        vault: {
          read: vi.fn(async () => ''),
          on: vi.fn(),
        },
      };
      const plugin = new AppleStylePlugin(fakeApp, {
        id: "obsidian-wechat-converter",
        version: "2.10.9",
      });
      plugin.app = fakeApp;
      plugin.loadData = vi.fn().mockResolvedValue({});
      plugin.saveData = vi.fn().mockResolvedValue(undefined);
      plugin.addRibbonIcon = vi.fn();
      plugin.addCommand = vi.fn();
      plugin.registerView = vi.fn();
      plugin.registerEvent = vi.fn();
      plugin.addSettingTab = vi.fn();
      plugin.startWechatSyncBridgeInBackground = vi.fn();

      await plugin.onload();
      await plugin.onunload();

      expect(layoutReadyCallback).toBeTypeOf("function");
      layoutReadyCallback();
      expect(plugin.startWechatSyncBridgeInBackground).not.toHaveBeenCalled();
    });

    it("Plugin onunload 后，bridge 启动方法自身也会拒绝继续启动", async () => {
      const { AppleStylePlugin } = loadInputModule();
      const fakeApp = {
        workspace: {
          getLeavesOfType: () => [],
          onLayoutReady: vi.fn(),
        },
        vault: {
          read: vi.fn(async () => ''),
          on: vi.fn(),
        },
      };
      const plugin = new AppleStylePlugin(fakeApp, {
        id: "obsidian-wechat-converter",
        version: "2.10.9",
      });
      plugin.app = fakeApp;
      plugin.loadData = vi.fn().mockResolvedValue({});
      plugin.saveData = vi.fn().mockResolvedValue(undefined);
      plugin.addRibbonIcon = vi.fn();
      plugin.addCommand = vi.fn();
      plugin.registerView = vi.fn();
      plugin.registerEvent = vi.fn();
      plugin.addSettingTab = vi.fn();

      await plugin.onload();
      const settings = getPluginSettings(plugin);
      if (!settings.multiPlatformSync || typeof settings.multiPlatformSync !== 'object') throw new Error('Missing sync settings');
      settings.multiPlatformSync = {
        ...settings.multiPlatformSync,
        enabled: true,
      };
      plugin.getWechatSyncBridgeService = vi.fn();

      await plugin.onunload();
      plugin.startWechatSyncBridgeInBackground("layout-ready");

      expect(plugin.getWechatSyncBridgeService).not.toHaveBeenCalled();
    });
  });
});
