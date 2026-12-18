/*
## 核心功能
共享文章素材准备、版本策略和浏览器投递。
## 输入
视图渲染上下文、已选目标及可选的确认回调。
## 输出
拒绝原因或入队回执，不代表草稿写入成功。
## 定位
弹窗与桌面命令共用的发布服务。
## 依赖
素材解析、HTML 清理、版本策略与浏览器桥。
## 维护规则
自动化禁止裁剪目标和旧协议回退。
*/
import { normalizeWechatSyncCapabilities } from './wechatsync-settings.js';

import { stripMarkdownFrontmatter } from './markdown-utils.js';
import {
  DEFAULT_MAX_IMAGE_SIZE_BYTES,
  DEFAULT_MAX_TOTAL_IMAGE_SIZE_BYTES,
  findAssetForCover,
  formatArticleImageWarnings,
  resolveArticleImages,
} from './article-image-assets.js';
import {
  checkExtensionPolicyGate,
  checkObsidianPluginPolicyGate,
  getEffectiveObsidianPublisherPolicy,
  getObsidianPluginVersion,
} from './obsidian-publisher-policy.js';
import {
  getBridgeSafeSessionCover,
  downloadMaterialCoverAsBridgeAsset,
} from '../views/publish-modal/multi-platform-cover-assets.js';
import {
  inspectMultiPlatformHtml,
  resolveMultiPlatformExportSanitizeOptions,
} from './multi-platform-html-cleaner.js';
import { mergeHealthPolicyCapabilities, resolvePluginSideQuotaTruncation, mergePluginSkippedPlatformsIntoResult } from '../views/publish-modal/multi-platform-policy.js';
import { toReadableError, toText, toEnqueueResult, isUnsupportedBridgeError } from '../views/publish-modal/multi-platform-data.js';

/**
 * @typedef {import('../views/publish-modal/multi-platform.js').ObsidianApiLike['requestUrl']} RequestUrl
 * @typedef {import('../views/publish-modal/multi-platform.js').ConnectionLike} ConnectionLike
 * @typedef {import('../views/publish-modal/multi-platform.js').EnqueueResultLike} EnqueueResultLike
 * @typedef {'auto'|'article'|'thread'} XPublishMode
 */
/**
 * @param {WechatSyncBridgeServiceLike | null | undefined} bridge
 * @param {ConnectionLike} [cachedConnection]
 * @returns {Promise<Record<string, unknown>>}
 */
const detectQuotaPolicySupport = async (bridge, cachedConnection = {}) => {
  const cachedCapabilities = normalizeWechatSyncCapabilities(typeof cachedConnection.capabilities === 'object' && cachedConnection.capabilities || {});
  if (!bridge || typeof bridge.health !== 'function') return cachedCapabilities;

  try {
    const health = await bridge.health({ timeoutMs: 5000 });
    return mergeHealthPolicyCapabilities(cachedCapabilities, health);
  } catch (error) {
    if (isUnsupportedBridgeError(error)) return cachedCapabilities;
    const readableError = toReadableError(error);
    console.debug?.('[Wechatsync] quota feature detection skipped', {
      code: readableError.code,
      message: readableError.message,
    });
    return cachedCapabilities;
  }
};

/**
 * @param {Pick<AppleStylePluginLike, 'settings'|'getWechatSyncBridgeService'>} plugin
 * @param {string[]} requestedPlatformIds
 * @param {RequestUrl} requestUrl
 * @param {ConnectionLike} [cachedConnection]
 */
