/*
## 核心功能
离屏准备小红书图文、微信卡片和微信贴图，确认后一次性投递。
## 输入
绑定到目标笔记的隔离视图、标题、配文和从 1 开始的页码（包含封面）。
## 输出
仅返回图片数量和一次性提交函数，不返回图片数据或微信素材标识。
## 定位
Agent CLI 的图文草稿服务，不操作侧栏、导出目录或设置。
## 依赖
卡片排版和发布桥、图文素材编码、微信图片草稿服务。
## 维护规则
全部素材必须在写入前验证；写入结果不确定时不得自动重试。
*/
import { deriveCoverFields } from './card-cover-model.js';
import { releasePageStyle } from './card-render-assembly.js';
import { createCardPublishDraftSession } from './card-publish-draft.js';
import { optimizeCardPublishImage } from './card-publish-image.js';
import { CARD_PUBLISH_MAX_IMAGE_BYTES, validateCardPublishInput } from './card-publish-model.js';
import {
  CARD_IMAGE_NOTE_MAX_TOTAL_BYTES, CARD_IMAGE_NOTE_MAX_TRANSPORT_BYTES,
  createCardImageNoteAssets, getCardImageNoteThemeId, getCardImageNoteTransportBytes, validateCardImageNoteInput,
} from './card-image-note.js';
import {
  extractMarkdownImageSources, STICKER_MAX_IMAGES, STICKER_MAX_CONTENT_LENGTH, STICKER_MAX_TITLE_LENGTH,
} from './sticker-extractor.js';
import { syncStickerDraft } from './wechat-sync.js';

/**
 * @typedef {'xiaohongshu'|'wechat-cards'|'wechat-sticker'} AgentImageKind
 * @typedef {{title: string, desc: string, pages?: number[], markdown?: string}} ImageOptions
 * @typedef {{account?: WechatAccountLike, bridge?: Pick<WechatSyncBridgeServiceLike, 'enqueueSyncArticle'>, beforeWrite: () => Promise<void>, connectionId?: string}} SubmitOptions
 * @typedef {{status: 'draft_saved'|'rejected'} | {status: 'accepted', syncId: string}} ImageReceipt
 * @typedef {Pick<AppleStyleViewContract, 'getPublishContextFile'|'getCardSessions'|'runCardLayoutPipeline'|'createCardPublishContext'|'runCardPublishBridge'|'assertCardPublishLayoutCurrent'|'encodeCardImageNotePage'|'srcToBlob'> & {
 *   app: {vault: Pick<VaultLike, 'read'>}, containerEl: Pick<HTMLElement, 'ownerDocument'>,
 *   plugin: {settings: {ai?: Partial<AiSettingsLike>}},
 *   createCardPublishApi: (account: WechatAccountLike) => Pick<import('./wechat-api.js').WechatAPI, 'uploadCover'|'createImageDraft'>
 * }} ImageView
 */

/** @template Item @param {Item[]} items @param {number[]} [pages] */
const selectPages = (items, pages) => {
  if (pages === undefined) return items;
  if (!Array.isArray(pages) || !pages.length || new Set(pages).size !== pages.length
    || Array.from(pages).some(page => !Number.isSafeInteger(page) || page < 1 || page > items.length)) {
    throw new Error('INVALID_PAGES');
  }
  return pages.map(page => items[page - 1]);
};

/** @param {Blob} blob @param {CardPublishPage} [page] */
const validateImage = async (blob, page) => {
  if (!blob?.size || blob.size > CARD_PUBLISH_MAX_IMAGE_BYTES) throw new Error('INVALID_IMAGE_SIZE');
  const bytes = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  const valid = (blob.type === 'image/png' && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte))
    || (blob.type === 'image/jpeg' && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    || (!page && blob.type === 'image/gif' && [71, 73, 70, 56].every((byte, index) => bytes[index] === byte));
  if (!valid) throw new Error('INVALID_IMAGE_FORMAT');
  const bitmap = await createImageBitmap(blob);
  try {
    if (!bitmap.width || !bitmap.height || (page && (page.width !== bitmap.width || page.height !== bitmap.height))) {
      throw new Error('INVALID_IMAGE_DIMENSIONS');
    }
  } finally {
    bitmap.close();
  }
};

