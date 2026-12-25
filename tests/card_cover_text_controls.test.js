/*
## 核心功能

覆盖小红书卡片封面文字自由拖拽位移、手动换行与原地双击编辑的回归测试：
- 封面模型：titleOffset / excerptOffset 归一化、边界钳制、引用保护与换行保留
- 封面渲染：默认 (0, 0) 零内联 transform、非零偏移按逻辑尺寸转 px、CSS white-space: pre-line
- 交互控制器：鼠标拖拽位移（含缩放比例换算）、不误触发背景图 Pan、双击原地编辑与 Escape 取消、销毁清理
- 缓存持久化：rememberNoteCoverState / getRememberedNoteCoverState 保存与读取文字偏移
*/

import { describe, it, expect, vi } from 'vitest';
import {
  EMPTY_COVER_FIELDS,
  normalizeCoverFields,
  hasCustomCoverTextOffset,
} from '../services/card-cover-model.js';
import { assembleCardCoverPage, RATIO_PRESETS } from '../services/card-render-assembly.js';
import { getCardTheme, buildCardPageCss } from '../services/card-themes.js';
import { attachCoverImagePanZoom } from '../services/card-cover-pan-zoom.js';
import {
  attachCoverTextControls,
  attachCoverInteractions,
} from '../services/card-cover-text-controls.js';
import {
  rememberNoteCoverState,
  getRememberedNoteCoverState,
} from '../services/card-ai-image-storage.js';
import { createNoteCardSession } from '../services/card-session.js';

function makeRect({ left = 0, top = 0, width = 375, height = 500 } = {}) {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => {},
  };
}

describe('card-cover-model：文字偏移与手动换行', () => {
  it('保留标题和摘要中的手动换行，并将 CRLF 规整为 LF', () => {
    const fields = normalizeCoverFields({
      title: '  第一行标题\r\n第二行标题  ',
      excerpt: '句一\r句二\n句三  ',
    }, EMPTY_COVER_FIELDS);
    expect(fields.title).toBe('第一行标题\n第二行标题');
    expect(fields.excerpt).toBe('句一\n句二\n句三');
  });

  it('归一化 titleOffset / excerptOffset 并钳制到 [-85, 85]、保留一位小数', () => {
    const fields = normalizeCoverFields({
      titleOffset: { x: 120, y: -12.36 },
      excerptOffset: { x: -99, y: 4.44 },
    }, EMPTY_COVER_FIELDS);
    expect(fields.titleOffset).toEqual({ x: 85, y: -12.4 });
    expect(fields.excerptOffset).toEqual({ x: -85, y: 4.4 });
    expect(hasCustomCoverTextOffset(fields.titleOffset)).toBe(true);
    expect(hasCustomCoverTextOffset({ x: 0, y: 0 })).toBe(false);
  });

  it('偏移值未变化时复用 base 引用，避免会话层误判为脏变更', () => {
    const session = createNoteCardSession({ sourcePath: 'demo.md' });
    session.setCoverSeed({ title: '测试标题', excerpt: '测试摘要' });
    const first = session.applyCoverFields({ titleOffset: { x: 10, y: -5 } });
    expect(first.changed).toBe(true);
    const keyAfterFirst = session.currentLayoutKey();
    const second = session.applyCoverFields({ titleOffset: { x: 10, y: -5 } });
    expect(second.changed).toBe(false);
    expect(session.currentLayoutKey()).toBe(keyAfterFirst);
  });
});

