/*
## 核心功能
为本机 Agent 注册微信草稿和独立授权的多渠道命令。
## 输入
显式 Vault 路径、预检编号和确认标记。账号只从已授权设置读取。
## 输出
返回 JSON 状态，不暴露正文、素材标识、凭据或底层异常。
## 定位
桌面命令入口；只新建草稿，不覆盖、不群发、不清理资源。
## 依赖
Obsidian Vault、转换器原生渲染、微信同步和草稿关联服务。
## 维护规则
写入前重新校验授权与笔记；未知结果不得自动重试。
*/
import { createAgentContext, registerPublishCommands } from './agent-publish.js';
import { obsidianApi } from './obsidian-compat.js';
import { stripMarkdownFrontmatter } from './markdown-utils.js';
import { getDraftAssociation, setDraftAssociation } from './wechat-draft-cache.js';
import { createViewDraftService } from '../views/publish-modal/wechat-sync-action.js';

/**
 * @typedef {{path: string, accountId: string}} PendingDraft
 * @typedef {{path: string, kind: string, platforms: string[], operationId: string, syncId?: string, manualCheck?: boolean, browserId?: string}} PendingAgentOperation
 * @typedef {PendingDraft & {ticket: string, source: string, appId: string, expires: number}} DraftPlan
 * @typedef {{
 *   getWechatSyncBridgeService: () => WechatSyncBridgeServiceLike,
 *   app: import('obsidian').App, registerCliHandler?: import('obsidian').Plugin['registerCliHandler'], register?: (cleanup: () => void) => void,
 *   settings: PluginSettingsLike & {agentDraftAccountId?: string, agentDraftAppId?: string, agentDraftPending?: PendingDraft | null, agentPublishPending?: PendingAgentOperation | null},
 *   _settingsSafeMode?: boolean, _unloaded?: boolean, openConverter: () => Promise<void>,
 *   getConverterView: () => AppleStyleViewContract | null,
 *   saveSettings: (draft: PluginSettingsLike) => Promise<{success: boolean}>
 * }} AgentPlugin
 */
const lifetimeMs = 5 * 60 * 1000;
/** @param {string} code */
const fail = code => ({ ok: false, code });

/** @param {AgentPlugin} plugin */
const authorizedAccount = plugin => {
  const settings = plugin.settings;
  if (plugin._unloaded || plugin._settingsSafeMode || !settings.agentDraftAccountId
    || settings.agentDraftAccountId !== settings.defaultAccountId) return null;
  return settings.wechatAccounts.find(account => account.id === settings.agentDraftAccountId
    && account.appId && account.appId === settings.agentDraftAppId && account.appSecret) || null;
};

/**
 * @param {import('obsidian').Vault} vault
 * @param {string} path
 */
const resolveNote = (vault, path) => {
  if (typeof path !== 'string' || !/\.md$/i.test(path) || /[\\:\r\n\0]/.test(path)
    || path.split('/').some(part => !part || part.startsWith('.'))
    || path.startsWith(`${vault.configDir}/`) || obsidianApi.normalizePath(path) !== path) return null;
  const file = vault.getAbstractFileByPath(path);
  return file instanceof obsidianApi.TFile && file.path === path && file.extension.toLowerCase() === 'md' ? file : null;
};

