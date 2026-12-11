/*
## 核心功能

卡片发布弹窗的纯 DOM 层：账号、标题、配文、封面裁切预览、页面选择、局部 publishSelection、
进度、错误、uncertain 确认与成功态。

## 输入

AppleStyleView、Modal、账号列表、冻结上下文、初始标题/配文/页选择和提交回调。

## 输出

`renderCardPublishContent()` 返回控制器：读取表单、切换状态、更新进度、成功/失败/取消。
不直接发网络请求，也不写 card session。

## 定位

位于 views/publish-modal/，仅负责 DOM 与局部 UI 状态；动作编排在 card-publish-action.js。

## 依赖

`../apple-style-view-shared.js` 的图标注入；`../../services/card-publish-model.js` 的校验与限制。

## 维护规则

- 页面选择是局部 Set，绝不调用 `applyCardPageSelection`。
- 总页数 >20 时“全选”禁用；提供明确的“选择前 20 页”，不静默截断。
- uncertain 状态必须先勾选确认才能重新提交；running 状态禁用所有输入。
- 所有图标位都配文字；颜色只表达状态，不改变信息结构。
*/

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: Obsidian Modal DOM 与动态账号记录以运行时形状持有 */

import { getObsidianSetIcon } from '../apple-style-view-shared.js';
import {
  CARD_PUBLISH_COVER_CROP_ANCHORS,
  CARD_PUBLISH_COVER_CROP_RATIOS,
  CARD_PUBLISH_MAX_CONTENT_LENGTH,
  CARD_PUBLISH_MAX_IMAGES,
  CARD_PUBLISH_MAX_TITLE_LENGTH,
  CARD_PUBLISH_DEFAULT_COVER_CROP_ANCHOR,
  CARD_PUBLISH_DEFAULT_COVER_CROP_RATIO,
  buildCardPublishCoverCropList,
  getCardPublishPageLabel,
  validateCardPublishInput,
} from '../../services/card-publish-model.js';

/**
 * @param {any} el
 * @param {string} icon
 */
function applyIcon(el, icon) {
  try {
    const setIcon = getObsidianSetIcon();
    if (typeof setIcon === 'function') setIcon(el, icon);
  } catch {
    // 图标不可用时保持文字语义
  }
  el?.setAttribute?.('aria-hidden', 'true');
}

/**
 * 进度宽度是动态值：生产环境用 Obsidian setCssStyles，测试 DOM 回退 setProperty。
 * @param {any} el
 * @param {string} width
 */
function setProgressWidth(el, width) {
  if (typeof el?.setCssStyles === 'function') {
    el.setCssStyles({ width });
    return;
  }
  el?.setAttribute?.('style', `width: ${width}`);
}

/**
 * @param {AppleStyleViewContract} view
 * @param {{
 *   modal: any,
 *   accounts: any[],
 *   context: Record<string, any>,
 *   defaults: { title: string, content: string },
 *   initialSelection: string[],
 *   initialPageFeedback?: string,
 *   outputSummary?: { ratioLabel?: string, pixelLabel?: string, totalPages?: number },
 *   initialUncertain?: boolean,
 *   onSubmit: (values: Record<string, any>, controller: any) => Promise<void>|void,
 *   onCoverPageChange?: (pageId: string) => void,
 * }} options
 */
