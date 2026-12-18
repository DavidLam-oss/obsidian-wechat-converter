/*
## 核心功能

组装可复用的微信草稿服务并处理发布弹窗交互。

## 输入

接收视图状态、账号设置、文章元数据、同步结果和用户在弹窗中的操作。

## 输出

输出 `wechatSyncActionMethods` 和 `createViewDraftService`，供发布弹窗与禁用目录清理的自动化流程复用。

## 定位

位于 views/publish-modal/，负责发布弹窗 UI 层；API 调用委托 services/。

## 依赖

关键依赖：`../apple-style-view-shared.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 views/publish-modal 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import {
  createWechatSyncService,
  resolveSyncAccount,
  toSyncFriendlyMessage,
  setDraftAssociation,
  WechatAPI,
  Notice,
  toReadableError,
  isRecord,
} from '../apple-style-view-shared.js';
import { createBodyStickerImageItem } from '../../services/sticker-image-items.js';
import { resolveStickerMediaIds } from '../../services/sticker-media-resolver.js';
import { getStickerPublishState } from '../../services/sticker-publish-state.js';
import { syncStickerDraft } from '../../services/wechat-sync.js';

const WECHAT_SYNC_SUCCESS_NOTICE = '同步成功！请前往微信公众号后台草稿箱查看';
const WECHAT_UPDATE_SUCCESS_NOTICE = '更新成功！微信草稿已更新';

/**
 * @param {AppleStyleViewContract} view
 * @param {WechatAccountLike} account
 * @param {'native' | 'ai'} layoutMode
 * @param {{ allowCleanup?: boolean }} [options]
 * @returns {WechatSyncServiceLike}
 */
export function createViewDraftService(view, account, layoutMode, { allowCleanup = true } = {}) {
  if (!view.videoUploadCache) {
    view.videoUploadCache = new Map();
  }

  return /** @type {WechatSyncServiceLike} */ (createWechatSyncService({
    createApi: (appId, appSecret, proxyUrl) => new WechatAPI(appId, appSecret, proxyUrl, view.plugin.settings.clientId),
    srcToBlob: (src) => view.srcToBlob(String(src || '')),
    coverUploadCache: view.coverUploadCache,
    videoUploadCache: view.videoUploadCache,
    processAllImages: (html, api, progressCallback, options) => view.processAllImages(String(html || ''), requireUploadApi(api), progressCallback, options),
    processMathFormulas: (html, api, progressCallback) => view.processMathFormulas(
      String(html || ''),
      requireUploadApi(api),
      progressCallback,
      {
        cacheNamespace: account.id || '',
        themeContext: view.buildMathCacheContext?.({ layoutMode }) || '',
        width: 800,
      },
    ),
    prepareHtmlForDraft: (html) => view.prepareHtmlForWechatDraft(String(html || ''), { layoutMode }),
    cleanHtmlForDraft: (html) => view.cleanHtmlForDraft(String(html || '')),
    cleanupConfiguredDirectory: allowCleanup
      ? (file) => view.cleanupConfiguredDirectory(isRecord(file) ? /** @type {TFileLike} */ (file) : null)
      : () => Promise.resolve(null),
    getFirstImageFromArticle: () => view.getFirstImageFromArticle(),
  }));
}

/** @param {import('../../services/wechat-sync.js').WechatDraftApiLike} api */
function requireUploadApi(api) {
  if (!('uploadImage' in api) || typeof api.uploadImage !== 'function') throw new Error('微信图片上传接口不可用');
  return /** @type {Pick<WechatApiContract, 'uploadImage'>} */ (api);
}

