/*
## 核心功能

覆盖多平台 Bridge 发布的公式 asset 转换、严格残留门禁与事务式失败。

## 输入

Vitest、发布弹窗 fixture、模拟的公式转换结果和 Bridge 响应。

## 输出

含公式发布载荷的自动化回归断言。

## 定位

位于 tests/，只验证多平台发布编排，不触发真实 Obsidian / 浏览器扩展。

## 依赖

关键依赖：`./helpers/multi-platform-modal-fixtures.js`、`../services/math-export-error.js`。

## 维护规则

- 公式转换失败时不得 enqueue。
- Bridge content 不得含 CHTML 或内联 base64。
*/

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MathExportError } from '../services/math-export-error.js';
import { clipboardMethods } from '../views/converter/clipboard.js';
import {
  installModalCapture,
  makeView,
} from './helpers/multi-platform-modal-fixtures.js';

describe('multi-platform modal math bridge flow', () => {
  let modalCapture;

  beforeEach(() => {
    modalCapture = installModalCapture();
  });

  it('sends math as bridge assets and rewrites CHTML to asset URLs', async () => {
    const bridge = {
      health: vi.fn().mockResolvedValue({ ok: true, capabilities: { quotaPolicy: true } }),
      enqueueSyncArticle: vi.fn().mockResolvedValue({ accepted: true, syncId: 'sync-math-1' }),
    };
    const view = makeView({ selectedPlatforms: ['zhihu'], bridge });
    view.lastResolvedMarkdown = '正文';
    view.getCurrentExportHtml = vi.fn(() => '<p><mjx-container jax="CHTML"></mjx-container></p>');
    view.convertMathToBridgeAssets = vi.fn(async (_html, assets) => {
      const mathAsset = {
        id: 'math-1',
        filename: 'math-1.png',
        mimeType: 'image/png',
        size: 3,
        base64: 'AQID',
        source: { kind: 'math-formula', originalSrc: 'math:abc' },
      };
      return {
        html: '<p><img src="asset://math-1" data-owc-math-image="1"></p>',
        assets: [...assets, mathAsset],
        mathAssets: [mathAsset],
        converted: 1,
      };
    });
    view.prepareHtmlForWechatsyncArticleViaBridge = clipboardMethods
      .prepareHtmlForWechatsyncArticleViaBridge.bind(view);
    view.transformCodeBlocksForWechatsync = vi.fn();
    view.showWechatsyncEnqueueAcceptedModal = vi.fn();

    await view.showMultiPlatformSyncModal();
    const modal = modalCapture.getLastModal();
    await modal.contentEl.querySelector('.wechat-modal-buttons .mod-cta').onclick();

    const payload = bridge.enqueueSyncArticle.mock.calls[0][0];
    expect(payload.assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'math-1', source: expect.objectContaining({ kind: 'math-formula' }) }),
    ]));
    expect(payload.content).toContain('asset://math-1');
    expect(payload.content).toContain('data-owc-math-image="1"');
    expect(payload.content).not.toContain('mjx-container');
    expect(payload.content).not.toContain('data:image');
  });

  it('aborts enqueue when formula conversion fails', async () => {
    globalThis.__obsidianNoticeRegistry = [];
    const bridge = {
      health: vi.fn().mockResolvedValue({ ok: true, capabilities: { quotaPolicy: true } }),
      enqueueSyncArticle: vi.fn(),
    };
    const view = makeView({ selectedPlatforms: ['zhihu'], bridge });
    view.lastResolvedMarkdown = '正文';
    view.getCurrentExportHtml = vi.fn(() => '<p><mjx-container jax="CHTML"></mjx-container></p>');
    view.convertMathToBridgeAssets = vi.fn(async () => {
      throw new MathExportError('math_capture_empty', '公式截图为空');
    });
    view.showMultiPlatformSyncResultModal = vi.fn();

    await view.showMultiPlatformSyncModal();
    const modal = modalCapture.getLastModal();
    await modal.contentEl.querySelector('.wechat-modal-buttons .mod-cta').onclick();

    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
    expect(view.showMultiPlatformSyncResultModal).toHaveBeenCalledWith(expect.objectContaining({
      fatalError: expect.objectContaining({ code: 'math_capture_empty' }),
    }));
    expect(globalThis.__obsidianNoticeRegistry.at(-1)?.message).toContain('公式截图为空');
  });

  it('treats inline base64 as blocking when this export converted formulas', async () => {
    globalThis.__obsidianNoticeRegistry = [];
    const bridge = {
      health: vi.fn().mockResolvedValue({ ok: true, capabilities: { quotaPolicy: true } }),
      enqueueSyncArticle: vi.fn(),
    };
    const view = makeView({ selectedPlatforms: ['zhihu'], bridge });
    view.lastResolvedMarkdown = '正文';
    view.getCurrentExportHtml = vi.fn(() => '<p><mjx-container jax="CHTML"></mjx-container></p>');
    view.convertMathToBridgeAssets = vi.fn(async (_html, assets) => ({
      html: '<p><img src="data:image/png;base64,AAAA"><img src="asset://math-1"></p>',
      assets,
      mathAssets: [],
      converted: 1,
    }));
    view.prepareHtmlForWechatsyncArticleViaBridge = clipboardMethods
      .prepareHtmlForWechatsyncArticleViaBridge.bind(view);
    view.transformCodeBlocksForWechatsync = vi.fn();
    view.showMultiPlatformSyncResultModal = vi.fn();

    await view.showMultiPlatformSyncModal();
    const modal = modalCapture.getLastModal();
    await modal.contentEl.querySelector('.wechat-modal-buttons .mod-cta').onclick();

    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
    expect(view.showMultiPlatformSyncResultModal).toHaveBeenCalledWith(expect.objectContaining({
      fatalError: expect.objectContaining({
        message: expect.stringContaining('多平台正文检查未通过'),
      }),
    }));
  });
});