export function renderCardPublishContent(view, options) {
  const {
    modal,
    accounts,
    context,
    defaults,
    initialSelection,
    initialPageFeedback = '',
    outputSummary = null,
    initialUncertain = false,
    onSubmit,
    onCoverPageChange,
  } = options;
  const allPageIds = Array.isArray(context.allPageIds) ? context.allPageIds.map(String) : [];
  let selected = new Set(
    (Array.isArray(initialSelection) ? initialSelection : [])
      .map(String)
      .filter((pageId) => allPageIds.includes(pageId)),
  );
  if (selected.size === 0) selected = new Set(allPageIds);

  let state = initialUncertain ? 'uncertain' : 'idle';
  let uncertainConfirmed = false;
  let coverCropAnchor = CARD_PUBLISH_DEFAULT_COVER_CROP_ANCHOR;
  let coverPreviewRatio = CARD_PUBLISH_DEFAULT_COVER_CROP_RATIO;
  let coverPreview = null;
  let coverPreviewMessage = '正在生成封面预览...';
  let lastCoverPageId = allPageIds.find((pageId) => selected.has(pageId)) || '';
  let selectedAccountId = '';
  const defaultAccountId = view.plugin?.settings?.defaultAccountId || '';
  selectedAccountId = accounts.some((account) => account.id === defaultAccountId)
    ? defaultAccountId
    : (accounts[0]?.id || '');

  modal.contentEl.empty?.();
  modal.contentEl.addClass?.('icard-publish-content');
  const body = modal.contentEl.createDiv({ cls: 'icard-publish-body' });

  const accountSection = body.createDiv({ cls: 'icard-publish-section icard-publish-account' });
  accountSection.createEl('label', { text: '发布账号', cls: 'icard-publish-label' });
  if (accounts.length === 1) {
    accountSection.createDiv({
      cls: 'icard-publish-account-single',
      text: `${accounts[0].name || '公众号'}（默认）`,
    });
  } else {
    const accountSelect = accountSection.createEl('select', { cls: 'icard-publish-account-select' });
    for (const account of accounts) {
      const option = accountSelect.createEl('option', {
        value: account.id,
        text: account.id === defaultAccountId ? `${account.name}（默认）` : account.name,
      });
      option.selected = account.id === selectedAccountId;
    }
    accountSelect.addEventListener('change', () => {
      selectedAccountId = accountSelect.value;
      updateValidation();
    });
  }

  const titleSection = body.createDiv({ cls: 'icard-publish-section icard-publish-title' });
  const titleHeader = titleSection.createDiv({ cls: 'icard-publish-field-header' });
  titleHeader.createEl('label', { text: '标题', cls: 'icard-publish-label' });
  const titleCount = titleHeader.createSpan({ cls: 'icard-publish-count' });
  const titleCountValue = titleCount.createSpan({ cls: 'icard-publish-count-value' });
  titleCount.createSpan({ text: `/${CARD_PUBLISH_MAX_TITLE_LENGTH} 字` });
  const titleInput = titleSection.createEl('input', {
    type: 'text',
    cls: 'icard-publish-title-input',
    placeholder: '默认使用 frontmatter title、正文 H1 或文件名',
  });
  titleInput.value = String(defaults.title || '');
  titleInput.addEventListener('input', updateValidation);
  const titleError = titleSection.createDiv({ cls: 'icard-publish-field-error' });

  const contentSection = body.createDiv({ cls: 'icard-publish-section icard-publish-content-field' });
  const contentHeader = contentSection.createDiv({ cls: 'icard-publish-field-header' });
  contentHeader.createEl('label', { text: '配文', cls: 'icard-publish-label' });
  const contentCount = contentHeader.createSpan({ cls: 'icard-publish-count' });
  const contentCountValue = contentCount.createSpan({ cls: 'icard-publish-count-value' });
  contentCount.createSpan({ text: `/${CARD_PUBLISH_MAX_CONTENT_LENGTH} 字` });
  const contentInput = contentSection.createEl('textarea', {
    cls: 'icard-publish-content-input',
    placeholder: '默认提取 frontmatter description / excerpt 或正文第一段',
  });
  contentInput.value = String(defaults.content || '');
  contentInput.rows = 4;
  contentInput.addEventListener('input', updateValidation);
  contentSection.createDiv({
    cls: 'icard-publish-hint',
    text: '图片已承载正文；配文只作为摘要，默认 300 字，可编辑。',
  });
  const contentError = contentSection.createDiv({ cls: 'icard-publish-field-error' });

  const coverSection = body.createDiv({ cls: 'icard-publish-section icard-publish-cover' });
  const coverHeader = coverSection.createDiv({ cls: 'icard-publish-field-header' });
  coverHeader.createEl('label', { text: '公众号封面', cls: 'icard-publish-label' });
  coverHeader.createSpan({
    cls: 'icard-publish-cover-note',
    text: '不重新裁图，只设置信息流取景',
  });
  const coverPreviewFrame = coverSection.createDiv({
    cls: 'icard-publish-cover-preview-frame',
  });
  coverPreviewFrame.setAttribute('data-ratio', coverPreviewRatio);
  const coverPreviewImage = coverPreviewFrame.createDiv({
    cls: 'icard-publish-cover-preview-image',
  });
  const coverPreviewEmpty = coverPreviewFrame.createDiv({
    cls: 'icard-publish-cover-preview-empty',
    text: coverPreviewMessage,
  });

  const coverRatioRow = coverSection.createDiv({ cls: 'icard-publish-cover-ratios' });
  const coverRatioButtons = new Map();
  for (const ratio of CARD_PUBLISH_COVER_CROP_RATIOS) {
    const button = coverRatioRow.createEl('button', {
      cls: `icard-publish-cover-ratio${ratio.id === coverPreviewRatio ? ' is-on' : ''}`,
      text: ratio.label,
      attr: {
        type: 'button',
        'data-ratio': ratio.id,
        'aria-pressed': ratio.id === coverPreviewRatio ? 'true' : 'false',
      },
    });
    button.addEventListener('click', () => {
      if (isBusy()) return;
      coverPreviewRatio = ratio.id;
      renderCoverPreview();
    });
    coverRatioButtons.set(ratio.id, button);
  }

  const coverAnchorRow = coverSection.createDiv({ cls: 'icard-publish-cover-anchors' });
  const coverAnchorLabels = Object.freeze({ top: '顶部', center: '居中', bottom: '底部' });
  const coverAnchorButtons = new Map();
  for (const anchor of CARD_PUBLISH_COVER_CROP_ANCHORS) {
    const button = coverAnchorRow.createEl('button', {
      cls: `icard-publish-cover-anchor${anchor === coverCropAnchor ? ' is-on' : ''}`,
      text: coverAnchorLabels[anchor],
      attr: {
        type: 'button',
        'data-anchor': anchor,
        'aria-pressed': anchor === coverCropAnchor ? 'true' : 'false',
      },
    });
    button.addEventListener('click', () => {
      if (isBusy()) return;
      coverCropAnchor = anchor;
      renderCoverPreview();
    });
    coverAnchorButtons.set(anchor, button);
  }
  const coverMeta = coverSection.createDiv({ cls: 'icard-publish-cover-meta' });
  coverSection.createDiv({
    cls: 'icard-publish-hint',
    text: '第 1 张选中页就是封面；裁切只影响公众号信息流里的展示区域。',
  });

  const pagesSection = body.createDiv({ cls: 'icard-publish-section icard-publish-pages' });
  const pagesHeader = pagesSection.createDiv({ cls: 'icard-publish-pages-header' });
  const pagesTitle = pagesHeader.createDiv({ cls: 'icard-publish-pages-title' });
  pagesTitle.createEl('label', { text: '发布页面', cls: 'icard-publish-label' });
  const pageCount = pagesTitle.createSpan({ cls: 'icard-publish-count icard-publish-page-count' });
  const pageActions = pagesHeader.createDiv({ cls: 'icard-publish-page-actions' });
  const selectAllBtn = pageActions.createEl('button', {
    cls: 'icard-publish-select-all',
    text: '全选',
    attr: { type: 'button' },
  });
  const first20Btn = pageActions.createEl('button', {
    cls: 'icard-publish-first-20',
    text: '选择前 20 页',
    attr: { type: 'button' },
  });
  const clearBtn = pageActions.createEl('button', {
    cls: 'icard-publish-clear',
    text: '清空',
    attr: { type: 'button' },
  });
  const pageList = pagesSection.createDiv({ cls: 'icard-publish-page-list' });
  const pageError = pagesSection.createDiv({ cls: 'icard-publish-field-error' });
  const pageFeedback = pagesSection.createDiv({ cls: 'icard-publish-page-feedback' });

  const summary = body.createDiv({ cls: 'icard-publish-summary' });
  const status = body.createDiv({ cls: 'icard-publish-status' });
  const progress = body.createDiv({ cls: 'icard-publish-progress' });
  const progressBar = progress.createDiv({ cls: 'icard-publish-progress-bar' });
  const errorBox = body.createDiv({ cls: 'icard-publish-error' });
  const uncertainBox = body.createDiv({ cls: 'icard-publish-uncertain' });
  uncertainBox.createDiv({
    cls: 'icard-publish-uncertain-title',
    text: '草稿创建结果不确定',
  });
  uncertainBox.createDiv({
    cls: 'icard-publish-uncertain-desc',
    text: '请求可能已经到达微信。请先到公众号草稿箱确认，再决定是否重新创建。',
  });
  const uncertainLabel = uncertainBox.createEl('label', { cls: 'icard-publish-uncertain-check' });
  const uncertainCheck = uncertainLabel.createEl('input', { type: 'checkbox' });
  uncertainLabel.createSpan({ text: '我已确认草稿箱没有该草稿，允许重新创建' });

  const footer = body.createDiv({ cls: 'icard-publish-footer' });
  const cancelBtn = footer.createEl('button', { cls: 'icard-publish-cancel', text: '取消' });
  const createBtn = footer.createEl('button', {
    cls: 'icard-publish-create mod-cta',
    text: '创建草稿',
    attr: { type: 'button' },
  });

  const BUSY_STATES = new Set(['preparing', 'capturing', 'optimizing', 'uploading', 'creatingDraft']);
  const isBusy = () => BUSY_STATES.has(state);
  const orderedSelected = () => allPageIds.filter((pageId) => selected.has(pageId));

  /**
   * @param {Record<string, string>} styles
   */
  function setCoverPreviewStyles(styles) {
    if (typeof coverPreviewImage.setCssStyles === 'function') {
      coverPreviewImage.setCssStyles(styles);
      return;
    }
    for (const [key, value] of Object.entries(styles)) {
      coverPreviewImage.style[key] = value;
    }
  }

  function renderCoverPreview() {
    for (const [ratioId, button] of coverRatioButtons) {
      const on = ratioId === coverPreviewRatio;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    for (const [anchor, button] of coverAnchorButtons) {
      const on = anchor === coverCropAnchor;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    coverPreviewFrame.setAttribute('data-ratio', coverPreviewRatio);

    if (!coverPreview) {
      coverPreviewImage.classList.remove('is-visible');
      coverPreviewEmpty.classList.add('is-visible');
      coverPreviewEmpty.textContent = coverPreviewMessage || '正在生成封面预览...';
      coverMeta.textContent = '';
      return;
    }

    const crop = buildCardPublishCoverCropList({
      width: coverPreview.width,
      height: coverPreview.height,
      anchor: coverCropAnchor,
    }).find((item) => item.ratio === coverPreviewRatio);
    if (!crop) {
      coverPreviewImage.classList.remove('is-visible');
      coverPreviewEmpty.classList.add('is-visible');
      coverPreviewEmpty.textContent = '当前比例无法生成封面预览';
      coverMeta.textContent = '';
      return;
    }

    const visibleWidth = Number(crop.x2) - Number(crop.x1);
    const visibleHeight = Number(crop.y2) - Number(crop.y1);
    const backgroundWidth = (100 / Math.max(visibleWidth, 0.000001)).toFixed(4);
    const backgroundHeight = (100 / Math.max(visibleHeight, 0.000001)).toFixed(4);
    const positionX = visibleWidth >= 1 ? 0 : (Number(crop.x1) / (1 - visibleWidth)) * 100;
    const positionY = visibleHeight >= 1 ? 0 : (Number(crop.y1) / (1 - visibleHeight)) * 100;
    setCoverPreviewStyles({
      backgroundImage: `url("${coverPreview.url}")`,
      backgroundSize: `${backgroundWidth}% ${backgroundHeight}%`,
      backgroundPosition: `${positionX.toFixed(4)}% ${positionY.toFixed(4)}%`,
    });
    coverPreviewImage.classList.add('is-visible');
    coverPreviewEmpty.classList.remove('is-visible');
    const ratioLabel = CARD_PUBLISH_COVER_CROP_RATIOS
      .find((item) => item.id === coverPreviewRatio)?.label || coverPreviewRatio;
    const anchorLabel = coverAnchorLabels[coverCropAnchor];
    coverMeta.textContent = `原图 ${coverPreview.width} × ${coverPreview.height} · ${ratioLabel} · ${anchorLabel}取景 · 可见 ${Math.round(visibleWidth * 100)}% × ${Math.round(visibleHeight * 100)}%`;
  }

  /**
   * @param {{ url: string, width: number, height: number } | null} next
   */
  function setCoverPreview(next) {
    if (!next || !next.url || !(Number(next.width) > 0) || !(Number(next.height) > 0)) {
      coverPreview = null;
      coverPreviewMessage = '封面预览暂不可用，仍会按所选锚点生成裁切信息';
      renderCoverPreview();
      return;
    }
    coverPreview = {
      url: String(next.url),
      width: Number(next.width),
      height: Number(next.height),
    };
    coverPreviewMessage = '';
    renderCoverPreview();
  }

  /**
   * @param {string} message
   */
  function setCoverPreviewMessage(message) {
    coverPreview = null;
    coverPreviewMessage = String(message || '正在生成封面预览...');
    renderCoverPreview();
  }

  function setDisabled(disabled) {
    titleInput.disabled = disabled;
    contentInput.disabled = disabled;
    selectAllBtn.disabled = disabled || allPageIds.length > CARD_PUBLISH_MAX_IMAGES;
    first20Btn.disabled = disabled;
    clearBtn.disabled = disabled;
    uncertainCheck.disabled = disabled;
    for (const button of coverRatioButtons.values()) button.disabled = disabled;
    for (const button of coverAnchorButtons.values()) button.disabled = disabled;
    for (const row of pageList.querySelectorAll('.icard-publish-page-row')) {
      row.disabled = disabled;
    }
    const accountSelect = accountSection.querySelector('.icard-publish-account-select');
    if (accountSelect) accountSelect.disabled = disabled;
  }

  function renderPages() {
    pageList.empty?.();
    const selectedIds = orderedSelected();
    const firstSelected = selectedIds[0] || '';
    pageCount.textContent = `已选 ${selected.size} / ${allPageIds.length} 张`;
    pageCount.classList.toggle('is-error', selected.size > CARD_PUBLISH_MAX_IMAGES);
    pageCount.classList.toggle('is-empty', selected.size === 0);
    selectAllBtn.disabled = isBusy() || allPageIds.length > CARD_PUBLISH_MAX_IMAGES;
    selectAllBtn.title = allPageIds.length > CARD_PUBLISH_MAX_IMAGES
      ? `一次最多 ${CARD_PUBLISH_MAX_IMAGES} 张；请用“选择前 20 页”或手动勾选`
      : '';

    for (const pageId of allPageIds) {
      const on = selected.has(pageId);
      const row = pageList.createEl('button', {
        cls: `icard-publish-page-row${on ? ' is-on' : ''}${pageId === firstSelected ? ' is-cover' : ''}`,
        attr: {
          type: 'button',
          'data-page': pageId,
          'aria-pressed': on ? 'true' : 'false',
        },
      });
      const mark = row.createSpan({ cls: 'icard-publish-page-mark' });
      if (on) applyIcon(mark, 'check');
      row.createSpan({
        cls: 'icard-publish-page-name',
        text: getCardPublishPageLabel(pageId),
      });
      if (pageId === firstSelected) {
        row.createSpan({ cls: 'icard-publish-cover-badge', text: '公众号封面' });
      }
      row.addEventListener('click', () => togglePage(pageId));
    }
    setDisabled(isBusy());
    if (firstSelected !== lastCoverPageId) {
      lastCoverPageId = firstSelected;
      onCoverPageChange?.(firstSelected);
    }
  }

  function togglePage(pageId) {
    if (isBusy()) return;
    pageFeedback.textContent = '';
    if (selected.has(pageId)) {
      selected.delete(pageId);
    } else if (selected.size >= CARD_PUBLISH_MAX_IMAGES) {
      pageFeedback.textContent = `最多选择 ${CARD_PUBLISH_MAX_IMAGES} 张，请先取消一页。`;
      return;
    } else {
      selected.add(pageId);
    }
    renderPages();
    updateValidation();
  }

  function selectAll() {
    if (isBusy()) return;
    if (allPageIds.length > CARD_PUBLISH_MAX_IMAGES) {
      pageFeedback.textContent = `一次最多 ${CARD_PUBLISH_MAX_IMAGES} 张，请选择前 20 页或手动勾选。`;
      return;
    }
    selected = new Set(allPageIds);
    pageFeedback.textContent = '';
    renderPages();
    updateValidation();
  }

  function selectFirst20() {
    if (isBusy()) return;
    selected = new Set(allPageIds.slice(0, CARD_PUBLISH_MAX_IMAGES));
    pageFeedback.textContent = `已选择当前页序的前 ${selected.size} 张（含封面）。`;
    renderPages();
    updateValidation();
  }

  function clearSelection() {
    if (isBusy()) return;
    selected = new Set();
    pageFeedback.textContent = '';
    renderPages();
    updateValidation();
  }

  selectAllBtn.addEventListener('click', selectAll);
  first20Btn.addEventListener('click', selectFirst20);
  clearBtn.addEventListener('click', clearSelection);
  first20Btn.classList.toggle('is-hidden', allPageIds.length <= CARD_PUBLISH_MAX_IMAGES);
  if (allPageIds.length <= CARD_PUBLISH_MAX_IMAGES) first20Btn.hidden = true;
  uncertainCheck.addEventListener('change', () => {
    uncertainConfirmed = uncertainCheck.checked;
    updateValidation();
  });

  function updateValidation() {
    const validation = validateCardPublishInput({
      title: titleInput.value,
      content: contentInput.value,
      selectedPageIds: orderedSelected(),
      allPageIds,
    });
    titleCountValue.textContent = String(validation.titleLength);
    contentCountValue.textContent = String(validation.contentLength);
    titleCountValue.classList.toggle('is-error', Boolean(validation.errors.title));
    contentCountValue.classList.toggle('is-error', Boolean(validation.errors.content));
    titleError.textContent = validation.errors.title;
    titleError.classList.toggle('is-visible', Boolean(validation.errors.title));
    contentError.textContent = validation.errors.content;
    contentError.classList.toggle('is-visible', Boolean(validation.errors.content));
    pageError.textContent = validation.errors.pages;
    pageError.classList.toggle('is-visible', Boolean(validation.errors.pages));
    const output = outputSummary?.ratioLabel && outputSummary?.pixelLabel
      ? `输出 ${outputSummary.ratioLabel} · ${outputSummary.pixelLabel} 像素；`
      : '';
    summary.textContent = validation.pageIds.length > 0
      ? `${output}共 ${allPageIds.length} 页，已选 ${validation.pageIds.length} 张；第 1 张（${getCardPublishPageLabel(validation.coverPageId)}）将作为公众号封面。`
      : `${output}共 ${allPageIds.length} 页，尚未选择任何图片。`;

    const blockedByUncertain = state === 'uncertain' && !uncertainConfirmed;
    let label = '创建草稿';
    if (state === 'success') label = '已创建草稿';
    else if (state === 'uncertain') label = uncertainConfirmed ? '重新创建草稿' : '请先确认草稿箱';
    else if (state === 'failed' || state === 'canceled') label = '重试创建草稿';
    else if (isBusy()) label = '正在创建...';
    else if (validation.errors.pages) label = '图片数量不符合';
    else if (validation.errors.title) label = '标题不符合';
    else if (validation.errors.content) label = '配文不符合';
    createBtn.textContent = label;
    createBtn.disabled = isBusy()
      || state === 'success'
      || !validation.ok
      || blockedByUncertain;
    if (blockedByUncertain) createBtn.title = '请先确认草稿箱没有该草稿';
    else createBtn.title = '';
  }

  function setState(nextState, message = '') {
    state = nextState;
    status.classList.toggle('is-visible', Boolean(message));
    status.textContent = message;
    status.dataset.state = state;
    const busy = isBusy();
    setDisabled(busy);
    if (state !== 'uncertain') {
      uncertainBox.classList.remove('is-visible');
    }
    if (state === 'success') {
      progress.classList.add('is-visible');
      setProgressWidth(progressBar, '100%');
    }
    updateValidation();
  }

  function setProgress(event = {}) {
    const nextState = String(event.stage || '');
    if (BUSY_STATES.has(nextState) && state !== nextState) {
      state = nextState;
      uncertainBox.classList.remove('is-visible');
      errorBox.textContent = '';
      errorBox.classList.remove('is-visible');
      setDisabled(true);
      updateValidation();
    }
    const current = Number(event.current || 0);
    const total = Number(event.total || 0);
    const ratio = total > 0 ? Math.min(1, Math.max(0, current / total)) : 0;
    progress.classList.add('is-visible');
    setProgressWidth(progressBar, `${Math.round(ratio * 100)}%`);
    status.classList.add('is-visible');
    status.dataset.state = event.stage || state;
    if (event.stage === 'preparing') {
      status.textContent = `正在准备卡片（${total} 张）...`;
    } else if (event.stage === 'capturing') {
      status.textContent = `正在捕获第 ${current} / ${total} 页...`;
    } else if (event.stage === 'optimizing') {
      status.textContent = `正在优化第 ${current} / ${total} 张（超过 10MB，转 JPEG）...`;
    } else if (event.stage === 'uploading') {
      status.textContent = `正在上传第 ${current} / ${total} 张...`;
    } else if (event.stage === 'creatingDraft') {
      status.textContent = '正在创建微信图片消息草稿...';
    }
  }

  /**
   * @param {Array<Record<string, any>>} [optimizations]
   */
  function setSuccess(optimizations = []) {
    errorBox.textContent = '';
    errorBox.classList.remove('is-visible');
    uncertainBox.classList.remove('is-visible');
    progress.classList.add('is-visible');
    setProgressWidth(progressBar, '100%');
    const optimizedCount = Array.isArray(optimizations)
      ? optimizations.filter((entry) => entry?.optimized === true).length
      : 0;
    const optimizationNote = optimizedCount > 0
      ? ` 已自动转 JPEG ${optimizedCount} 张以符合 10MB 限制。`
      : '';
    setState(
      'success',
      `已创建微信图片消息草稿。请到公众号后台草稿箱检查并发布。${optimizationNote}`,
    );
  }

  function setUncertain(message) {
    uncertainConfirmed = false;
    uncertainCheck.checked = false;
    uncertainBox.classList.add('is-visible');
    errorBox.textContent = '';
    errorBox.classList.remove('is-visible');
    setState('uncertain', message || '草稿创建结果不确定，请先检查草稿箱。');
  }

  function setFailed(message) {
    uncertainBox.classList.remove('is-visible');
    errorBox.textContent = message || '创建草稿失败';
    errorBox.classList.add('is-visible');
    setState('failed', '创建草稿失败，请检查后重试。');
  }

  function setCanceled(message = '已取消创建草稿。') {
    uncertainBox.classList.remove('is-visible');
    errorBox.textContent = '';
    errorBox.classList.remove('is-visible');
    setState('canceled', message);
  }

  function getValues() {
    return {
      accountId: selectedAccountId,
      title: titleInput.value,
      content: contentInput.value,
      selectedPageIds: orderedSelected(),
      coverCropAnchor,
    };
  }

  const controller = {
    getValues,
    setState,
    setProgress,
    setSuccess,
    setUncertain,
    setFailed,
    setCanceled,
    setCoverPreview,
    setCoverPreviewMessage,
    getCoverSettings: () => ({ anchor: coverCropAnchor, previewRatio: coverPreviewRatio }),
    isBusy,
    getState: () => state,
    dispose: () => {
      coverPreview = null;
    },
  };

  cancelBtn.addEventListener('click', () => {
    modal.close();
  });
  createBtn.addEventListener('click', () => {
    if (createBtn.disabled) return;
    if (state === 'uncertain' && !uncertainConfirmed) return;
    void onSubmit(getValues(), controller);
  });

  renderPages();
  if (initialPageFeedback) {
    pageFeedback.textContent = initialPageFeedback;
  }
  if (initialUncertain) {
    uncertainBox.classList.add('is-visible');
    status.classList.add('is-visible');
    status.textContent = '上一次草稿创建结果不确定，请先检查公众号草稿箱。';
    status.dataset.state = 'uncertain';
  }
  renderCoverPreview();
  updateValidation();
  return controller;
}

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: resume typed linting after modal DOM */