export const checkDispatchPolicy = async (plugin, requestedPlatformIds, requestUrl, cachedConnection = {}) => {
  const bridge = plugin.getWechatSyncBridgeService();
  const [detectedCapabilities, effectivePolicy] = await Promise.all([
    detectQuotaPolicySupport(bridge, cachedConnection),
    getEffectiveObsidianPublisherPolicy(plugin, {
      requestUrl,
      clientVersion: getObsidianPluginVersion(plugin),
    }),
  ]);
  const pluginPolicyGate = checkObsidianPluginPolicyGate(
    effectivePolicy.payload,
    getObsidianPluginVersion(plugin)
  );
  if (!pluginPolicyGate.allowed) {
    return { blocked: `${pluginPolicyGate.message || '当前 Obsidian 插件版本过低，请升级后继续发布。'}` };
  }
  const extensionPolicyGate = checkExtensionPolicyGate(effectivePolicy.payload, {
    currentVersion: toText(detectedCapabilities.extensionVersion),
    remotePolicySupported: detectedCapabilities.remotePolicy === true,
  });
  if (!extensionPolicyGate.allowed) {
    return { blocked: `${extensionPolicyGate.message || '当前浏览器插件版本过低，请升级后继续发布。'}` };
  }
  if (pluginPolicyGate.warning) {
    console.debug('[Wechatsync] Obsidian plugin upgrade recommended by policy', {
      currentVersion: getObsidianPluginVersion(plugin),
      minObsidianPluginVersion: pluginPolicyGate.minObsidianPluginVersion,
      policyVersion: effectivePolicy.payload.policyVersion,
    });
  }
  if (extensionPolicyGate.warning) {
    console.debug('[Wechatsync] browser extension upgrade recommended by policy', {
      currentVersion: toText(detectedCapabilities.extensionVersion),
      minExtensionVersion: extensionPolicyGate.minExtensionVersion,
      policyVersion: effectivePolicy.payload.policyVersion,
    });
  }
  const platformTruncation = resolvePluginSideQuotaTruncation(
    requestedPlatformIds,
    effectivePolicy,
    detectedCapabilities
  );
  if (platformTruncation.truncated) {
    console.debug('[Wechatsync] request pre-truncated by Obsidian plugin policy', {
      requestedPlatformCount: requestedPlatformIds.length,
      enqueuedPlatformCount: platformTruncation.platformIds.length,
      skippedPlatformCount: platformTruncation.skippedPlatformIds.length,
      quotaLimit: platformTruncation.quotaLimit,
      policyVersion: effectivePolicy.payload.policyVersion,
      policySource: effectivePolicy.source,
    });
  }
  return { platformTruncation, detectedCapabilities };
};

/**
 * @param {AppleStyleViewContract} view
 * @param {{requestedPlatformIds: string[], cachedConnection?: ConnectionLike, requestUrl?: RequestUrl, xPublishMode?: XPublishMode, beforeEnqueue?: () => Promise<void>, connectionId?: string}} options
 */
