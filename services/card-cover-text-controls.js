/*
## 核心功能

小红书卡片封面文字交互控制器（参考 WeChat Tool Cover.tsx 的百分比自由拖拽）：
- 标题（`.icard-cover-title`）与摘要（`.icard-cover-excerpt`）各自独立拖拽位移；
- 位移按封面渲染宽高的百分比计算，自动适配预览缩放（zoom），导出时按逻辑像素等比还原；
- 拖拽边界动态钳制在封面画布内（并兜底限制于 [-85, 85]），防止文字被拖出画布；
- 支持双击原地编辑文字与手动换行（`Enter` 换行、`Esc` 取消、失焦提交）；
- 在混合模式（`mixed`）和霓虹主题（`neon`）下阻止事件冒泡，避免误拖背景配图。

## 输入

- `coverPageEl`: 封面页 DOM 根元素（`.icard-cover`）
- `onCommit`: 变更提交回调 `(change: Partial<CardCoverFields>) => void`

## 输出

- `attachCoverTextControls(coverPageEl, onCommit)`: 挂载文字拖拽与双击编辑，返回销毁函数；
- `attachCoverInteractions(coverPageEl, onCommit)`: 同时挂载配图 Pan/Zoom 与文字交互，返回统一销毁函数。

## 定位

位于 services/，纯 DOM 事件控制器与坐标运算层（与 card-cover-pan-zoom.js 同层）。

## 依赖

`./card-cover-pan-zoom.js`。

## 维护规则

- 严格遵守扫描守卫规则，使用 window.setTimeout / window.clearTimeout 与安全 DOM 操作。
- 交互态 class（`is-dragging` / `is-editing`）仅存在于预览 DOM，导出走 fresh 装配不受影响。
*/

import { attachCoverImagePanZoom } from './card-cover-pan-zoom.js';

const MIN_OFFSET_PCT = -85;
const MAX_OFFSET_PCT = 85;
const DRAG_THRESHOLD_PX = 3;
const LONG_PRESS_DELAY_MS = 250;
const SCROLL_THRESHOLD_PX = 8;

/** @param {number} value */
function roundOffset(value) {
  return Math.min(MAX_OFFSET_PCT, Math.max(MIN_OFFSET_PCT, Math.round(value * 10) / 10));
}

/**
 * 读取元素相对于封面逻辑尺寸的当前百分比偏移。
 * @param {HTMLElement} el
 * @returns {{ x: number, y: number }}
 */
function readCurrentOffset(el) {
  const x = parseFloat(el.dataset.offsetX || '0');
  const y = parseFloat(el.dataset.offsetY || '0');
  return {
    x: Number.isFinite(x) ? roundOffset(x) : 0,
    y: Number.isFinite(y) ? roundOffset(y) : 0,
  };
}

/**
 * 根据封面逻辑尺寸把百分比偏移应用为像素 transform（预览缩放下由父级 scale 自动联动）。
 * @param {HTMLElement} coverPageEl
 * @param {HTMLElement} el
 * @param {{ x: number, y: number }} offset
 */
function applyOffsetVisual(coverPageEl, el, offset) {
  const logicalWidth = parseFloat(coverPageEl.style.getPropertyValue('--icard-page-width'))
    || coverPageEl.offsetWidth
    || 375;
  const logicalHeight = parseFloat(coverPageEl.style.getPropertyValue('--icard-page-height'))
    || coverPageEl.offsetHeight
    || 500;
  if (offset.x === 0 && offset.y === 0) {
    el.style.removeProperty('transform');
    return;
  }
  const pxX = Math.round(((offset.x / 100) * logicalWidth) * 10) / 10;
  const pxY = Math.round(((offset.y / 100) * logicalHeight) * 10) / 10;
  el.style.setProperty('transform', `translate(${pxX}px, ${pxY}px)`);
}

/**
 * 按渲染矩形动态计算拖拽安全边界，尽量保证标题/摘要不完全滑出封面可视区。
 * @param {DOMRect | null} coverRect
 * @param {DOMRect | null} elRect
 * @param {{ x: number, y: number }} startOffset
 */
