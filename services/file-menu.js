/*
## 核心功能

为 Obsidian 文件菜单（笔记右上角更多菜单与文件浏览器右键/长按菜单）注册统一的预览发布入口。

## 输入

接收 AppleStylePlugin 实例及 Obsidian `file-menu` 事件提供的 Menu 和 TAbstractFile。

## 输出

导出 `FILE_MENU_TITLE`、`isMarkdownNoteFile`、`openFileInConverter` 和 `registerFileMenu`。

## 定位

位于 services/，将菜单过滤、目标笔记复用切换、landing gate 解除与预览刷新逻辑从入口文件 `input.js` 解耦。

## 依赖

关键依赖：`./obsidian-compat.js`、`../views/shared/view-constants.js`。

## 维护规则

- 仅对 Markdown 笔记（`.md`）暴露入口，不污染图片、PDF 或文件夹菜单。
- 目标笔记已打开时复用原标签页，避免覆盖当前/固定（pinned）标签页；新建或切页时传入 `{ active: true }`。
- 明确通过菜单打开时解除转换器 landing gate 并带上当前编辑器缓冲文本，避免停在占位页或回退磁盘旧内容。
*/

import { obsidianApi } from './obsidian-compat.js';
import { APPLE_STYLE_VIEW, APPLE_STYLE_VIEW_TITLE } from '../views/shared/view-constants.js';

const FILE_MENU_TITLE = `打开 ${APPLE_STYLE_VIEW_TITLE}`;

/**
 * @typedef {{ path?: string, extension?: string, children?: unknown[] }} FileLike
 * @typedef {{ markdown: string, sourcePath: string }} SourceOverrideLike
 * @typedef {{
 *   file?: FileLike | null,
 *   editor?: { getValue?: () => string } | null,
 *   getViewType?: () => string,
 * }} ViewLike
 * @typedef {{
 *   pinned?: boolean,
 *   view?: ViewLike | null,
 *   getViewState?: () => { pinned?: boolean } | null | undefined,
 *   openFile?: (file: unknown, openState?: { active?: boolean }) => Promise<void> | void,
 * }} LeafLike
 * @typedef {{
 *   activeLeafRenderTimer?: number | null,
 *   landingPointerArmListener?: EventListener | null,
 *   landingGateActive?: boolean,
 *   landingGateUserInteracted?: boolean,
 *   lastActiveFile?: FileLike | null,
 *   lastResolvedSourcePath?: string,
 *   markAiLayoutSourceSwitch?: (path: string) => void,
 *   updateCurrentDoc?: () => void,
 *   registerScrollSync?: (view: unknown) => void,
 *   convertCurrent?: (force?: boolean, options?: Record<string, unknown>) => Promise<unknown> | unknown,
 * }} ConverterViewLike
 * @typedef {{
 *   on?: (name: string, callback: (...args: unknown[]) => unknown) => unknown,
 *   getActiveFile?: () => FileLike | null | undefined,
 *   getLeaf?: (newLeaf?: boolean | string) => LeafLike | null | undefined,
 *   getMostRecentLeaf?: () => LeafLike | null | undefined,
 *   getLeavesOfType?: (type: string) => LeafLike[],
 *   setActiveLeaf?: (leaf: LeafLike, params?: { focus?: boolean }) => void,
 * }} WorkspaceLike
 * @typedef {{
 *   app?: { workspace?: WorkspaceLike },
 *   registerEvent?: (eventRef: unknown) => void,
 *   openConverter?: () => Promise<void> | void,
 *   getConverterView?: () => unknown,
 * }} FileMenuPluginLike
 * @typedef {{
 *   setTitle: (title: string) => MenuItemLike,
 *   setIcon: (icon: string) => MenuItemLike,
 *   onClick: (callback: () => unknown) => MenuItemLike,
 * }} MenuItemLike
 * @typedef {{ addItem?: (cb: (item: MenuItemLike) => unknown) => unknown }} MenuLike
 */

/**
 * 判断文件菜单目标是否为 Markdown 笔记文件（排除文件夹与非 `.md` 资源）。
 * @param {unknown} file
 * @returns {file is FileLike}
 */
