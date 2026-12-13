// @vitest-environment node
/*
## 核心功能

校验插件启动依赖图：五类重运行时依赖只能通过 dependency-loader 的动态导入进入产物，
不得被卡片或入口模块静态带回启动路径。

## 输入

`input.js` 与仓库源码；使用 esbuild 生成只读 metafile，不写入构建产物。

## 输出

启动依赖图契约断言结果。

## 定位

位于 tests/，保护启动性能优化不被后续静态导入回退。

## 依赖

关键依赖：Vitest、esbuild。

## 维护规则

- 若新增启动期外部依赖，同步更新 esbuild external 列表与本测试。
- 断言针对“静态可达性”，动态按需加载不算启动路径。
*/

import { beforeAll, describe, it, expect } from "vitest";
import esbuild from "esbuild";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTERNALS = [
  "obsidian",
  "electron",
  "@codemirror/autocomplete",
  "@codemirror/collab",
  "@codemirror/commands",
  "@codemirror/language",
  "@codemirror/lint",
  "@codemirror/search",
  "@codemirror/state",
  "@codemirror/view",
  "@lezer/common",
  "@lezer/highlight",
  "@lezer/lr",
];

const LAZY_RUNTIME_TARGETS = [
  ["markdown-it", "lib/markdown-it.min.js"],
  ["highlight.js", "lib/highlight.min.js"],
  ["宿主公式插件", "services/markdown-it-math.js"],
  ["AppleTheme", "themes/apple-theme.js"],
  ["converter", "converter.js"],
];

describe("启动依赖图", () => {
  /** @type {Record<string, { imports?: Array<{ path: string, kind: string }> }>} */
  let inputs;

  beforeAll(async () => {
    const result = await esbuild.build({
      absWorkingDir: ROOT,
      entryPoints: ["input.js"],
      bundle: true,
      write: false,
      metafile: true,
      external: EXTERNALS,
      format: "cjs",
      platform: "browser",
      target: "es2018",
      minify: true,
      treeShaking: true,
      legalComments: "eof",
      logLevel: "silent",
    });
    inputs = result.metafile.inputs;
  }, 30000);

  it.each(LAZY_RUNTIME_TARGETS)("%s 只经 dynamic-import 进入，不能从 input.js 静态可达", (_label, suffix) => {
    const target = Object.keys(inputs).find((key) => key.endsWith(suffix));
    expect(target, `未在启动 bundle 中找到 ${suffix}`).toBeDefined();
    if (!target) return;

    const importers = [];
    const staticDependencies = new Map();
    for (const [from, meta] of Object.entries(inputs)) {
      for (const edge of meta.imports || []) {
        if (edge.path === target) importers.push({ from, kind: edge.kind });
        if (edge.kind === "dynamic-import") continue;
        if (!staticDependencies.has(from)) staticDependencies.set(from, []);
        staticDependencies.get(from).push(edge.path);
      }
    }

    expect(importers.length).toBeGreaterThan(0);
    expect(importers.every((entry) => entry.kind === "dynamic-import")).toBe(true);

    const queue = ["input.js"];
    const reachable = new Set(queue);
    while (queue.length > 0) {
      const current = queue.shift();
      for (const next of staticDependencies.get(current) || []) {
        if (reachable.has(next)) continue;
        reachable.add(next);
        queue.push(next);
      }
    }
    expect(reachable.has(target)).toBe(false);
  });
});
