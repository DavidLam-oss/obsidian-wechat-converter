/*
## 核心功能

卡片发布弹窗的纯 DOM 层：顶部发布目标 tab（微信公众号 / 小红书）、
账号、标题、配文、页面选择、单一进度、错误，以及微信草稿不确定时的核对确认。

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
- 总页数 >上限时隐藏“全选”，只提供“选择前 N 页”；超限同步显示计数与简短行内错误说明。
- 弹窗不展示封面或封面选择；第一张选中页按平台规则直接作为图片消息首图。
- uncertain 状态必须先勾选确认才能重新提交；running 状态禁用所有输入。
- 所有图标位都配文字；颜色只表达状态，不改变信息结构。
*/

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: Obsidian Modal DOM 与动态账号记录以运行时形状持有 */

import { getObsidianSetIcon, isMobileClient } from '../apple-style-view-shared.js';
import {
  CARD_IMAGE_NOTE_MAX_DESC_LENGTH,
  CARD_IMAGE_NOTE_MAX_IMAGES,
  CARD_IMAGE_NOTE_MAX_TITLE_LENGTH,
} from '../../services/card-image-note.js';
import {
  CARD_PUBLISH_MAX_CONTENT_LENGTH,
  CARD_PUBLISH_MAX_IMAGES,
  CARD_PUBLISH_MAX_TITLE_LENGTH,
  getCardPublishPageLabel,
  validateCardPublishInput,
} from '../../services/card-publish-model.js';
import {
  createPublishAutofillHelp,
  createPublishAutofillSourceBadge,
} from './publish-autofill-ui.js';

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
 *   target?: 'wechat'|'xiaohongshu',
 *   accounts: any[],
 *   context: Record<string, any>,
 *   defaults: { title: string, content: string, titleSource?: string, contentSource?: string },
 *   initialSelection: string[],
 *   initialUncertain?: boolean,
 *   onSubmit: (values: Record<string, any>, controller: any) => Promise<void>|void,
 * }} options
 */