export const dispatchArticle = async (view, { requestedPlatformIds, cachedConnection = {}, requestUrl, xPublishMode, beforeEnqueue, connectionId }) => {
  const sendStartedAt = Date.now();
  const activeFile = view.getPublishContextFile();
  const publishMeta = view.getFrontmatterPublishMeta(activeFile);
  const currentPath = activeFile ? activeFile.path : null;
  const cachedState = currentPath ? view.articleStates.get(currentPath) : null;
  const title = cachedState?.title || publishMeta?.title || activeFile?.basename || '无标题文章';
  const rawMarkdown = stripMarkdownFrontmatter(view.lastResolvedMarkdown || '');
  const exportSource = view.resolveArticleHtmlSource({ target: 'multi-platform' });
  const exportHtml = exportSource?.html || '';
  if (!exportHtml) return { blocked: '当前文章还没有可发送的渲染结果' };
  const selectedWechatMaterialCover = !!view.sessionThumbMediaId;
  const rawCover = getBridgeSafeSessionCover(view.sessionCoverBase64) || publishMeta.cover || '';
  const policy = await checkDispatchPolicy(view.plugin, requestedPlatformIds, requestUrl, cachedConnection);
  if (policy.blocked) return { blocked: policy.blocked };
  const { platformTruncation, detectedCapabilities } = policy;
  if (beforeEnqueue && platformTruncation.truncated) return { blocked: 'QUOTA_BLOCKED' };
  const bridge = view.plugin.getWechatSyncBridgeService();
  const resolvedImages = await resolveArticleImages(rawMarkdown, activeFile, {
    app: view.app,
    cover: rawCover,
  });
  if (resolvedImages.warnings?.length) {
    throw new Error(`本地图片处理失败：${formatArticleImageWarnings(resolvedImages.warnings)}`);
  }
  const markdown = resolvedImages.markdown;
  let assets = resolvedImages.assets;
  const fallbackCover = view.getFirstImageFromArticle();
  let cover = resolvedImages.cover
    || resolvedImages.firstImageSrc
    || (/^(https?:\/\/|data:image\/)/i.test(fallbackCover || '') ? fallbackCover : '')
    || '';
  if (selectedWechatMaterialCover) {
    const materialCover = await downloadMaterialCoverAsBridgeAsset(view, view.sessionCoverBase64, assets, {
      requestUrl,
    });
    cover = materialCover.cover;
  }
  const mathConversion = await view.convertMathToBridgeAssets(exportHtml, assets, {
    width: 760,
    notePath: activeFile?.path || '',
    maxImageSizeBytes: DEFAULT_MAX_IMAGE_SIZE_BYTES,
    maxTotalImageSizeBytes: DEFAULT_MAX_TOTAL_IMAGE_SIZE_BYTES,
  });
  assets = /** @type {import('./article-image-assets.js').ImageAsset[]} */ (mathConversion.assets);
  const sanitizeOptions = resolveMultiPlatformExportSanitizeOptions(view);
  const content = await view.prepareHtmlForWechatsyncArticleViaBridge(mathConversion.html, assets, sanitizeOptions);

  const payloadInspection = inspectMultiPlatformHtml(content, {
    strictBase64: mathConversion.converted > 0,
  });
  if (!payloadInspection.ok) {
    const details = payloadInspection.blocking.map((issue) => issue.message).join('；');
    throw new Error(`多平台正文检查未通过：${details}`);
  }
  if (payloadInspection.warnings.length > 0) {
    console.warn('[Wechatsync] multi-platform payload warnings', payloadInspection.warnings);
  }

  const base64Matches = String(content || '').match(/data:image\/[a-z]+;base64,/gi);
  if (base64Matches && base64Matches.length) {
    console.error('[Wechatsync] bridge content contains inline base64 images — this should never happen on bridge flow. Likely a regression in prepareHtmlForWechatsyncArticleViaBridge or a forgotten callsite using the legacy preparator.', {
      inlineBase64ImageCount: base64Matches.length,
      contentLength: content.length,
      assetCount: assets.length,
      title,
    });
  }

  const coverAsset = findAssetForCover(cover, assets);
  const coverThumbnail = coverAsset
    ? await view.generateCoverThumbnailFromAsset(coverAsset)
    : '';

  console.debug('[Wechatsync] enqueueSyncArticle started', {
    platformCount: platformTruncation.platformIds.length,
    requestedPlatformCount: requestedPlatformIds.length,
    platforms: requestedPlatformIds,
    enqueuedPlatforms: platformTruncation.platformIds,
    skippedByPluginPolicy: platformTruncation.skippedPlatformIds,
    title,
    hasMarkdown: !!markdown,
    contentLength: content.length,
    hasCover: !!cover,
    hasCoverThumbnail: !!coverThumbnail,
    coverThumbnailBytes: coverThumbnail.length,
    assetCount: assets.length,
    assetBytes: assets.reduce((sum, asset) => sum + (asset.size || 0), 0),
  });
  /** @type {EnqueueResultLike | null} */
  let result = null;
  let usedFallbackSend = false;
  if (platformTruncation.platformIds.length === 0) {
    result = {
      accepted: false,
      reason: 'daily_limit',
      quotaBlocked: true,
      maxPlatforms: platformTruncation.quotaLimit,
      publishedPlatforms: [],
      skippedPlatforms: requestedPlatformIds,
      message: `免费版今日 ${platformTruncation.quotaLimit} 个平台额度已用完，明天 0:00 重置，或升级 Pro。`,
    };
  } else {
    const payload = {
      ...(platformTruncation.platformIds.includes('x') && xPublishMode ? { xPublishMode } : {}),
      platforms: platformTruncation.platformIds, title, markdown, content, cover, coverThumbnail, assets,
      quotaPolicy: beforeEnqueue ? 'block' : 'truncate',
    };
    if (beforeEnqueue) await beforeEnqueue();
    try {
      result = toEnqueueResult(await bridge.enqueueSyncArticle({
        ...payload,
        ...(connectionId ? { expectedConnectionId: connectionId } : {}),
        source: 'obsidian',
      }));
    } catch (enqueueError) {
      if (beforeEnqueue || !isUnsupportedBridgeError(enqueueError)) throw enqueueError;
      usedFallbackSend = true;
      console.warn('[Wechatsync] enqueueSyncArticle unsupported, falling back to one-way syncArticle', enqueueError);
      result = toEnqueueResult(await bridge.sendArticle(payload));
    }
    result = mergePluginSkippedPlatformsIntoResult(result, platformTruncation);
  }
  console.debug('[Wechatsync] enqueueSyncArticle accepted', {
    elapsedMs: Date.now() - sendStartedAt,
    resultKind: Array.isArray(result) ? 'array' : typeof result,
    syncId: result?.syncId,
    requestId: result?.requestId,
    accepted: result?.accepted,
    quotaBlocked: result?.quotaBlocked,
    skippedPlatforms: result?.skippedPlatforms,
    usedFallbackSend,
    platformCount: platformTruncation.platformIds.length,
    requestedPlatformCount: requestedPlatformIds.length,
    supportsQuotaPolicy: detectedCapabilities.quotaPolicy === true,
    remotePolicy: detectedCapabilities.remotePolicy === true,
  });
  return { bridge, result, title, detectedCapabilities, usedFallbackSend };
};