function computeOffsetBounds(coverRect, elRect, startOffset) {
  if (!coverRect || !elRect || coverRect.width <= 0 || coverRect.height <= 0 || elRect.width <= 0 || elRect.height <= 0) {
    return {
      minX: MIN_OFFSET_PCT,
      maxX: MAX_OFFSET_PCT,
      minY: MIN_OFFSET_PCT,
      maxY: MAX_OFFSET_PCT,
    };
  }
  // 留出 8px 视觉余地（换算为相对封面宽高的百分比），允许用户贴近边缘摆放但不会跑出封面
  const padX = Math.min(4, (8 / coverRect.width) * 100);
  const padY = Math.min(4, (8 / coverRect.height) * 100);
  const minDeltaX = ((coverRect.left - elRect.left) / coverRect.width) * 100 + padX;
  const maxDeltaX = ((coverRect.right - elRect.right) / coverRect.width) * 100 - padX;
  const minDeltaY = ((coverRect.top - elRect.top) / coverRect.height) * 100 + padY;
  const maxDeltaY = ((coverRect.bottom - elRect.bottom) / coverRect.height) * 100 - padY;

  const rawMinX = Math.max(MIN_OFFSET_PCT, startOffset.x + Math.min(minDeltaX, maxDeltaX));
  const rawMaxX = Math.min(MAX_OFFSET_PCT, startOffset.x + Math.max(minDeltaX, maxDeltaX));
  const rawMinY = Math.max(MIN_OFFSET_PCT, startOffset.y + Math.min(minDeltaY, maxDeltaY));
  const rawMaxY = Math.min(MAX_OFFSET_PCT, startOffset.y + Math.max(minDeltaY, maxDeltaY));

  return {
    minX: rawMinX <= rawMaxX ? rawMinX : MIN_OFFSET_PCT,
    maxX: rawMinX <= rawMaxX ? rawMaxX : MAX_OFFSET_PCT,
    minY: rawMinY <= rawMaxY ? rawMinY : MIN_OFFSET_PCT,
    maxY: rawMinY <= rawMaxY ? rawMaxY : MAX_OFFSET_PCT,
  };
}

/**
 * 读取 contentEditable 文本并规整换行符（兼容 jsdom 与 Chromium）。
 * @param {HTMLElement} el
 * @returns {string}
 */
function readEditablePlainText(el) {
  const raw = typeof el.innerText === 'string' && el.innerText.length > 0
    ? el.innerText
    : (el.textContent || '');
  return raw.replace(/\r\n?/g, '\n').trim();
}

/**
 * 为封面页的标题与摘要挂载自由拖拽定位 + 双击原地编辑换行能力。
 * @param {HTMLElement | null | undefined} coverPageEl
 * @param {((change: Record<string, unknown>) => void) | null | undefined} onCommit
 * @returns {(() => void) | null}
 */
