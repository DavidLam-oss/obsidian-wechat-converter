/*
## 核心功能

提供发布弹窗共享的「自动填充来源」状态标签与笔记属性说明入口。

## 输入

接收字段容器、来源状态（frontmatter / edited / none）、字段名和发布模式。

## 输出

输出 `createPublishAutofillSourceBadge()` 与 `createPublishAutofillHelp()`；
不读取文件、不发起网络请求，也不决定发布值。

## 定位

位于 views/publish-modal/，只负责自动填充状态的可视化与说明交互。

## 依赖

关键依赖：`../shared/clipboard.js` 的纯文本复制能力。

## 维护规则

- 来源标签只表达当前值来源，不在主界面重复解释优先级。
- 完整字段示例只放在一个可展开入口里，避免每个字段重复提示。
- 文案使用「笔记属性」作为用户可理解的名称，必要时在说明中补充 frontmatter。
*/

import { writeClipboardText } from '../shared/clipboard.js';

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- reason: Obsidian modal elements are dynamically extended runtime DOM shapes */

const AUTOFILL_HELP = {
  article: {
    intro: '在笔记属性（frontmatter）中设置 title / excerpt，发布时会自动填入；手动修改后使用当前输入。',
    example: '---\ntitle: 文章标题\nexcerpt: 文章摘要\n---',
    summaryTitle: '查看如何用笔记属性自动填充标题和摘要',
  },
  sticker: {
    intro: '在笔记属性（frontmatter）中设置 title，发布时会自动填入贴图标题；手动修改后使用当前输入。',
    example: '---\ntitle: 贴图标题\n---',
    summaryTitle: '查看如何用笔记属性自动填充贴图标题',
  },
  card: {
    intro: '在笔记属性（frontmatter）中设置标题和配文：标题用 title，配文优先 description，其次 excerpt；手动修改后使用当前输入。',
    example: '---\ntitle: 卡片标题\ndescription: 卡片配文\nexcerpt: 备用配文\n---',
    summaryTitle: '查看如何用笔记属性自动填充卡片标题和配文',
  },
};

/**
 * @param {string} mode
 * @returns {{ intro: string, example: string, summaryTitle: string }}
 */
function getAutofillHelp(mode) {
  return AUTOFILL_HELP[mode] || AUTOFILL_HELP.article;
}

/**
 * 创建字段来源标签。none 状态完全隐藏，避免空字段也占视觉空间。
 * @param {any} parentEl
 * @param {{ field?: string, source?: 'frontmatter'|'edited'|'none', key?: string }} [options]
 */
export function createPublishAutofillSourceBadge(parentEl, options = {}) {
  const {
    field = '',
    source = 'none',
    key = '',
  } = options;
  const badge = parentEl.createEl('span', { cls: 'wechat-autofill-source' });
  badge.setAttribute('data-field', field);
  let currentSource = 'none';
  let currentKey = '';

  function render() {
    badge.classList.toggle('is-frontmatter', currentSource === 'frontmatter');
    badge.classList.toggle('is-edited', currentSource === 'edited');
    badge.hidden = currentSource === 'none';
    if (currentSource === 'frontmatter') {
      const text = `来自笔记属性 ${currentKey}`;
      badge.setText(text);
      badge.setAttribute('title', `发布时从笔记属性 ${currentKey} 读取`);
      badge.setAttribute('aria-label', text);
      return;
    }
    if (currentSource === 'edited') {
      badge.setText('已修改');
      badge.setAttribute('title', '已手动修改，发布时使用当前输入');
      badge.setAttribute('aria-label', '已手动修改');
      return;
    }
    badge.setText('');
    badge.removeAttribute('title');
    badge.removeAttribute('aria-label');
  }

  /**
   * @param {'frontmatter'|'edited'|'none'} nextSource
   * @param {string} [nextKey]
   */
  function setSource(nextSource = 'none', nextKey = '') {
    currentSource = nextSource;
    currentKey = nextKey;
    render();
  }

  function setEdited() {
    setSource('edited');
  }

  setSource(source, key);
  return {
    el: badge,
    setSource,
    setEdited,
  };
}

/**
 * 创建一个轻量的自动填充说明入口；完整示例集中在这里，不散落到字段旁。
 * @param {any} parentEl
 * @param {{ mode?: 'article'|'sticker'|'card', hasFrontmatter?: boolean }} [options]
 */
export function createPublishAutofillHelp(parentEl, options = {}) {
  const mode = options.mode || 'article';
  const hasFrontmatter = options.hasFrontmatter === true;
  const help = getAutofillHelp(mode);
  const details = parentEl.createEl('details', {
    cls: 'wechat-autofill-help',
    attr: { 'data-mode': mode },
  });
  const summary = details.createEl('summary', {
    cls: 'wechat-autofill-help-summary',
    text: hasFrontmatter ? '自动填充' : '用笔记属性自动填充',
  });
  summary.setAttribute('title', help.summaryTitle);

  const body = details.createDiv({ cls: 'wechat-autofill-help-body' });
  body.createDiv({
    cls: 'wechat-autofill-help-intro',
    text: help.intro,
  });
  const example = body.createEl('pre', { cls: 'wechat-autofill-help-example' });
  example.createEl('code', { text: help.example });

  const actions = body.createDiv({ cls: 'wechat-autofill-help-actions' });
  const copyBtn = actions.createEl('button', {
    cls: 'wechat-autofill-help-copy',
    text: '复制示例',
    attr: { type: 'button' },
  });
  copyBtn.onclick = async () => {
    const copied = await writeClipboardText(help.example);
    copyBtn.setText(copied ? '已复制' : '复制失败');
  };

  return details;
}

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- reason: resume typed linting after dynamic Obsidian DOM helper */