const publicErrors = new Set([
  'BRIDGE_UNAVAILABLE', 'BRIDGE_UNSUPPORTED', 'EXTENSION_UPGRADE_REQUIRED', 'INVALID_PLATFORMS',
  'INVALID_X_MODE', 'UNSUPPORTED_PLATFORM', 'IMAGE_NOTE_UNSUPPORTED', 'QUOTA_BLOCKED', 'ACCOUNT_UNKNOWN',
  'NOT_AUTHENTICATED', 'INVALID_TASK_ID', 'TASK_NOT_FOUND', 'TASK_INVALID', 'INVALID_TARGET', 'INVALID_PAGES', 'PENDING_TASK', 'POLICY_BLOCKED',
  'NOT_AUTHORIZED', 'PREPARE_AGAIN', 'WRITE_BLOCKED', 'NEEDS_VERIFICATION', 'RENDER_UNAVAILABLE',
  'INVALID_CARD_INPUT', 'INVALID_STICKER_INPUT', 'IMAGES_TOO_LARGE', 'DOCUMENT_EXISTS',
  'INVALID_IMAGE_SIZE', 'INVALID_IMAGE_FORMAT', 'INVALID_IMAGE_DIMENSIONS', 'LAYOUT_FAILED', 'INCOMPLETE_CAPTURE',
]);