const isMarkdownNoteFile = (file) => {
  if (!file || typeof file !== 'object') return false;
  const candidate = /** @type {FileLike} */ (file);
  if (typeof obsidianApi.TFile === 'function') {
    if (!(file instanceof obsidianApi.TFile)) return false;
  } else if (Array.isArray(candidate.children)) {
    return false;
  }
  return typeof candidate.extension === 'string' && candidate.extension.trim().toLowerCase() === 'md';
};

/**
 * @param {LeafLike | null | undefined} leaf
 * @returns {boolean}
 */
const isPinnedLeaf = (leaf) => Boolean(leaf?.pinned || leaf?.getViewState?.()?.pinned);

/**
 * @param {LeafLike | null | undefined} leaf
 * @returns {boolean}
 */
const isReusableMarkdownLeaf = (leaf) => {
  if (!leaf || isPinnedLeaf(leaf)) return false;
  return leaf.view?.getViewType?.() !== APPLE_STYLE_VIEW;
};

/**
 * 为目标笔记挑选合适的标签页：优先复用已打开的 Markdown tab，其次选非转换器且非 pinned 的 leaf，最后新建 tab。
 * @param {WorkspaceLike} workspace
 * @param {FileLike} file
 * @returns {{ leaf: LeafLike | null, reused: boolean }}
 */
const resolveTargetNoteLeaf = (workspace, file) => {
  const markdownLeaves = typeof workspace.getLeavesOfType === 'function'
    ? workspace.getLeavesOfType('markdown')
    : [];

  if (file.path && Array.isArray(markdownLeaves)) {
    const existingLeaf = markdownLeaves.find((leaf) => leaf?.view?.file?.path === file.path);
    if (existingLeaf) {
      return { leaf: existingLeaf, reused: true };
    }
  }

  const currentLeaf = typeof workspace.getLeaf === 'function' ? workspace.getLeaf(false) : null;
  if (isReusableMarkdownLeaf(currentLeaf)) {
    return { leaf: currentLeaf, reused: false };
  }

  const recentLeaf = typeof workspace.getMostRecentLeaf === 'function' ? workspace.getMostRecentLeaf() : null;
  if (isReusableMarkdownLeaf(recentLeaf)) {
    return { leaf: recentLeaf, reused: false };
  }

  if (Array.isArray(markdownLeaves)) {
    const freeMarkdownLeaf = markdownLeaves.find((leaf) => isReusableMarkdownLeaf(leaf));
    if (freeMarkdownLeaf) {
      return { leaf: freeMarkdownLeaf, reused: false };
    }
  }

  const newTabLeaf = typeof workspace.getLeaf === 'function' ? workspace.getLeaf('tab') : null;
  return { leaf: newTabLeaf || null, reused: false };
};

/**
 * 从与目标笔记匹配的 Markdown 视图读取当前编辑缓冲，避免切换时退回磁盘读到旧内容。
 * @param {LeafLike | null | undefined} leaf
 * @param {FileLike} file
 * @returns {{ sourceView: ViewLike | null, sourceOverride: SourceOverrideLike | null }}
 */
const captureSourceSnapshot = (leaf, file) => {
  const view = leaf?.view;
  if (!view || !file.path || view.file?.path !== file.path) {
    return { sourceView: null, sourceOverride: null };
  }
  const editor = view.editor;
  if (!editor || typeof editor.getValue !== 'function') {
    return { sourceView: view, sourceOverride: null };
  }
  return {
    sourceView: view,
    sourceOverride: {
      markdown: editor.getValue(),
      sourcePath: file.path,
    },
  };
};

/**
 * 取消挂起的 active-leaf 切换定时器、解除 landing gate，并直接按目标笔记触发预览渲染。
 * @param {ConverterViewLike | null | undefined} view
 * @param {FileLike} file
 * @param {ViewLike | null} sourceView
 * @param {SourceOverrideLike | null} sourceOverride
 * @returns {Promise<void>}
 */