/** @param {ImageView} view @param {string} sourcePath @param {string} markdown @param {ImageOptions} options @param {boolean} xhs */
const captureCards = async (view, sourcePath, markdown, options, xhs) => {
  /** @type {unknown} */
  const child = Object.create(view);
  const isolated = /** @type {ImageView & Pick<AppleStyleViewContract, 'cardPreviewPendingInput'|'cardPreviewOutcome'|'cardSessionRegistry'|'cardResourceBudget'>} */ (child);
  isolated.cardPreviewPendingInput = { markdown, sourcePath, sourcePathKey: sourcePath };
  isolated.cardPreviewOutcome = null;
  isolated.cardSessionRegistry = null;
  isolated.cardResourceBudget = null;
  const registry = isolated.getCardSessions();
  /** @type {unknown} */
  let resources;
  try {
    const session = registry.getSession(sourcePath);
    session.setCoverSeed(deriveCoverFields({ markdown, sourcePath, defaults: view.plugin.settings.ai }));
    const outcome = await isolated.runCardLayoutPipeline({ layoutKey: session.currentLayoutKey(), isStale: () => false });
    resources = outcome.resources;
    isolated.cardPreviewOutcome = outcome;
    const result = isolated.createCardPublishContext();
    if (!result.ok || result.context.sourcePath !== sourcePath || result.context.markdown !== markdown) throw new Error('LAYOUT_FAILED');
    const { context } = result;
    const pageIds = selectPages(context.allPageIds, options.pages);
    if (new Set(pageIds).size !== pageIds.length) throw new Error('INVALID_PAGES');
    if (xhs) {
      try {
        validateCardImageNoteInput({ ...options, images: pageIds });
      } catch {
        throw new Error('INVALID_CARD_INPUT');
      }
    } else if (!validateCardPublishInput({ title: options.title, content: options.desc, selectedPageIds: pageIds, allPageIds: context.allPageIds }).ok) {
      throw new Error('INVALID_CARD_INPUT');
    }
    /** @type {CardPublishPage[]} */
    const images = [];
    let total = 0;
    const captured = await isolated.runCardPublishBridge(context, {
      pageIds,
      async onPage(item) {
        if (item.ordinal !== images.length + 1 || item.pageId !== pageIds[images.length]) throw new Error('INVALID_CAPTURE');
        const page = { ...item, fingerprint: `${item.ordinal}::${item.fingerprint}` };
        if (xhs) {
          const encoded = await view.encodeCardImageNotePage(page.blob, {
            imageCount: pageIds.length,
            ordinal: page.ordinal,
            themeId: getCardImageNoteThemeId(context),
            document: view.containerEl.ownerDocument,
          });
          page.blob = encoded.blob;
          page.bytes = encoded.finalBytes;
          page.width = encoded.width;
          page.height = encoded.height;
        } else if (page.blob.size > CARD_PUBLISH_MAX_IMAGE_BYTES) {
          const optimized = await optimizeCardPublishImage(page.blob, { document: view.containerEl.ownerDocument });
          page.blob = optimized.blob;
          page.bytes = page.blob.size;
        }
        total += page.blob.size;
        if (xhs && total > CARD_IMAGE_NOTE_MAX_TOTAL_BYTES) throw new Error('IMAGES_TOO_LARGE');
        await validateImage(page.blob, page);
        images.push(page);
      },
    });
    isolated.assertCardPublishLayoutCurrent(context);
    if (!captured.ok || captured.count !== pageIds.length || images.length !== pageIds.length) throw new Error('INCOMPLETE_CAPTURE');
    return images;
  } finally {
    if (resources && typeof resources === 'object' && 'release' in resources && typeof resources.release === 'function') {
      const snapshot = /** @type {{release: () => void}} */ (resources);
      snapshot.release();
    }
    registry.disposeAll();
    releasePageStyle(view.containerEl.ownerDocument, isolated);
  }
};

/**
 * @param {ImageView} view
 * @param {AgentImageKind} kind
 * @param {ImageOptions} options
 * @returns {Promise<{count: number, submit: (input: SubmitOptions) => Promise<ImageReceipt>}>}
 */