/** @type {WechatSyncActionMethodsContract & ThisType<AppleStyleViewContract>} */
const wechatSyncActionMethods = {
async onSyncToWechat() {
  const accountRecord = /** @type {unknown} */ (resolveSyncAccount({
    accounts: this.plugin.settings.wechatAccounts || [],
    selectedAccountId: this.selectedAccountId,
    defaultAccountId: this.plugin.settings.defaultAccountId,
  }));
  const account = isRecord(accountRecord) ? /** @type {WechatAccountLike} */ (accountRecord) : null;

  if (!account) {
    this.promptConfigureWechatAccount();
    return;
  }

  const isStickerMode = this.previewMode === 'sticker';

  // 贴图发布不依赖文章 HTML 渲染结果，只有文章模式需要这层拦截。
  if (!isStickerMode && !this.currentHtml) {
    new Notice(this.getMissingRenderNotice());
    return;
  }

  if (isStickerMode) {
    await this.onSyncStickerToWechat(account);
    return;
  }

  const notice = new Notice(`正在使用 ${account.name} 同步...`, 0);
  const activeFile = this.getPublishContextFile();
  const publishMeta = this.getFrontmatterPublishMeta(activeFile);
  const exportSource = this.resolveArticleHtmlSource({ target: 'wechat-draft' });
  if (!exportSource?.html) {
    notice.hide();
    new Notice('当前文章还没有可同步的渲染结果');
    return;
  }

  try {
    const syncService = createViewDraftService(this, account, exportSource.layoutMode);

    const result = await syncService.syncToDraft({
      account,
      proxyUrl: this.plugin.settings.proxyUrl,
      currentHtml: exportSource.html,
      activeFile,
      publishMeta,
      sessionTitle: this.sessionTitle,
      sessionCoverBase64: this.sessionCoverBase64 || '',
      sessionThumbMediaId: this.sessionThumbMediaId || '',
      sessionDigest: this.sessionDigest,
      draftMediaId: this.sessionDraftMediaId || '',
      draftIndex: this.sessionDraftIndex || 0,
      onStatus: (stage) => {
        if (stage === 'cover') notice.setMessage('正在处理封面图...');
        if (stage === 'videos') notice.setMessage('正在转换正文视频占位...');
        if (stage === 'images') notice.setMessage('正在同步正文图片...');
        if (stage === 'math') notice.setMessage('正在转换矢量图/数学公式...');
        if (stage === 'draft') notice.setMessage(this.sessionDraftMediaId ? '正在更新微信草稿...' : '正在发送到微信草稿箱...');
      },
      onVideoProgress: (current, total) => {
        notice.setMessage(`正在转换正文视频占位 (${current}/${total})...`);
      },
      onImageProgress: (current, total) => {
        notice.setMessage(`正在同步正文图片 (${current}/${total})...`);
      },
      onMathProgress: (current, total) => {
        notice.setMessage(`正在转换矢量图/数学公式 (${current}/${total})...`);
      },
    });

    const { cleanupResult, imageUploadFailures, videoUploadFailures, videoCount, placeholderImageSources, draftWarnings, mediaId, isUpdate, draftIndex } = result;
    if (activeFile && mediaId) {
      setDraftAssociation(this.plugin.settings, {
        sourcePath: activeFile.path,
        mediaId,
        accountId: account.id || '',
        title: publishMeta.title || activeFile.basename,
        index: draftIndex || 0,
        updatedAt: Date.now(),
      });
      await this.plugin.saveSettings();
    }

    notice.hide();
    new Notice(isUpdate ? WECHAT_UPDATE_SUCCESS_NOTICE : WECHAT_SYNC_SUCCESS_NOTICE);
    const failedImageSources = Array.from(new Set([
      ...(Array.isArray(imageUploadFailures) ? imageUploadFailures.map(item => item?.src).filter(Boolean) : []),
      ...(Array.isArray(placeholderImageSources) ? placeholderImageSources.filter(Boolean) : []),
    ]));
    if (failedImageSources.length > 0) {
      const preview = failedImageSources.slice(0, 3).join('、');
      const suffix = failedImageSources.length > 3 ? ` 等 ${failedImageSources.length} 张` : '';
      new Notice(`草稿已创建，但有 ${failedImageSources.length} 张正文图片未同步：${preview}${suffix}。请在微信后台手动补传。`, 10000);
    }
    if (Number(videoCount) > 0) {
      new Notice(`草稿已同步。正文包含 ${videoCount} 个视频已转为占位提示，请在微信后台手动插入视频。`, 10000);
    } else if (Array.isArray(videoUploadFailures) && videoUploadFailures.length > 0) {
      const preview = videoUploadFailures.slice(0, 2).map((item) => `${String(item?.src || '视频')}: ${String(item?.message || '处理失败')}`).join('；');
      const suffix = videoUploadFailures.length > 2 ? ` 等 ${videoUploadFailures.length} 个` : '';
      new Notice(`草稿已创建，但有 ${videoUploadFailures.length} 个视频未同步：${preview}${suffix}。请在微信后台手动插入视频。`, 10000);
    }
    if (Array.isArray(draftWarnings) && draftWarnings.length > 0) {
      const preview = draftWarnings
        .slice(0, 3)
        .map((item) => `${item?.message || '正文存在可疑内容'}${item?.value ? `：${item.value}` : ''}`)
        .join('；');
      const suffix = draftWarnings.length > 3 ? `；另有 ${draftWarnings.length - 3} 项` : '';
      new Notice(`草稿已创建，但正文检查发现 ${draftWarnings.length} 项提醒：${preview}${suffix}`, 10000);
    }
    if (cleanupResult?.warning) {
      new Notice(`资源清理失败：${cleanupResult.warning}`, 7000);
    }
  } catch (error) {
    notice.hide();
    console.error('Wechat Sync Error:', error);
    const readableError = toReadableError(error);
    const proxyUrl = this.plugin?.settings?.proxyUrl || '';
    const isIpWhitelist = /40164|not in whitelist|invalid ip/i.test(readableError.message);
    const isProxyAuth = !isIpWhitelist && (
      readableError.isProxyAuth === true ||
      /服务已于|安全警报/i.test(readableError.message) ||
      (/token/i.test(readableError.message) && !/获取\s*Token\s*失败/i.test(readableError.message))
    );
    const friendlyMsg = toSyncFriendlyMessage(readableError.message);
    this.showSyncFailureActions(friendlyMsg, {
      isProxyAuth,
      isIpWhitelist,
      proxyUrl,
      draftAssociation: (this.sessionDraftMediaId && activeFile) ? {
        sourcePath: activeFile.path,
        mediaId: this.sessionDraftMediaId,
        accountId: account.id || '',
      } : null
    });
  }
}
,

async onSyncStickerToWechat(account) {
  const notice = new Notice(`正在使用 ${account.name} 同步贴图...`, 0);

  try {
    // 以侧边栏最新的提取结果为准（含用户拖拽后的顺序与排除项）。
    const sourcePath = typeof this.sessionStickerSourcePath === 'string'
      ? this.sessionStickerSourcePath
      : '';
    const stickerData = await this.buildStickerData(sourcePath ? { sourcePath } : {});
    const imageItems = Array.isArray(stickerData.imageItems)
      ? stickerData.imageItems
      : (Array.isArray(stickerData.images) ? stickerData.images : [])
        .map((src) => createBodyStickerImageItem(src))
        .filter(Boolean);
    const content = typeof stickerData.content === 'string' ? stickerData.content : '';
    const title = String(this.sessionTitle || stickerData.title || '未命名贴图').trim();

    // 发送前重新使用与弹窗相同的状态模型校验，避免其他入口绕过按钮禁用状态。
    const publishState = getStickerPublishState({
      title,
      content,
      imageCount: imageItems.length,
    });
    if (!publishState.canSync) {
      notice.hide();
      new Notice(`${publishState.issueMessage}，请调整后再同步`);
      return;
    }

    const api = new WechatAPI(account.appId, account.appSecret, this.plugin.settings.proxyUrl, this.plugin.settings.clientId);
    if (!this.stickerUploadCache) this.stickerUploadCache = new Map();
    const imageMediaIds = await resolveStickerMediaIds({
      items: imageItems,
      account,
      api,
      srcToBlob: (src) => this.srcToBlob(src),
      cache: this.stickerUploadCache,
      onProgress: (current, total) => {
        notice.setMessage(`正在准备贴图图片 (${current}/${total})...`);
      },
    });

    notice.setMessage('正在创建微信贴图草稿...');
    await syncStickerDraft({
      account,
      api,
      title,
      content,
      imageMediaIds,
    });

    notice.hide();
    new Notice(WECHAT_SYNC_SUCCESS_NOTICE);
  } catch (error) {
    notice.hide();
    console.error('Wechat Sticker Sync Error:', error);
    const readableError = toReadableError(error);
    new Notice(`贴图同步失败：${toSyncFriendlyMessage(readableError.message)}`, 10000);
  }
}
};

export { wechatSyncActionMethods };