const activateFilePreviewInView = async (view, file, sourceView, sourceOverride) => {
  if (!view) return;

  if (view.activeLeafRenderTimer && typeof window !== 'undefined') {
    window.clearTimeout(view.activeLeafRenderTimer);
    view.activeLeafRenderTimer = null;
  }

  if (view.landingPointerArmListener && typeof document !== 'undefined') {
    document.removeEventListener('pointerdown', view.landingPointerArmListener, true);
    document.removeEventListener('keydown', view.landingPointerArmListener, true);
    view.landingPointerArmListener = null;
  }
  view.landingGateActive = false;
  view.landingGateUserInteracted = true;

  if (file.path && file.path !== view.lastResolvedSourcePath && typeof view.markAiLayoutSourceSwitch === 'function') {
    view.markAiLayoutSourceSwitch(file.path);
  }
  view.lastActiveFile = file;
  if (typeof view.updateCurrentDoc === 'function') {
    view.updateCurrentDoc();
  }
  if (sourceView && typeof view.registerScrollSync === 'function') {
    view.registerScrollSync(sourceView);
  }
  if (typeof view.convertCurrent === 'function') {
    await view.convertCurrent(true, {
      showLoading: true,
      loadingText: '正在切换文章预览...',
      loadingDelay: 120,
      sourceOverride,
      activeViewOverride: sourceView,
    });
  }
};

/**
 * 在转换器视图中打开指定 Markdown 笔记。
 * @param {FileMenuPluginLike | null | undefined} plugin
 * @param {FileLike} file
 * @returns {Promise<void>}
 */
const openFileInConverter = async (plugin, file) => {
  if (!plugin || !isMarkdownNoteFile(file)) return;
  const workspace = plugin.app?.workspace;
  const activeFile = typeof workspace?.getActiveFile === 'function' ? workspace.getActiveFile() : null;
  const isAlreadyActive = Boolean(file.path && activeFile?.path && activeFile.path === file.path);

  /** @type {LeafLike | null | undefined} */
  let targetLeaf = null;
  if (workspace) {
    const resolved = resolveTargetNoteLeaf(workspace, file);
    targetLeaf = resolved.leaf;
    if (!isAlreadyActive && targetLeaf) {
      if (resolved.reused) {
        if (typeof workspace.setActiveLeaf === 'function') {
          workspace.setActiveLeaf(targetLeaf, { focus: false });
        }
      } else if (typeof targetLeaf.openFile === 'function') {
        await targetLeaf.openFile(file, { active: true });
      }
    }
  }

  const { sourceView, sourceOverride } = captureSourceSnapshot(targetLeaf, file);

  if (typeof plugin.openConverter === 'function') {
    await plugin.openConverter();
  }

  const converterView = typeof plugin.getConverterView === 'function'
    ? /** @type {ConverterViewLike | null | undefined} */ (plugin.getConverterView())
    : null;
  await activateFilePreviewInView(converterView, file, sourceView, sourceOverride);
};

/**
 * 向 Obsidian `file-menu` 事件注册统一的转换器入口。
 * @param {FileMenuPluginLike | null | undefined} plugin
 * @returns {boolean} 是否成功完成注册
 */
const registerFileMenu = (plugin) => {
  const workspace = plugin?.app?.workspace;
  if (!plugin || typeof plugin.registerEvent !== 'function' || typeof workspace?.on !== 'function') {
    return false;
  }

  plugin.registerEvent(
    workspace.on('file-menu', (menuArg, fileArg) => {
      const menu = /** @type {MenuLike | null | undefined} */ (menuArg);
      if (!menu || typeof menu.addItem !== 'function' || !isMarkdownNoteFile(fileArg)) return;

      menu.addItem((item) => {
        item
          .setTitle(FILE_MENU_TITLE)
          .setIcon('wand')
          .onClick(() => {
            openFileInConverter(plugin, fileArg).catch((error) => {
              console.warn('从文件菜单打开转换器失败:', error);
              if (typeof obsidianApi.Notice === 'function') {
                new obsidianApi.Notice(`打开 ${APPLE_STYLE_VIEW_TITLE} 失败，请重试`);
              }
            });
          });
      });
    })
  );

  return true;
};

export {
  FILE_MENU_TITLE,
  isMarkdownNoteFile,
  openFileInConverter,
  registerFileMenu,
};
