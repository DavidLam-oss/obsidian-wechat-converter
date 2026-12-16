/*
## 核心功能
为本机 Agent 注册官方 Obsidian CLI 草稿命令。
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
import { obsidianApi } from './obsidian-compat.js';
import { stripMarkdownFrontmatter } from './markdown-utils.js';
import { getDraftAssociation, setDraftAssociation } from './wechat-draft-cache.js';
import { createViewDraftService } from '../views/publish-modal/wechat-sync-action.js';

/**
 * @typedef {{path: string, accountId: string}} PendingDraft
 * @typedef {PendingDraft & {ticket: string, source: string, appId: string, expires: number}} DraftPlan
 * @typedef {{
 *   app: import('obsidian').App, registerCliHandler?: import('obsidian').Plugin['registerCliHandler'],
 *   settings: PluginSettingsLike & {agentDraftAccountId?: string, agentDraftAppId?: string, agentDraftPending?: PendingDraft | null},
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
        return JSON.stringify(await handler(params));
      } catch {
        return JSON.stringify(fail(plugin.settings.agentDraftPending ? 'NEEDS_VERIFICATION' : 'PREPARATION_FAILED'));
      } finally {
        if (name !== 'status') busy = false;
      }
    });
  };

  register('status', '检查微信草稿自动化是否可用', null, () => ({
    ok: true, enabled: Boolean(authorizedAccount(plugin)), busy,
    needsVerification: Boolean(plugin.settings.agentDraftPending),
  }));

  register('prepare', '检查笔记和微信草稿授权，不上传', { path: pathFlag }, async ({ path }) => {
    prepared = null;
    const account = authorizedAccount(plugin);
    if (!account) return fail('NOT_AUTHORIZED');
    if (plugin.settings.agentDraftPending) return fail('NEEDS_VERIFICATION');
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
    if (plugin.settings.agentDraftPending) return fail('NEEDS_VERIFICATION');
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
      && !plugin.settings.agentDraftPending && !getDraftAssociation(plugin.settings, path);
    if (!await unchanged()) return fail('PREPARE_AGAIN');
    if (!plugin.getConverterView()?.getActiveRenderPipeline?.()) await plugin.openConverter();
    const view = plugin.getConverterView();
    if (!view?.getActiveRenderPipeline?.()) return fail('RENDER_UNAVAILABLE');
    /** @type {unknown} */
    const isolated = Object.create(view);
    const context = /** @type {AppleStyleViewContract} */ (isolated);
    context.aiPreviewApplied = false;
    context.getPublishContextFile = () => file;
    context.lastResolvedSourcePath = path;
    const meta = context.getFrontmatterPublishMeta(file);
    const html = await context.renderMarkdownForPreview(stripMarkdownFrontmatter(plan.source), path);
    if (!html?.trim()) return fail('RENDER_UNAVAILABLE');
    context.currentHtml = html;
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
