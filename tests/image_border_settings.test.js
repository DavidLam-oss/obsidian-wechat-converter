/*
## 核心功能

覆盖文章图片边框开关的设置归一化、主题输出与侧边栏交互。

## 输入

接收默认设置、旧配置、converter 渲染结果和设置面板 DOM。

## 输出

输出自动化断言结果，保护开关默认值、主题复用和自定义主题行为不回归。

## 定位

位于 tests/，是图片边框设置与渲染链路的回归测试。

## 依赖

关键依赖：Vitest、render-runtime helper、设置模型和图片边框控制组件。

## 维护规则

- 开启时必须复用当前主题的 Figure 几何属性，并使用主题强调色作为单线边框。
- 关闭时必须继续生成升级前的原始 figure 样式。
*/

import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  DEFAULT_IMAGE_BORDER_ENABLED,
  normalizeImageBorderEnabled,
  resolveImageFigureStyle,
} from '../services/image-border-settings.js';
import {
  createDefaultSettings,
  normalizeLoadedSettings,
} from '../services/plugin-settings.js';
import { buildImageBorderSection } from '../views/converter/image-border-controls.js';
import {
  applyCustomThemeCssToHtml,
  compileCustomThemeToAppleOptions,
} from '../services/custom-theme-adapter.js';

const { createLegacyConverter } = require('./helpers/render-runtime');
const { createObsidianLikeElement } = require('./helpers/obsidian-dom.js');
const { resetViewTestGlobals } = require('./helpers/view-test-helpers.js');
const { loadInputModule } = require('./helpers/input-module.cjs');
const { cleanHtmlForDraft } = require('../services/wechat-html-cleaner');

describe('文章图片边框设置', () => {
  afterEach(() => {
    resetViewTestGlobals(vi);
  });

  it('默认关闭，只有显式 true 才开启', () => {
    expect(DEFAULT_IMAGE_BORDER_ENABLED).toBe(false);
    expect(createDefaultSettings().imageBorderEnabled).toBe(false);
    expect(normalizeImageBorderEnabled(true)).toBe(true);
    expect(normalizeImageBorderEnabled('true')).toBe(false);
    expect(normalizeImageBorderEnabled(1)).toBe(false);
    expect(resolveImageFigureStyle(true, 'display:block;padding:8px;', '#0366d6'))
      .toContain('border: 1px solid #0366d6');
    expect(resolveImageFigureStyle(false, 'display:block;padding:8px;', '#0366d6'))
      .not.toContain('border:');

    const normalized = normalizeLoadedSettings(
      { imageBorderEnabled: 'yes', clientId: 'test-client' },
      { isVirginInstall: true },
    );
    expect(normalized.settings.imageBorderEnabled).toBe(false);
  });

  it('关闭时保持升级前的原始 figure 样式', async () => {
    const converter = await createLegacyConverter();
    const html = await converter.convert('![示例](https://example.com/a.png)');

    expect(html).toContain('style="display:block;margin:16px 0;text-align:center;"');
  });

  it('主题色变化时边框颜色同步变化', async () => {
    const converter = await createLegacyConverter({
      themeOptions: { imageBorderEnabled: true },
    });
    const { theme } = converter;
    if (!('themeColor' in theme) || !('update' in theme) || typeof theme.update !== 'function') {
      throw new Error('Expected a mutable AppleTheme');
    }
    const originalThemeColor = theme.themeColor;

    theme.update({ themeColor: 'green' });
    try {
      expect(converter.theme.getStyle('image-figure'))
        .toContain('border: 1px solid #28a745');
    } finally {
      theme.update({ themeColor: originalThemeColor });
    }
  });

  it('开启时复用当前主题的 figure 画框并改用主题强调色', async () => {
    const converter = await createLegacyConverter({
      themeOptions: { imageBorderEnabled: true },
    });
    const figureStyle = converter.theme.getStyle('image-figure');
    const accentColor = converter.theme.getThemeColorValue();
    const html = await converter.convert('![示例](https://example.com/a.png)');
    const container = document.createElement('div');
    container.innerHTML = html;

    expect(figureStyle).toContain('margin: 20px 0');
    expect(figureStyle).toContain(`border: 1px solid ${accentColor}`);
    expect(figureStyle).toContain('padding: 10px');
    expect(container.querySelector('figure')?.getAttribute('style')).toBe(figureStyle);
    expect(container.querySelector('figure img')?.getAttribute('style'))
      .not.toContain('box-shadow');
    expect(cleanHtmlForDraft(html)).toContain(`border: 1px solid ${accentColor}`);
  });

  it('自定义主题使用自己的默认 accent 作为边框色', async () => {
    const token = {
      schemaVersion: /** @type {const} */ (1),
      id: 'custom-image-border',
      name: '自定义图片边框',
      colors: { accent: '#8C5A3C', border: '#D1D5DB' },
    };
    const customThemeOptions = compileCustomThemeToAppleOptions(token);
    const converter = await createLegacyConverter({
      themeOptions: {
        ...customThemeOptions,
        imageBorderEnabled: true,
      },
    });
    const html = await converter.convert('![示例](https://example.com/a.png)');
    const container = document.createElement('div');
    container.innerHTML = html;
    const figureStyle = container.querySelector('figure')?.getAttribute('style') || '';

    const borderDeclarations = Array.from(
      figureStyle.matchAll(/border:\s*1px solid ([^;]+)/g),
      (match) => match[1],
    );
    expect(borderDeclarations).toEqual(['#8C5A3C']);
    expect(figureStyle).toContain('padding: 8px');

    const customizedHtml = applyCustomThemeCssToHtml(html, {
      ...token,
      css: 'figure { border-color: #123456; }',
    });
    const customizedContainer = document.createElement('div');
    customizedContainer.innerHTML = customizedHtml;
    expect(customizedContainer.querySelector('figure')?.getAttribute('style'))
      .toContain('border-color: #123456 !important');
  });

  it('水印图保持水印模式画框，不纳入普通单图开关', async () => {
    const converter = await createLegacyConverter({
      themeOptions: { imageBorderEnabled: false },
    });
    converter.avatarUrl = 'data:image/png;base64,avatar';

    const html = await converter.convert('![示例](https://example.com/a.png)');
    const container = document.createElement('div');
    container.innerHTML = html;
    const figure = container.querySelector('figure');

    expect(figure?.querySelector('img[alt="logo"]')).not.toBeNull();
    expect(figure?.getAttribute('style')).toContain('border: 1px solid');
    expect(figure?.getAttribute('style')).toContain('text-align: left');
  });

  it('设置面板提供单一开关，并即时持久化与重渲染', async () => {
    const { AppleStyleView } = loadInputModule();
    const plugin = {
      settings: {
        ...createDefaultSettings(),
        imageBorderEnabled: false,
      },
      saveSettings: vi.fn(async () => ({ success: true })),
    };
    const view = Object.assign(new AppleStyleView(null, plugin), { plugin });
    view.theme = { update: vi.fn() };
    view.convertCurrent = vi.fn(async () => {});

    const parent = createObsidianLikeElement();
    buildImageBorderSection(view, parent);

    const checkbox = /** @type {HTMLInputElement} */ (
      parent.querySelector('input[type="checkbox"]')
    );
    expect(checkbox.checked).toBe(false);

    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(view.plugin.settings.imageBorderEnabled).toBe(true);
    expect(view.theme.update).toHaveBeenCalledWith({
      imageBorderEnabled: true,
    });
    expect(view.plugin.saveSettings).toHaveBeenCalledTimes(1);
    expect(view.convertCurrent).toHaveBeenCalledWith(true);
  });
});