describe('card-render-assembly / card-themes：偏移渲染与换行样式', () => {
  const theme = getCardTheme('simple-white');

  it('默认 (0, 0) 不写入内联 transform，非零偏移按比例逻辑尺寸转换为 px', () => {
    const defaultPage = assembleCardCoverPage({
      theme,
      fields: normalizeCoverFields({ title: '默认标题', excerpt: '默认摘要' }),
      size: RATIO_PRESETS['3:4'],
      document,
    });
    const defaultTitle = /** @type {HTMLElement} */ (defaultPage.querySelector('.icard-cover-title'));
    expect(defaultTitle.style.transform).toBe('');
    expect(defaultTitle.dataset.offsetX).toBe('0');
    expect(defaultTitle.dataset.offsetY).toBe('0');

    const movedPage = assembleCardCoverPage({
      theme,
      fields: normalizeCoverFields({
        title: '第一行\n第二行',
        excerpt: '摘要第一行\n第二行',
        titleOffset: { x: 10, y: -10 },
        excerptOffset: { x: -20, y: 5 },
      }),
      size: RATIO_PRESETS['3:4'],
      document,
    });
    const movedTitle = /** @type {HTMLElement} */ (movedPage.querySelector('.icard-cover-title'));
    const movedExcerpt = /** @type {HTMLElement} */ (movedPage.querySelector('.icard-cover-excerpt'));
    expect(movedTitle.textContent).toBe('第一行\n第二行');
    expect(movedTitle.style.transform).toBe('translate(37.5px, -50px)');
    expect(movedExcerpt.style.transform).toBe('translate(-75px, 25px)');
  });

  it('主题样式为封面标题与摘要开启 white-space: pre-line', () => {
    const css = buildCardPageCss(theme);
    expect(css).toMatch(/\.icard-cover-title\s*\{[^}]*white-space:\s*pre-line;/);
    expect(css).toMatch(/\.icard-cover-excerpt\s*\{[^}]*white-space:\s*pre-line;/);
  });

  it('渐变蓝与深海蓝主题在融入主题版式下，标题装饰条居中对齐', () => {
    const blueCss = buildCardPageCss(getCardTheme('gradient-blue'));
    expect(blueCss).toMatch(/\.icard-cover--gradient-blue\.icard-cover--adaptive \.icard-cover-title::after\s*\{[^}]*margin:\s*10px auto 0;/);

    const oceanCss = buildCardPageCss(getCardTheme('ocean'));
    expect(oceanCss).toMatch(/\.icard-cover--ocean\.icard-cover--adaptive \.icard-cover-title::after\s*\{[^}]*margin:\s*8px auto 0;/);
  });
});

