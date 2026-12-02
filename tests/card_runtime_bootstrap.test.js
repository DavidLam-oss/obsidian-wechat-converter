/*
## 核心功能

验证卡片运行时只在转换器依赖加载完成后才可用，防止测试 helper 的全局注入掩盖生产时序问题。

## 输入

干净的 jsdom window、dependency-loader 的真实动态导入，以及卡片解析/行内渲染入口。

## 输出

启动前明确失败、依赖加载后卡片 DOM 与文档账本均可用的回归断言。

## 定位

位于 tests/，保护启动懒加载与卡片模式之间的生命周期契约。

## 依赖

关键依赖：Vitest、jsdom、dependency-loader、card-document、card-render-profile。

## 维护规则

- 不要在该文件中依赖 tests/helpers/card-markdown-runtime.cjs 的自动注入。
- 修改依赖加载顺序或卡片运行时入口时同步更新本测试。
*/

import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildRenderRuntime } from "../services/dependency-loader.js";
import { createCardDocument } from "../services/card-document.js";
import { renderInlineMarkdown } from "../services/card-render-profile.js";

function clearRuntimeGlobals() {
  delete window.markdownit;
  delete window.hljs;
  delete window.ObsidianWechatMath;
  delete window.AppleTheme;
  delete window.AppleStyleConverter;
  delete global.markdownit;
  delete global.hljs;
}

const SETTINGS = {
  theme: "wechat",
  themeColor: "blue",
  customColor: "#0366d6",
  fontFamily: "sans-serif",
  fontSize: 3,
  macCodeBlock: true,
  codeLineNumber: true,
  sidePadding: 16,
  coloredHeader: false,
};

describe("卡片运行时启动时序", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    clearRuntimeGlobals();
  });

  it("依赖加载前拒绝解析，完成转换器依赖加载后文档与行内 DOM 均可用", async () => {
    expect(() => createCardDocument("# 标题")).toThrow(/markdown-it runtime is not ready/);

    const runtime = await buildRenderRuntime({
      settings: SETTINGS,
      app: { name: "card-runtime-bootstrap" },
      adapter: {},
      basePath: "",
    });

    expect(typeof window.markdownit).toBe("function");
    expect(runtime.theme).toBeTruthy();
    expect(runtime.converter).toBeTruthy();

    const doc = createCardDocument("# 标题\n\n第一段 **正文**。");
    expect(doc.blocks.some((block) => block.type === "heading")).toBe(true);

    const fragment = renderInlineMarkdown("**加粗**与 [链接](https://example.com)");
    expect(fragment.querySelector("strong")?.textContent).toBe("加粗");
    expect(fragment.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
  });
});
