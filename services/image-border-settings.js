/*
## 核心功能

定义普通文章单图边框开关及其设置归一化规则。

## 输入

接收 data.json 或设置面板传入的图片边框开关值。

## 输出

输出默认值、归一化函数和 Figure 样式解析函数，供设置持久化、
主题层与文章图片渲染共用。

## 定位

位于 services/，属于纯设置模型层；不直接操作 DOM，也不负责生成完整文章 HTML。

## 依赖

无外部运行时依赖。

## 维护规则

- 开关开启时必须复用当前主题的 Figure 样式，避免内置主题与自定义主题出现两套画框。
- 默认值必须保持关闭，避免升级后改变既有文章观感。
- 作用域仅限普通无水印单图；AI 编排、横滑图和水印图使用各自既有样式。
*/

export const DEFAULT_IMAGE_BORDER_ENABLED = false;

const DEFAULT_IMAGE_FIGURE_STYLE = 'display:block;margin:16px 0;text-align:center;';

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function normalizeImageBorderEnabled(value) {
  return value === true;
}

/**
 * 把边框开关解析为普通文章图片的 figure 内联样式。
 * 开启后复用主题 Figure 画框；关闭时保持升级前的原始布局。
 * @param {unknown} enabled 是否启用图片边框
 * @param {string} [themeFigureStyle] 当前主题的 figure 样式
 * @returns {string}
 */
export function resolveImageFigureStyle(enabled, themeFigureStyle = '') {
  if (!normalizeImageBorderEnabled(enabled)) return DEFAULT_IMAGE_FIGURE_STYLE;

  const themedStyle = String(themeFigureStyle || '').trim();
  if (!themedStyle) return DEFAULT_IMAGE_FIGURE_STYLE;
  if (/\bbox-sizing\s*:/i.test(themedStyle)) return themedStyle;
  return `${themedStyle}${themedStyle.endsWith(';') ? '' : ';'} box-sizing:border-box;`;
}