describe('card-cover-text-controls：拖拽位移与双击原地编辑', () => {
  function setupCover({ mixed = false } = {}) {
    const theme = getCardTheme('simple-white');
    const coverPage = assembleCardCoverPage({
      theme,
      fields: normalizeCoverFields({
        title: '标题原文',
        excerpt: '摘要原文',
        coverMode: mixed ? 'mixed' : 'none',
        coverImage: mixed ? 'https://example.com/bg.jpg' : '',
      }),
      size: RATIO_PRESETS['3:4'],
      document,
    });
    // 模拟 0.5x 预览缩放（rendered 187.5 x 250，逻辑 375 x 500）
    coverPage.getBoundingClientRect = () => makeRect({ left: 0, top: 0, width: 200, height: 250 });
    const titleEl = /** @type {HTMLElement} */ (coverPage.querySelector('.icard-cover-title'));
    const excerptEl = /** @type {HTMLElement} */ (coverPage.querySelector('.icard-cover-excerpt'));
    titleEl.getBoundingClientRect = () => makeRect({ left: 50, top: 100, width: 100, height: 30 });
    excerptEl.getBoundingClientRect = () => makeRect({ left: 50, top: 150, width: 100, height: 24 });
    return { coverPage, titleEl, excerptEl };
  }

  it('拖拽标题按封面渲染百分比换算偏移并提交 titleOffset', () => {
    const { coverPage, titleEl } = setupCover();
    const onCommit = vi.fn();
    const cleanup = attachCoverTextControls(coverPage, onCommit);

    titleEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 80, clientY: 110 }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 85 }));
    window.dispatchEvent(new MouseEvent('mouseup'));

    // dx = +20/200 = +10%, dy = -25/250 = -10%
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith({ titleOffset: { x: 10, y: -10 } });
    expect(titleEl.style.transform).toBe('translate(37.5px, -50px)');
    expect(titleEl.classList.contains('is-dragging')).toBe(false);

    cleanup?.();
    expect(titleEl.classList.contains('icard-cover-text-editable')).toBe(false);
  });

  it('小幅点击不超过阈值时不触发偏移提交', () => {
    const { coverPage, titleEl } = setupCover();
    const onCommit = vi.fn();
    const cleanup = attachCoverTextControls(coverPage, onCommit);

    titleEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 80, clientY: 110 }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 81, clientY: 111 }));
    window.dispatchEvent(new MouseEvent('mouseup'));

    expect(onCommit).not.toHaveBeenCalled();
    cleanup?.();
  });

  it('mixed 模式下拖拽标题不会误触发背景配图 Pan', () => {
    const { coverPage, titleEl } = setupCover({ mixed: true });
    const bg = /** @type {HTMLElement} */ (coverPage.querySelector('.icard-cover-bg'));
    bg.dataset.posX = '50';
    bg.dataset.posY = '50';

    const onCommit = vi.fn();
    const cleanup = attachCoverInteractions(coverPage, onCommit);

    titleEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 80, clientY: 110 }));
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 110 }));
    window.dispatchEvent(new MouseEvent('mouseup'));

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith({ titleOffset: { x: 10, y: 0 } });
    expect(bg.dataset.posX).toBe('50');
    expect(bg.dataset.posY).toBe('50');

    // 直接测试 pan-zoom 自身也忽略来自标题区域的事件
    const imageCommit = vi.fn();
    const cleanupImg = attachCoverImagePanZoom(coverPage, imageCommit);
    titleEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 80, clientY: 110 }));
    expect(coverPage.classList.contains('is-dragging')).toBe(false);

    cleanup?.();
    cleanupImg?.();
  });

  it('双击标题支持原地编辑并失焦提交，Escape 取消回退原文本', () => {
    const { coverPage, titleEl, excerptEl } = setupCover();
    const onCommit = vi.fn();
    const cleanup = attachCoverTextControls(coverPage, onCommit);

    // 1. 双击标题 -> 修改 -> blur 提交
    titleEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    expect(titleEl.classList.contains('is-editing')).toBe(true);
    titleEl.textContent = '新标题第一行\n第二行';
    titleEl.dispatchEvent(new Event('blur'));
    expect(onCommit).toHaveBeenCalledWith({ title: '新标题第一行\n第二行' });
    expect(titleEl.classList.contains('is-editing')).toBe(false);

    // 2. 双击摘要 -> 修改 -> Escape 取消
    onCommit.mockClear();
    excerptEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    excerptEl.textContent = '不应保存的内容';
    excerptEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(excerptEl.textContent).toBe('摘要原文');
    expect(onCommit).not.toHaveBeenCalled();

    // 3. 标题清空后失焦自动回退原文，不提交空标题
    titleEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    titleEl.textContent = '   ';
    titleEl.dispatchEvent(new Event('blur'));
    expect(titleEl.textContent).toBe('新标题第一行\n第二行');
    expect(onCommit).not.toHaveBeenCalled();

    cleanup?.();
  });
});

describe('card-ai-image-storage：持久化文字偏移', () => {
  it('rememberNoteCoverState 保存并读取 titleOffset / excerptOffset', () => {
    const view = { plugin: {}, app: null };
    rememberNoteCoverState(view, 'note.md', {
      coverImage: '',
      coverMode: 'none',
      titleOffset: { x: 12.5, y: -8 },
      excerptOffset: { x: 0, y: 6.5 },
    });
    const cached = getRememberedNoteCoverState(view, 'note.md');
    expect(cached?.titleOffset).toEqual({ x: 12.5, y: -8 });
    expect(cached?.excerptOffset).toEqual({ x: 0, y: 6.5 });
    expect(cached).not.toHaveProperty('title');
    expect(cached).not.toHaveProperty('excerpt');

    rememberNoteCoverState(view, 'copy.md', {
      coverImage: '',
      coverMode: 'none',
      title: '手动\n换行标题',
      excerpt: '自定义\n摘要',
      titleOffset: { x: 0, y: 0 },
      excerptOffset: { x: 0, y: 0 },
    });
    const copyCached = getRememberedNoteCoverState(view, 'copy.md');
    expect(copyCached?.title).toBe('手动\n换行标题');
    expect(copyCached?.excerpt).toBe('自定义\n摘要');
  });
});
