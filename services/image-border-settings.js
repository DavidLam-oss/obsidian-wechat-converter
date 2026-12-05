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

- 开关开启时复用当前主题的 Figure 几何属性，并使用主题强调色作为单线边框。
- 自定义主题使用其默认 accent；不得回退到固定的中性灰边框。
- 默认值必须保持关闭，避免升级后改变既有文章观感。
- 作用域仅限普通无水印单图；AI 编排、横滑图和水印图使用各自既有样式。
*/

export const DEFAULT_IMAGE_BORDER_ENABLED = false;

const DEFAULT_IMAGE_FIGURE_STYLE = 'display:block;margin:16px 0;text-align:center;';

/**
 * 只接受可安全放入 inline style 的颜色值，避免自定义主题把声明截断。
 * @param {unknown} value
 * @returns {string}
 */
function normalizeThemeAccentColor(value) {
  const color = String(value || '').trim();
  if (!color || /[;{}]/.test(color)) return '';
  return color;
}

/**
 * 移除已有的 border 简写，避免主题边框色和主题强调色同时留在输出中。
 * border-radius 不受影响。
 * @param {string} style
 * @returns {string}
 */
function stripBorderShorthand(style) {
  return style
    .split(';')
    .map((declaration) => declaration.trim())
    .filter((declaration) => declaration && !/^border\s*:/i.test(declaration))
    .join(';');
}

/**
 * @param {string} style
 * @returns {string}
 */
function ensureBoxSizing(style) {
  if (/\bbox-sizing\s*:/i.test(style)) return style;
  return `${style}${style.endsWith(';') ? '' : ';'} box-sizing:border-box;`;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function normalizeImageBorderEnabled(value) {
  return value === true;
}

/**
 * 把边框开关解析为普通文章图片的 figure 内联样式。
 * 开启后复用主题 Figure 几何属性，并用主题强调色覆盖边框颜色；
 * 关闭时保持升级前的原始布局。
 * @param {unknown} enabled 是否启用图片边框
 * @param {string} [themeFigureStyle] 当前主题的 figure 样式
 * @param {string} [themeAccentColor] 当前主题的强调色
 * @returns {string}
 */
export function resolveImageFigureStyle(enabled, themeFigureStyle = '', themeAccentColor = '') {
  if (!normalizeImageBorderEnabled(enabled)) return DEFAULT_IMAGE_FIGURE_STYLE;

  const themedStyle = String(themeFigureStyle || '').trim();
  const baseStyle = themedStyle || DEFAULT_IMAGE_FIGURE_STYLE;
  const accentColor = normalizeThemeAccentColor(themeAccentColor);
  if (!accentColor) return ensureBoxSizing(baseStyle);

  const styleWithoutThemeBorder = stripBorderShorthand(baseStyle);
  const accentBorder = `border: 1px solid ${accentColor};`;
  const themedStyleWithAccent = styleWithoutThemeBorder
    ? `${styleWithoutThemeBorder}${styleWithoutThemeBorder.endsWith(';') ? '' : ';'} ${accentBorder}`
    : accentBorder;
  return ensureBoxSizing(themedStyleWithAccent);
}