/** @param {unknown} host */
export const registerAgentCli = host => {
  const plugin = /** @type {AgentPlugin} */ (host);
  if (obsidianApi.Platform?.isMobile || typeof plugin.registerCliHandler !== 'function') return;
  /** @type {DraftPlan | null} */
  let prepared = null;
  let busy = false;
  const vault = plugin.app.vault;
  /** @type {import('obsidian').CliFlag} */
  const pathFlag = { value: '<path>', description: 'Vault 内 Markdown 笔记完整路径，含 .md', required: true };
  /**
   * @param {string} name
   * @param {string} description
   * @param {import('obsidian').CliFlags | null} flags
   * @param {(params: import('obsidian').CliData) => unknown} handler
   */
  const register = (name, description, flags, handler) => {
    plugin.registerCliHandler(`wechat-converter:${name}`, description, flags, async params => {
      if (busy && name !== 'status') return JSON.stringify(fail('BUSY'));
      if (name !== 'status') busy = true;
      try {
        if (name === 'plan') prepared = null;
        return JSON.stringify(await handler(params));
      } catch (error) {
        const code = error instanceof Error && publicErrors.has(error.message) ? error.message : 'PREPARATION_FAILED';
        const writing = name === 'sync' || name === 'draft';
        return JSON.stringify(fail(writing && (plugin.settings.agentDraftPending || plugin.settings.agentPublishPending)
          ? 'NEEDS_VERIFICATION' : code));
      } finally {
        if (name !== 'status') busy = false;
      }
    });
  };

  const clearPlan = registerPublishCommands(plugin, register, pathFlag, resolveNote, authorizedAccount);
  plugin.register?.(clearPlan);

  register('status', '检查本机投递授权和待核对状态', null, () => {
    const settings = plugin.settings;
    const available = !plugin._unloaded && !plugin._settingsSafeMode;
    const enabled = Boolean(authorizedAccount(plugin));
    const pending = settings.agentPublishPending;
    const pendingTaskId = typeof pending?.syncId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(pending.syncId)
      ? pending.syncId : null;
    return {
      ok: true, enabled, busy, pendingTaskId,
      browserEnabled: available && settings.agentBrowserEnabled === true,
      imagesEnabled: enabled && settings.agentImagesEnabled === true,
      feishuEnabled: available && settings.agentFeishuEnabled === true,
      needsVerification: Boolean(settings.agentDraftPending || (pending && (!pendingTaskId || pending.manualCheck))),
    };
  });

  register('prepare', '检查笔记和微信草稿授权，不上传', { path: pathFlag }, async ({ path }) => {
    clearPlan();
    prepared = null;
    const account = authorizedAccount(plugin);
    if (!account) return fail('NOT_AUTHORIZED');
    if (plugin.settings.agentDraftPending || plugin.settings.agentPublishPending) return fail('NEEDS_VERIFICATION');
    const file = resolveNote(vault, path);
    if (!file) return fail('INVALID_NOTE');
    if (getDraftAssociation(plugin.settings, path)) return fail('DRAFT_EXISTS');
    const source = await vault.read(file);
    if (!stripMarkdownFrontmatter(source).trim()) return fail('EMPTY_NOTE');
    const ticket = window.crypto.randomUUID();
    prepared = { ticket, path, source, accountId: account.id, appId: account.appId, expires: Date.now() + lifetimeMs };
    return { ok: true, status: 'prepared', path, account: account.name, ticket, expiresInSeconds: lifetimeMs / 1000 };
  });

  register('draft', '按预检结果新建微信草稿，不公开发布', {
    path: pathFlag,
    ticket: { value: '<ticket>', description: 'prepare 返回的一次性编号', required: true },
    confirm: { description: '确认上传素材并新建草稿', required: true },
  }, async ({ path, ticket, confirm }) => {
    if (confirm !== 'true') return fail('CONFIRM_REQUIRED');
    if (plugin.settings.agentDraftPending || plugin.settings.agentPublishPending) return fail('NEEDS_VERIFICATION');
    const plan = prepared;
    if (!plan || plan.ticket !== ticket || plan.path !== path || plan.expires <= Date.now()) return fail('PREPARE_AGAIN');
    prepared = null;
    const account = authorizedAccount(plugin);
    if (!account || account.id !== plan.accountId || account.appId !== plan.appId) return fail('NOT_AUTHORIZED');
    const file = resolveNote(vault, path);
    if (!file) return fail('PREPARE_AGAIN');
    const stillAuthorized = () => {
      const current = authorizedAccount(plugin);
      return current?.id === plan.accountId && current.appId === plan.appId;
    };
    const unchanged = async () => resolveNote(vault, path) === file && await vault.read(file) === plan.source
      && stillAuthorized()
      && !plugin.settings.agentDraftPending && !plugin.settings.agentPublishPending && !getDraftAssociation(plugin.settings, path);
    if (!await unchanged()) return fail('PREPARE_AGAIN');
    const context = await createAgentContext(plugin, file, plan.source);
    const meta = context.getFrontmatterPublishMeta(file);
    const html = context.currentHtml;
    const cover = meta.coverSrc || context.getFirstImageFromArticle();
    if (!cover || (meta.cover && !meta.coverSrc)) return fail('COVER_REQUIRED');
    if (!await unchanged()) return fail('PREPARE_AGAIN');
    const service = createViewDraftService(context, account, 'native', { allowCleanup: false });
    let writing = false;
    try {
      const result = await service.syncToDraft({
        account: { ...account }, proxyUrl: plugin.settings.proxyUrl, currentHtml: html, activeFile: file,
        publishMeta: meta, sessionCoverBase64: cover, sessionDigest: meta.excerpt, draftMediaId: '',
        beforeDraftWrite: async () => {
          if (!await unchanged()) throw new Error('PREPARE_AGAIN');
          const pending = { path, accountId: plan.accountId };
          const saved = await plugin.saveSettings({ ...plugin.settings, agentDraftPending: pending });
          if (!saved?.success || !stillAuthorized() || plugin.settings.agentDraftPending?.path !== path
            || plugin.settings.agentDraftPending.accountId !== plan.accountId || getDraftAssociation(plugin.settings, path)) {
            throw new Error('WRITE_BLOCKED');
          }
          writing = true;
        },
      });
      if (!writing || !result.mediaId?.trim()) return fail('NEEDS_VERIFICATION');
      const next = { ...plugin.settings, agentDraftPending: null };
      setDraftAssociation(next, { sourcePath: path, accountId: plan.accountId, mediaId: result.mediaId, title: meta.title || file.basename, updatedAt: Date.now() });
      const saved = await plugin.saveSettings(next).catch(() => ({ success: false }));
      return {
        ok: true, status: 'draft_saved', path, associationSaved: saved?.success === true,
        needsReview: Boolean(result.imageUploadFailures?.length || result.placeholderImageSources?.length
          || result.videoCount || result.videoUploadFailures?.length || result.draftWarnings?.length),
      };
    } catch {
      return fail(writing ? 'NEEDS_VERIFICATION' : 'PREPARATION_FAILED');
    }
  });
};
