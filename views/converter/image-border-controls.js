/*
## 核心功能

构建文章设置面板中的「图片边框」开关，仅作用于普通无水印单图，开启后复用当前主题的插图边框。

## 输入

接收 AppleStyleView 实例与设置面板宿主容器。

## 输出

输出 `buildImageBorderSection` 与 `onImageBorderEnabledChange`。

## 定位

位于 views/converter/，只负责图片边框设置的交互与即时预览；
设置值归一化与样式解析由 services/image-border-settings.js 负责，
图片输出由 themes/apple-theme.js 负责。

## 依赖

关键依赖：`../../services/image-border-settings.js`。

## 维护规则

- 开关状态必须同步 services/image-border-settings.js 与 themes/apple-theme.js。
- 默认值必须保持关闭，避免升级后改变既有文章图片观感。
- AI 编排、横滑图和水印图沿用各自既有样式，不纳入此开关。
*/

import {
  normalizeImageBorderEnabled,
} from '../../services/image-border-settings.js';

/**
 * @typedef {{
 *   plugin: {
 *     settings: PluginSettingsLike,
 *     saveSettings: () => Promise<unknown>,
 *   },
 *   theme?: {
 *     update?: (config: Record<string, unknown>) => void,
 *   },
 *   createSection: (
 *     parent: HTMLElement,
 *     label: string,
 *     builder: (section: ObsidianElementLike) => void,
 *   ) => HTMLElement,
 *   convertCurrent?: (force?: boolean) => Promise<unknown>,
 * }} ImageBorderViewLike
 */

/**
 * @param {ImageBorderViewLike} view AppleStyleView 实例
 * @param {boolean} enabled 是否启用图片边框
 */
export async function onImageBorderEnabledChange(view, enabled) {
  const nextValue = normalizeImageBorderEnabled(enabled);
  if (view.plugin?.settings) {
    view.plugin.settings.imageBorderEnabled = nextValue;
  }

  view.theme?.update?.({ imageBorderEnabled: nextValue });

  try {
    await view.plugin.saveSettings();
  } catch (error) {
    console.warn('保存图片边框设置失败:', error);
  }

  if (typeof view.convertCurrent === 'function') {
    await view.convertCurrent(true);
  }
}

/**
 * @param {ImageBorderViewLike} view AppleStyleView 实例
 * @param {HTMLElement} parent 设置面板宿主容器
 * @returns {HTMLElement}
 */
export function buildImageBorderSection(view, parent) {
  const section = view.createSection(parent, '图片边框', (sectionBody) => {
    const row = sectionBody.createEl('div', { cls: 'apple-settings-inline-row' });
    const toggle = row.createEl('label', { cls: 'apple-toggle' });
    const checkbox = /** @type {ObsidianInputLike} */ (
      toggle.createEl('input', { type: 'checkbox', cls: 'apple-toggle-input' })
    );
    checkbox.checked = normalizeImageBorderEnabled(
      view.plugin?.settings?.imageBorderEnabled,
    );
    toggle.createEl('span', { cls: 'apple-toggle-slider' });

    checkbox.addEventListener('change', () => {
      void onImageBorderEnabledChange(view, checkbox.checked);
    });

    sectionBody.createEl('span', {
      text: '仅普通单图；AI 编排、横滑与水印图除外；自定义主题可用 CSS 调整',
      cls: 'apple-settings-inline-tip',
    });
  });
  section.classList.add('apple-settings-inline-toggle');
  return section;
}