export const prepareAgentImages = async (view, kind, options) => {
  const { title, desc, pages } = options;
  if (typeof title !== 'string' || !title.trim() || typeof desc !== 'string'
    || !['xiaohongshu', 'wechat-cards', 'wechat-sticker'].includes(kind)) throw new Error('INVALID_INPUT');
  const file = view.getPublishContextFile();
  if (!file?.path) throw new Error('INVALID_NOTE');
  const markdown = options.markdown ?? await view.app.vault.read(file);
  if (!markdown.trim()) throw new Error('EMPTY_NOTE');
  const xhs = kind === 'xiaohongshu';
  const cards = kind === 'wechat-sticker' ? [] : await captureCards(view, file.path, markdown, { title, desc, pages }, xhs);
  const assets = xhs ? await createCardImageNoteAssets(cards) : [];
  if (xhs && getCardImageNoteTransportBytes(assets, { title, desc }) > CARD_IMAGE_NOTE_MAX_TRANSPORT_BYTES) throw new Error('IMAGES_TOO_LARGE');
  if (xhs) cards.length = 0;
  /** @type {Blob[]} */
  const stickers = [];
  if (kind === 'wechat-sticker') {
    const sources = selectPages(extractMarkdownImageSources(markdown), pages);
    if (!sources.length || sources.length > STICKER_MAX_IMAGES || Array.from(title.trim()).length > STICKER_MAX_TITLE_LENGTH
      || Array.from(desc).length > STICKER_MAX_CONTENT_LENGTH) throw new Error('INVALID_STICKER_INPUT');
    for (const source of sources) {
      const blob = await view.srcToBlob(source);
      await validateImage(blob);
      stickers.push(blob);
    }
  }
  let used = false;
  return {
    count: assets.length || cards.length || stickers.length,
    async submit({ account, bridge, beforeWrite, connectionId }) {
      if (used) throw new Error('ALREADY_SUBMITTED');
      used = true;
      if (xhs) {
        if (!bridge?.enqueueSyncArticle) throw new Error('BRIDGE_UNAVAILABLE');
        await beforeWrite();
        const result = await bridge.enqueueSyncArticle({
          ...(connectionId ? { expectedConnectionId: connectionId } : {}),
          platforms: ['xiaohongshu'], source: 'obsidian', publishFormat: 'image_note', title: title.trim(), desc,
          assets, cover: `asset://${assets[0].id}`, timeoutMs: 120000, quotaPolicy: 'block',
        });
        if (result && typeof result === 'object' && 'accepted' in result && result.accepted === false) {
          return { status: 'rejected' };
        }
        if (!result || typeof result !== 'object' || !('accepted' in result) || result.accepted !== true
          || !('syncId' in result) || typeof result.syncId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(result.syncId.trim())) {
          throw new Error('NEEDS_VERIFICATION');
        }
        return { status: 'accepted', syncId: result.syncId.trim() };
      }
      if (!account?.id || !account.appId || !account.appSecret) throw new Error('NOT_AUTHORIZED');
      await beforeWrite();
      const api = view.createCardPublishApi(account);
      if (kind === 'wechat-cards') {
        const session = createCardPublishDraftSession({ account, api, title: title.trim(), content: desc.trim(), expectedTotal: cards.length });
        for (const page of cards) await session.addImage(page);
        const draft = await session.createDraft();
        if (!draft.mediaId.trim()) throw new Error('NEEDS_VERIFICATION');
      } else {
        const imageMediaIds = [];
        for (const blob of stickers) {
          const uploaded = await api.uploadCover(blob);
          if (typeof uploaded.media_id !== 'string' || !uploaded.media_id.trim()) throw new Error('UPLOAD_FAILED');
          imageMediaIds.push(uploaded.media_id.trim());
        }
        const draft = await syncStickerDraft({ account, api, title: title.trim(), content: desc.trim(), imageMediaIds });
        if (!draft.mediaId.trim()) throw new Error('NEEDS_VERIFICATION');
      }
      return { status: 'draft_saved' };
    },
  };
};