export function attachCoverTextControls(coverPageEl, onCommit) {
  if (!coverPageEl || !(coverPageEl instanceof HTMLElement)) return null;

  /** @type {Array<{ el: HTMLElement, textKey: 'title' | 'excerpt', offsetKey: 'titleOffset' | 'excerptOffset' }>} */
  const targets = [];
  const titleEl = coverPageEl.querySelector('.icard-cover-title');
  if (titleEl instanceof HTMLElement) {
    targets.push({ el: titleEl, textKey: 'title', offsetKey: 'titleOffset' });
  }
  const excerptEl = coverPageEl.querySelector('.icard-cover-excerpt');
  if (excerptEl instanceof HTMLElement) {
    targets.push({ el: excerptEl, textKey: 'excerpt', offsetKey: 'excerptOffset' });
  }
  if (targets.length === 0) return null;

  /** @type {Array<() => void>} */
  const cleanups = [];

  for (const target of targets) {
    const { el, textKey, offsetKey } = target;
    el.classList.add('icard-cover-text-editable');

    let isEditing = false;
    let isDragging = false;
    let didMove = false;
    let originalText = '';
    let startClientX = 0;
    let startClientY = 0;
    let startOffset = readCurrentOffset(el);
    let currentOffset = { ...startOffset };
    let bounds = {
      minX: MIN_OFFSET_PCT,
      maxX: MAX_OFFSET_PCT,
      minY: MIN_OFFSET_PCT,
      maxY: MAX_OFFSET_PCT,
    };
    /** @type {((ev: MouseEvent) => void) | null} */
    let activeMouseMove = null;
    /** @type {(() => void) | null} */
    let activeMouseUp = null;
    /** @type {number | null} */
    let longPressTimer = null;
    /** @type {'idle' | 'pending' | 'panning'} */
    let touchMode = 'idle';
    let lastTouchEndTime = 0;

    const clearLongPress = () => {
      if (longPressTimer) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    const stopMouseDrag = () => {
      if (activeMouseMove) window.removeEventListener('mousemove', activeMouseMove);
      if (activeMouseUp) window.removeEventListener('mouseup', activeMouseUp);
      activeMouseMove = null;
      activeMouseUp = null;
    };

    const commitOffset = () => {
      el.dataset.offsetX = String(currentOffset.x);
      el.dataset.offsetY = String(currentOffset.y);
      onCommit?.({ [offsetKey]: { x: currentOffset.x, y: currentOffset.y } });
    };

    /**
     * @param {number} clientX
     * @param {number} clientY
     */
    const beginDragAt = (clientX, clientY) => {
      startClientX = clientX;
      startClientY = clientY;
      startOffset = readCurrentOffset(el);
      currentOffset = { ...startOffset };
      const coverRect = coverPageEl.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      bounds = computeOffsetBounds(coverRect, elRect, startOffset);
      didMove = false;
    };

    /** @param {number} clientX @param {number} clientY */
    const updateDragTo = (clientX, clientY) => {
      const dx = clientX - startClientX;
      const dy = clientY - startClientY;
      if (!didMove && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return false;
      didMove = true;
      const coverRect = coverPageEl.getBoundingClientRect();
      const width = Math.max(coverRect.width || 375, 1);
      const height = Math.max(coverRect.height || 500, 1);
      const dxPct = (dx / width) * 100;
      const dyPct = (dy / height) * 100;
      currentOffset = {
        x: roundOffset(Math.min(bounds.maxX, Math.max(bounds.minX, startOffset.x + dxPct))),
        y: roundOffset(Math.min(bounds.maxY, Math.max(bounds.minY, startOffset.y + dyPct))),
      };
      applyOffsetVisual(coverPageEl, el, currentOffset);
      return true;
    };

    /** @param {MouseEvent} e */
    const onMouseDown = (e) => {
      if (isEditing) {
        e.stopPropagation();
        return;
      }
      if (e.button !== 0) return;
      if (Date.now() - lastTouchEndTime < 600) return;
      // 阻止冒泡，防止 mixed/neon 模式下触发背景配图 Pan
      e.stopPropagation();

      isDragging = true;
      beginDragAt(e.clientX, e.clientY);

      /** @param {MouseEvent} ev */
      const onMouseMove = (ev) => {
        if (!isDragging || isEditing) return;
        if (updateDragTo(ev.clientX, ev.clientY)) {
          ev.preventDefault();
          el.classList.add('is-dragging');
        }
      };

      const onMouseUp = () => {
        if (!isDragging) return;
        isDragging = false;
        el.classList.remove('is-dragging');
        stopMouseDrag();
        if (didMove) {
          commitOffset();
        }
      };

      activeMouseMove = onMouseMove;
      activeMouseUp = onMouseUp;
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
    };

    const finishEditing = (save) => {
      if (!isEditing) return;
      isEditing = false;
      el.classList.remove('is-editing');
      el.removeAttribute('contenteditable');
      if (!save) {
        el.textContent = originalText;
        return;
      }
      const nextText = readEditablePlainText(el);
      if (textKey === 'title' && !nextText) {
        // 标题不允许清空（空标题会导致封面失效），回退原值
        el.textContent = originalText;
        return;
      }
      el.textContent = nextText;
      if (nextText !== originalText) {
        onCommit?.({ [textKey]: nextText });
      }
    };

    /** @param {MouseEvent} e */
    const onDoubleClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isEditing) return;
      stopMouseDrag();
      isDragging = false;
      el.classList.remove('is-dragging');

      isEditing = true;
      originalText = (el.textContent || '').replace(/\r\n?/g, '\n');
      el.classList.add('is-editing');
      el.setAttribute('contenteditable', 'plaintext-only');
      // 某些环境不支持 plaintext-only，回退 true 确保可编辑
      if (!el.isContentEditable) {
        el.setAttribute('contenteditable', 'true');
      }
      if (typeof el.focus === 'function') el.focus();
    };

    const onBlur = () => {
      finishEditing(true);
    };

    /** @param {KeyboardEvent} e */
    const onKeyDown = (e) => {
      if (!isEditing) return;
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        finishEditing(false);
        el.blur?.();
      }
    };

    /** @param {TouchEvent} e */
    const onTouchStart = (e) => {
      if (isEditing) {
        e.stopPropagation();
        return;
      }
      if (e.touches.length !== 1) {
        clearLongPress();
        touchMode = 'idle';
        return;
      }
      e.stopPropagation();
      const touch = e.touches[0];
      beginDragAt(touch.clientX, touch.clientY);
      touchMode = 'pending';
      clearLongPress();
      longPressTimer = window.setTimeout(() => {
        longPressTimer = null;
        if (touchMode === 'pending') {
          touchMode = 'panning';
          el.classList.add('is-dragging');
        }
      }, LONG_PRESS_DELAY_MS);
    };

    /** @param {TouchEvent} e */
    const onTouchMove = (e) => {
      if (touchMode === 'pending') {
        if (e.touches.length !== 1) {
          clearLongPress();
          touchMode = 'idle';
          return;
        }
        const touch = e.touches[0];
        if (Math.hypot(touch.clientX - startClientX, touch.clientY - startClientY) > SCROLL_THRESHOLD_PX) {
          clearLongPress();
          touchMode = 'idle';
        }
        return;
      }
      if (touchMode === 'panning' && e.touches.length === 1) {
        e.preventDefault();
        e.stopPropagation();
        const touch = e.touches[0];
        updateDragTo(touch.clientX, touch.clientY);
      }
    };

    const onTouchEnd = () => {
      clearLongPress();
      lastTouchEndTime = Date.now();
      const wasPanning = touchMode === 'panning';
      touchMode = 'idle';
      el.classList.remove('is-dragging');
      if (wasPanning && didMove) {
        commitOffset();
      }
    };

    /** @param {boolean} suppressed */
    const setImageHintSuppressed = (suppressed) => {
      coverPageEl.classList.toggle('is-text-interacting', suppressed);
    };

    const onMouseEnter = () => setImageHintSuppressed(true);
    const onMouseLeave = () => {
      if (!isDragging && !isEditing) setImageHintSuppressed(false);
    };

    /** @param {MouseEvent} e */
    const onClick = (e) => {
      if (isEditing || didMove) {
        e.stopPropagation();
        didMove = false;
      }
    };

    el.addEventListener('mousedown', onMouseDown);
    el.addEventListener('mouseenter', onMouseEnter);
    el.addEventListener('mouseleave', onMouseLeave);
    el.addEventListener('dblclick', onDoubleClick);
    el.addEventListener('click', onClick);
    el.addEventListener('blur', onBlur);
    el.addEventListener('keydown', onKeyDown);
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);

    cleanups.push(() => {
      stopMouseDrag();
      clearLongPress();
      setImageHintSuppressed(false);
      el.classList.remove('icard-cover-text-editable', 'is-dragging', 'is-editing');
      el.removeAttribute('contenteditable');
      el.removeEventListener('mousedown', onMouseDown);
      el.removeEventListener('mouseenter', onMouseEnter);
      el.removeEventListener('mouseleave', onMouseLeave);
      el.removeEventListener('dblclick', onDoubleClick);
      el.removeEventListener('click', onClick);
      el.removeEventListener('blur', onBlur);
      el.removeEventListener('keydown', onKeyDown);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    });
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}

/**
 * 统一挂载封面配图 Pan/Zoom 与文字拖拽/编辑控制器，供预览视图单点清理。
 * @param {HTMLElement | null | undefined} coverPageEl
 * @param {((change: Record<string, unknown>) => void) | null | undefined} onCommit
 * @returns {(() => void) | null}
 */
export function attachCoverInteractions(coverPageEl, onCommit) {
  const cleanupImage = attachCoverImagePanZoom(coverPageEl, (change) => {
    onCommit?.(change);
  });
  const cleanupText = attachCoverTextControls(coverPageEl, onCommit);
  if (!cleanupImage && !cleanupText) return null;
  return () => {
    cleanupImage?.();
    cleanupText?.();
  };
}