export function renderCardPublishContent(view, options) {
  const {
    modal,
    target = 'wechat',
    accounts,
    context,
    defaults,
    initialSelection,
    initialUncertain = false,
    onSubmit,
  } = options;
  const allPageIds = Array.isArray(context.allPageIds) ? context.allPageIds.map(String) : [];
  let selected = new Set(
    (Array.isArray(initialSelection) ? initialSelection : [])
      .map(String)
      .filter((pageId) => allPageIds.includes(pageId)),
  );
  if (selected.size === 0) {
    selected = new Set(allPageIds);
  }

  let state = initialUncertain ? 'uncertain' : 'idle';
  const uncertainByTarget = {
    wechat: Boolean(initialUncertain),
    xiaohongshu: false,
  };
  const uncertainConfirmedByTarget = {
    wechat: false,
    xiaohongshu: false,
  };
  let publishTarget = target === 'xiaohongshu' ? 'xiaohongshu' : 'wechat';
  const mobileClient = isMobileClient(view.app);
  const maxImages = () => publishTarget === 'xiaohongshu' ? CARD_IMAGE_NOTE_MAX_IMAGES : CARD_PUBLISH_MAX_IMAGES;
  const maxTitle = () => publishTarget === 'xiaohongshu' ? CARD_IMAGE_NOTE_MAX_TITLE_LENGTH : CARD_PUBLISH_MAX_TITLE_LENGTH;
  const maxDesc = () => publishTarget === 'xiaohongshu' ? CARD_IMAGE_NOTE_MAX_DESC_LENGTH : CARD_PUBLISH_MAX_CONTENT_LENGTH;
  const isImageNoteSupported = () => {
    if (publishTarget !== 'xiaohongshu') return true;
    if (mobileClient) return false;
    return typeof view.isCardImageNoteSupported === 'function' && view.isCardImageNoteSupported();
  };
  let selectedAccountId = '';
  const defaultAccountId = view.plugin?.settings?.defaultAccountId || '';
  selectedAccountId = accounts.some((account) => account.id === defaultAccountId)
    ? defaultAccountId
    : (accounts[0]?.id || '');

  modal.contentEl.empty?.();
  modal.contentEl.addClass?.('icard-publish-content');
  modal.contentEl.addClass?.('wechat-sync-modal');

  const targetTabs = modal.contentEl.createDiv({
    cls: 'wechat-publish-mode-tabs icard-publish-tabs',
    attr: { role: 'group', 'aria-label': '发布到' },
  });
  const wechatTab = targetTabs.createEl('button', {
    cls: `wechat-publish-mode-tab icard-publish-target-tab${publishTarget === 'wechat' ? ' is-active' : ''}`,
    text: '微信公众号',
    attr: {
      type: 'button',
      'data-target': 'wechat',
      'aria-pressed': publishTarget === 'wechat' ? 'true' : 'false',
    },
  });
  const xhsTab = targetTabs.createEl('button', {
    cls: `wechat-publish-mode-tab icard-publish-target-tab${publishTarget === 'xiaohongshu' ? ' is-active' : ''}`,
    text: mobileClient ? '小红书（需电脑端）' : '小红书',
    attr: {
      type: 'button',
      'data-target': 'xiaohongshu',
      'aria-pressed': publishTarget === 'xiaohongshu' ? 'true' : 'false',
    },
  });

  const body = modal.contentEl.createDiv({ cls: 'icard-publish-body' });

  const targetHint = body.createDiv({
    cls: 'icard-publish-target-hint',
    attr: { role: 'status', 'aria-live': 'polite' },
  });
  const targetHintIcon = targetHint.createSpan({ cls: 'icard-publish-target-hint-icon' });
  applyIcon(targetHintIcon, 'alert-triangle');
  const targetHintText = targetHint.createSpan({ cls: 'icard-publish-target-hint-text' });
  const accountSection = body.createDiv({ cls: 'icard-publish-section icard-publish-account' });
  const updateTargetHint = () => {
    const imageNoteSupported = isImageNoteSupported();
    const hintText = publishTarget === 'xiaohongshu'
      ? imageNoteSupported
        ? ''
        : typeof view.getCardImageNoteHint === 'function'
          ? view.getCardImageNoteHint()
          : mobileClient
            ? '移动端无法连接配套浏览器插件。请在电脑端 Obsidian 与浏览器中使用小红书图文发布。微信公众号图片草稿和本地导出仍可使用。'
            : '当前配套浏览器插件版本不支持小红书图文消息，请升级到最新版本。'
      : '';
    targetHintText.textContent = hintText;
    targetHint.hidden = !hintText;
  };
  const renderTarget = () => {
    accountSection.hidden = publishTarget !== 'wechat';
    for (const tab of [wechatTab, xhsTab]) {
      const active = tab.getAttribute('data-target') === publishTarget;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    titleLimit.textContent = `/${maxTitle()}`;
    descLimit.textContent = `/${maxDesc()}`;
    renderPages();
    updateTargetHint();
    const showUncertain = uncertainByTarget[publishTarget] === true && !isBusy();
    uncertainBox.classList.toggle('is-visible', showUncertain);
    uncertainCheck.checked = uncertainConfirmedByTarget[publishTarget] === true;
    if (showUncertain) {
      applyUncertainCopy(publishTarget);
    }
    updateValidation();
  };

  accountSection.createEl('label', { text: '账号', cls: 'icard-publish-label' });
  if (accounts.length === 1) {
    accountSection.createDiv({
      cls: 'wechat-sync-account-single icard-publish-account-single',
      text: `${accounts[0].name || '公众号'} (默认)`,
    });
  } else {
    const accountSelect = accountSection.createEl('select', {
      cls: 'wechat-account-select icard-publish-account-select',
    });
    for (const account of accounts) {
      const option = accountSelect.createEl('option', {
        value: account.id,
        text: account.id === defaultAccountId ? `${account.name} (默认)` : account.name,
      });
      option.selected = account.id === selectedAccountId;
    }
    accountSelect.addEventListener('change', () => {
      selectedAccountId = accountSelect.value;
      updateValidation();
    });
  }
  accountSection.hidden = publishTarget !== 'wechat';
  const selectTarget = (nextTarget) => {
    if (isBusy() || nextTarget === publishTarget) return;
    publishTarget = nextTarget === 'xiaohongshu' ? 'xiaohongshu' : 'wechat';
    renderTarget();
  };
  wechatTab.addEventListener('click', () => selectTarget('wechat'));
  xhsTab.addEventListener('click', () => selectTarget('xiaohongshu'));

  const titleSection = body.createDiv({ cls: 'icard-publish-section icard-publish-title' });
  const titleHeader = titleSection.createDiv({ cls: 'icard-publish-field-header' });
  const titleLabelRow = titleHeader.createDiv({ cls: 'wechat-field-label-row' });
  titleLabelRow.createEl('label', { text: '标题', cls: 'icard-publish-label' });
  const titleSourceBadge = createPublishAutofillSourceBadge(titleLabelRow, {
    field: 'title',
    source: defaults.titleSource === 'frontmatter' ? 'frontmatter' : 'none',
    key: 'title',
  });
  const titleCount = titleHeader.createSpan({ cls: 'icard-publish-count' });
  const titleCountValue = titleCount.createSpan({ cls: 'icard-publish-count-value' });
  const titleLimit = titleCount.createSpan({ text: `/${maxTitle()}` });
  const titleInput = titleSection.createEl('input', {
    type: 'text',
    cls: 'icard-publish-title-input',
    placeholder: '默认使用 frontmatter title、正文 H1 或文件名',
  });
  titleInput.value = String(defaults.title || '');
  titleInput.addEventListener('input', () => {
    titleSourceBadge.setEdited();
    updateValidation();
  });
  const titleError = titleSection.createDiv({
    cls: 'icard-publish-field-error',
    attr: { id: 'icard-publish-title-error' },
  });
  titleInput.setAttribute('aria-describedby', 'icard-publish-title-error');

  const contentSection = body.createDiv({ cls: 'icard-publish-section icard-publish-content-field' });
  const contentHeader = contentSection.createDiv({ cls: 'icard-publish-field-header' });
  const contentLabelRow = contentHeader.createDiv({ cls: 'wechat-field-label-row' });
  contentLabelRow.createEl('label', { text: '配文', cls: 'icard-publish-label' });
  const contentSourceKey = defaults.contentSource === 'description'
    ? 'description'
    : (defaults.contentSource === 'excerpt' ? 'excerpt' : '');
  const contentSourceBadge = createPublishAutofillSourceBadge(contentLabelRow, {
    field: 'content',
    source: contentSourceKey ? 'frontmatter' : 'none',
    key: contentSourceKey,
  });
  const contentCount = contentHeader.createSpan({ cls: 'icard-publish-count' });
  const contentCountValue = contentCount.createSpan({ cls: 'icard-publish-count-value' });
  const descLimit = contentCount.createSpan({ text: `/${maxDesc()}` });
  const contentInput = contentSection.createEl('textarea', {
    cls: 'icard-publish-content-input',
    placeholder: '默认提取 frontmatter description / excerpt 或正文第一段',
  });
  contentInput.value = String(defaults.content || '');
  contentInput.rows = 4;
  contentInput.addEventListener('input', () => {
    contentSourceBadge.setEdited();
    updateValidation();
  });
  const contentError = contentSection.createDiv({
    cls: 'icard-publish-field-error',
    attr: { id: 'icard-publish-content-error' },
  });
  contentInput.setAttribute('aria-describedby', 'icard-publish-content-error');

  createPublishAutofillHelp(body, {
    mode: 'card',
    hasFrontmatter: defaults.titleSource === 'frontmatter' || Boolean(contentSourceKey),
  });

  const selectionSection = body.createDiv({
    cls: 'icard-publish-section icard-publish-selection icard-publish-pages',
  });
  const pagesHeader = selectionSection.createDiv({ cls: 'icard-publish-pages-header' });
  const pagesTitle = pagesHeader.createDiv({ cls: 'icard-publish-pages-title' });
  pagesTitle.createEl('span', { text: '发布页面', cls: 'icard-publish-label' });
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
  const pageError = selectionSection.createDiv({
    cls: 'icard-publish-field-error',
    attr: { id: 'icard-publish-pages-error' },
  });

  const pageList = selectionSection.createDiv({
    cls: 'icard-publish-page-list',
    attr: { 'aria-describedby': 'icard-publish-pages-error' },
  });
  const progressPanel = body.createDiv({ cls: 'icard-publish-progress-panel' });
  const status = progressPanel.createDiv({ cls: 'icard-publish-status' });
  status.setAttribute('aria-live', 'polite');
  const progress = progressPanel.createDiv({ cls: 'icard-publish-progress' });
  const progressBar = progress.createDiv({ cls: 'icard-publish-progress-bar' });
  const errorBox = body.createDiv({ cls: 'icard-publish-error' });
  const uncertainBox = body.createDiv({ cls: 'icard-publish-uncertain' });
  const uncertainTitle = uncertainBox.createDiv({
    cls: 'icard-publish-uncertain-title',
    text: '',
  });
  const uncertainDescription = uncertainBox.createDiv({
    cls: 'icard-publish-uncertain-desc',
    text: '',
  });
  const uncertainLabel = uncertainBox.createEl('label', { cls: 'icard-publish-uncertain-check' });
  const uncertainCheck = uncertainLabel.createEl('input', { type: 'checkbox' });
  uncertainLabel.createSpan({ text: '我已确认草稿箱没有该草稿，允许重新创建' });

  const footer = modal.contentEl.createDiv({ cls: 'wechat-modal-buttons icard-publish-footer' });
  const cancelBtn = footer.createEl('button', { cls: 'icard-publish-cancel', text: '取消' });
  const createBtn = footer.createEl('button', {
    cls: 'icard-publish-create mod-cta',
    text: '创建草稿',
    attr: { type: 'button' },
  });

  const BUSY_STATES = new Set(['preparing', 'capturing', 'optimizing', 'uploading', 'creatingDraft', 'enqueuing']);
  const isBusy = () => BUSY_STATES.has(state);
  const orderedSelected = () => allPageIds.filter((pageId) => selected.has(pageId));

  function setDisabled(disabled) {
    wechatTab.disabled = disabled;
    xhsTab.disabled = disabled;
    titleInput.disabled = disabled;
    contentInput.disabled = disabled;
    selectAllBtn.disabled = disabled;
    first20Btn.disabled = disabled;
    clearBtn.disabled = disabled;
    uncertainCheck.disabled = disabled;
    for (const row of pageList.querySelectorAll('.icard-publish-page-row')) {
      row.disabled = disabled;
    }
    const accountSelect = accountSection.querySelector('.icard-publish-account-select');
    if (accountSelect) accountSelect.disabled = disabled;
  }

  function updatePageCountAndActions() {
    const maximum = maxImages();
    const hasMorePagesThanLimit = allPageIds.length > maximum;
    selectAllBtn.classList.toggle('is-hidden', hasMorePagesThanLimit);
    selectAllBtn.hidden = hasMorePagesThanLimit;
    first20Btn.classList.toggle('is-hidden', !hasMorePagesThanLimit);
    first20Btn.hidden = !hasMorePagesThanLimit;
    first20Btn.textContent = `选择前 ${maximum} 页`;
    pageCount.textContent = `已选 ${selected.size}/${maximum}`;
    pageCount.classList.toggle('is-error', selected.size > maximum);
    pageCount.classList.toggle('is-empty', selected.size === 0);
    pageCount.setAttribute(
      'aria-label',
      selected.size > maximum
        ? `已选 ${selected.size} 张，超过 ${maximum} 张上限`
        : `已选 ${selected.size} 张`,
    );
    selectAllBtn.disabled = isBusy();
  }

  function renderPages() {
    pageList.empty?.();
    updatePageCountAndActions();

    for (const pageId of allPageIds) {
      const on = selected.has(pageId);
      const row = pageList.createEl('button', {
        cls: `icard-publish-page-row${on ? ' is-on' : ''}`,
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
      row.addEventListener('click', () => togglePage(pageId));
    }
    setDisabled(isBusy());
  }

  function togglePage(pageId) {
    if (isBusy()) return;
    const nextOn = !selected.has(pageId);
    if (nextOn) {
      selected.add(pageId);
    } else {
      selected.delete(pageId);
    }
    const row = Array.from(pageList.querySelectorAll('.icard-publish-page-row'))
      .find((el) => el.getAttribute('data-page') === pageId);
    if (row) {
      row.classList.toggle('is-on', nextOn);
      row.setAttribute('aria-pressed', nextOn ? 'true' : 'false');
      const mark = row.querySelector('.icard-publish-page-mark');
      if (mark) {
        mark.empty?.();
        if (nextOn) applyIcon(mark, 'check');
      }
      updatePageCountAndActions();
    } else {
      renderPages();
    }
    updateValidation();
  }

  function selectAll() {
    if (isBusy()) return;
    selected = new Set(allPageIds);
    renderPages();
    updateValidation();
  }

  function selectFirst20() {
    if (isBusy()) return;
    selected = new Set(allPageIds.slice(0, maxImages()));
    renderPages();
    updateValidation();
  }

  function clearSelection() {
    if (isBusy()) return;
    selected = new Set();
    renderPages();
    updateValidation();
  }

  selectAllBtn.addEventListener('click', selectAll);
  first20Btn.addEventListener('click', selectFirst20);
  clearBtn.addEventListener('click', clearSelection);
  uncertainCheck.addEventListener('change', () => {
    uncertainConfirmedByTarget[publishTarget] = uncertainCheck.checked;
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
    const imageNote = publishTarget === 'xiaohongshu';
    const titleOverLimit = validation.titleLength > maxTitle();
    const contentOverLimit = validation.contentLength > maxDesc();
    const pagesOverLimit = validation.pageIds.length > maxImages();
    const titleErrorText = !validation.titleLength
      ? '标题不能为空'
      : (titleOverLimit ? `标题不能超过 ${maxTitle()} 字` : '');
    const contentErrorText = !validation.contentLength && !imageNote
      ? '配文不能为空'
      : (contentOverLimit ? `配文不能超过 ${maxDesc()} 字` : '');
    const pageErrorText = !validation.pageIds.length
      ? '至少选择 1 张图片'
      : (pagesOverLimit ? `最多选择 ${maxImages()} 页` : '');
    titleCount.classList.toggle('is-error', titleOverLimit);
    titleCount.classList.toggle('is-empty', validation.titleLength === 0);
    contentCount.classList.toggle('is-error', contentOverLimit);
    contentCount.classList.toggle('is-empty', validation.contentLength === 0);
    titleInput.setAttribute('aria-invalid', titleErrorText ? 'true' : 'false');
    contentInput.setAttribute('aria-invalid', contentErrorText ? 'true' : 'false');
    pageList.setAttribute('aria-invalid', pageErrorText ? 'true' : 'false');
    titleError.textContent = titleErrorText;
    titleError.classList.toggle('is-visible', Boolean(titleErrorText));
    titleError.classList.remove('is-a11y-only');
    contentError.textContent = contentErrorText;
    contentError.classList.toggle('is-visible', Boolean(contentErrorText));
    contentError.classList.remove('is-a11y-only');
    pageError.textContent = pageErrorText;
    pageError.classList.toggle('is-visible', Boolean(pageErrorText));
    pageError.classList.remove('is-a11y-only');

    const blockedByUncertain = uncertainByTarget[publishTarget] === true
      && !uncertainConfirmedByTarget[publishTarget];
    const targetInvalid = publishTarget === 'wechat' && accounts.length === 0
      || publishTarget === 'xiaohongshu' && !isImageNoteSupported();
    createBtn.textContent = publishTarget === 'wechat' ? '创建草稿' : '投递小红书图文草稿';
    createBtn.disabled = isBusy()
      || state === 'success'
      || !validation.pageIds.length
      || (imageNote ? Boolean(titleErrorText || contentErrorText || pageErrorText) : !validation.ok)
      || targetInvalid
      || blockedByUncertain;
  }

  function setState(nextState, message = '') {
    state = nextState;
    progressPanel.classList.toggle('is-active', isBusy());
    status.classList.toggle('is-visible', Boolean(message));
    status.textContent = message;
    status.dataset.state = state;
    const busy = isBusy();
    setDisabled(busy);
    if (state !== 'uncertain') {
      uncertainBox.classList.remove('is-visible');
    }
    if (state === 'success') {
      progressPanel.classList.add('is-visible');
      setProgressWidth(progressBar, '100%');
    }
    updateValidation();
  }

  let progressTotal = 0;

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
    progressPanel.classList.toggle('is-active', isBusy());
    const current = Number(event.current || 0);
    const total = Number(event.total || 0);
    if (total > 0) progressTotal = total;
    const safeCurrent = Math.max(0, Math.min(current, progressTotal || current));
    const ratio = progressTotal > 0 ? safeCurrent / progressTotal : 0;
    progressPanel.classList.add('is-visible');
    status.classList.add('is-visible');
    status.dataset.state = event.stage || state;
    if (event.stage === 'preparing') {
      setProgressWidth(progressBar, '0%');
      status.textContent = `正在准备 ${total} 张图片...`;
    } else if (event.stage === 'capturing') {
      setProgressWidth(progressBar, `${Math.round(ratio * 100)}%`);
      status.textContent = `正在处理第 ${current} / ${total} 张...`;
    } else if (event.stage === 'optimizing') {
      setProgressWidth(progressBar, `${Math.round(ratio * 100)}%`);
      status.textContent = publishTarget === 'xiaohongshu'
        ? `正在处理第 ${current} / ${total} 张...`
        : `正在压缩第 ${current} / ${total} 张...`;
    } else if (event.stage === 'uploading') {
      setProgressWidth(progressBar, `${Math.round(ratio * 100)}%`);
      status.textContent = `正在上传第 ${current} / ${total} 张...`;
    } else if (event.stage === 'creatingDraft') {
      setProgressWidth(progressBar, '100%');
      status.textContent = '正在创建草稿...';
    } else if (event.stage === 'enqueuing') {
      setProgressWidth(progressBar, '100%');
      status.textContent = '正在发送小红书图文任务...';
    }
  }

  /**
   * @param {Array<Record<string, any>>} [optimizations]
   * @param {{ message?: string }} [options]
   * @returns {string}
   */
  function setSuccess(optimizations = [], options = {}) {
    uncertainByTarget[publishTarget] = false;
    uncertainConfirmedByTarget[publishTarget] = false;
    errorBox.textContent = '';
    errorBox.classList.remove('is-visible');
    uncertainBox.classList.remove('is-visible');
    progressPanel.classList.add('is-visible');
    setProgressWidth(progressBar, '100%');
    const optimizedCount = Array.isArray(optimizations)
      ? optimizations.filter((entry) => entry?.optimized === true).length
      : 0;
    const optimizationNote = optimizedCount > 0
      ? ` 已自动转 JPEG ${optimizedCount} 张以符合 10MB 限制。`
      : '';
    const message = options.message || `已创建微信图片消息草稿。请到公众号后台草稿箱检查并发布。${optimizationNote}`;
    setState('success', message);
    return message;
  }

  function applyUncertainCopy(targetKind) {
    const imageNote = targetKind === 'xiaohongshu';
    uncertainTitle.textContent = imageNote ? '图文草稿结果待确认' : '草稿创建结果不确定';
    uncertainDescription.textContent = imageNote
      ? '任务可能已在浏览器端写入。请先在插件任务或小红书草稿箱核对，再决定是否重新投递。'
      : '请求可能已经到达微信。请先到公众号草稿箱确认，再决定是否重新创建。';
    uncertainLabel.querySelector('span')?.setText?.(imageNote
      ? '我已确认图文草稿尚未写入，允许重新投递'
      : '我已确认草稿箱没有该草稿，允许重新创建');
  }

  function setUncertain(targetKind = publishTarget) {
    const targetKey = targetKind === 'xiaohongshu' ? 'xiaohongshu' : 'wechat';
    uncertainByTarget[targetKey] = true;
    uncertainConfirmedByTarget[targetKey] = false;
    if (targetKey === publishTarget) {
      uncertainCheck.checked = false;
      applyUncertainCopy(targetKey);
      uncertainBox.classList.add('is-visible');
    }
    errorBox.textContent = '';
    errorBox.classList.remove('is-visible');
    progressPanel.classList.remove('is-visible');
    setState('uncertain', '');
  }

  function setFailed(message) {
    uncertainByTarget[publishTarget] = false;
    uncertainConfirmedByTarget[publishTarget] = false;
    uncertainBox.classList.remove('is-visible');
    errorBox.textContent = message || '创建草稿失败';
    errorBox.classList.add('is-visible');
    progressPanel.classList.remove('is-visible');
    setState('failed', '');
  }

  function setCanceled(message = '已取消创建草稿。') {
    uncertainBox.classList.remove('is-visible');
    errorBox.textContent = '';
    errorBox.classList.remove('is-visible');
    setState('canceled', message);
  }

  function getValues() {
    return {
      target: publishTarget,
      accountId: selectedAccountId,
      title: titleInput.value,
      content: contentInput.value,
      selectedPageIds: orderedSelected(),
    };
  }

  const controller = {
    getValues,
    getTarget: () => publishTarget,
    setState,
    setProgress,
    setSuccess,
    setUncertain,
    setFailed,
    setCanceled,
    isBusy,
    getState: () => state,
    refreshTargetHint: updateTargetHint,
  };

  cancelBtn.addEventListener('click', () => {
    modal.close();
  });
  createBtn.addEventListener('click', () => {
    if (createBtn.disabled) return;
    if (uncertainByTarget[publishTarget] === true && !uncertainConfirmedByTarget[publishTarget]) return;
    void onSubmit(getValues(), controller);
  });

  renderPages();
  if (initialUncertain) {
    setUncertain('wechat');
  }
  updateValidation();
  renderTarget();
  return controller;
}

/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- reason: resume typed linting after modal DOM */
