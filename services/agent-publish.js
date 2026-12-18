/*
## 核心功能
多渠道本机预检、一次性确认和任务查询。
## 输入
库内路径、发布渠道、平台和可选的卡片页码。
## 输出
只返回确认摘要、任务编号或脱敏错误。
## 定位
复用桌面 CLI 的串行入口，独立于微信文章授权。
## 依赖
浏览器桥、共享投递、卡片和飞书服务。
## 维护规则
写入前复核并持久化待核对标记；禁止未知结果自动重试。
*/
import { obsidianApi } from './obsidian-compat.js';
import { stripMarkdownFrontmatter } from './markdown-utils.js';
import { discoverPlatforms, inspectTargets, readAgentTask } from './agent-browser.js';
import { checkDispatchPolicy, dispatchArticle } from './multi-platform-dispatch.js';
import { prepareAgentImages } from './agent-cards.js';
import { inspectFeishu, submitFeishu } from './agent-feishu.js';

/**
 * @typedef {import('./agent-cli.js').AgentPlugin} AgentPlugin
 * @typedef {import('./agent-cli.js').PendingAgentOperation} PendingOperation
 * @typedef {import('obsidian').CliData} Args
 * @typedef {'article'|'xiaohongshu'|'wechat-cards'|'wechat-sticker'|'feishu'} Kind
 * @typedef {{kind: Kind, platforms: string[], xMode?: 'auto'|'thread'|'article', pages?: number[]}} Target
 * @typedef {{ticket: string, path: string, source: string, target: Target, binding: string, expires: number,
 *   connectionId?: string, browserId?: string, images?: Awaited<ReturnType<typeof prepareAgentImages>>}} Plan
 * @typedef {(name: string, description: string, flags: import('obsidian').CliFlags, handler: (args: Args) => unknown) => void} Register
 */
const lifetimeMs = 5 * 60 * 1000;
/** @param {string} code */
const fail = code => ({ ok: false, code });

/** @param {Args} args @returns {Target} */
const parseTarget = ({ kind, platforms, xMode, pages }) => {
  if (kind !== 'article' && kind !== 'xiaohongshu' && kind !== 'wechat-cards'
    && kind !== 'wechat-sticker' && kind !== 'feishu') throw new Error('INVALID_TARGET');
  if (kind === 'article' ? !platforms : platforms !== undefined) throw new Error('INVALID_PLATFORMS');
  const ids = kind === 'xiaohongshu' ? ['xiaohongshu'] : platforms?.split(',') || [];
  if (xMode !== undefined && (!ids.includes('x') || !['article', 'thread', 'auto'].includes(xMode))) {
    throw new Error('INVALID_X_MODE');
  }
  if (pages !== undefined && (kind === 'article' || kind === 'feishu' || !/^[1-9]\d*(,[1-9]\d*)*$/.test(pages))) {
    throw new Error('INVALID_PAGES');
  }
  const selected = pages?.split(',').map(Number);
  if (selected && (new Set(selected).size !== selected.length || !selected.every(Number.isSafeInteger))) {
    throw new Error('INVALID_PAGES');
  }
  const mode = xMode === 'thread' || xMode === 'article' ? xMode : 'auto';
  return { kind, platforms: ids, pages: selected, xMode: ids.includes('x') ? mode : undefined };
};

/** @param {AgentPlugin} plugin @param {import('obsidian').TFile} file @param {string} source */
export const createAgentContext = async (plugin, file, source, renderArticle = true) => {
  if (!plugin.getConverterView()?.getActiveRenderPipeline?.()) await plugin.openConverter();
  const view = plugin.getConverterView();
  if (!view?.getActiveRenderPipeline?.()) throw new Error('RENDER_UNAVAILABLE');
  /** @type {unknown} */
  const isolated = Object.create(view);
  const context = /** @type {AppleStyleViewContract} */ (isolated);
  Object.assign(context, {
    aiPreviewApplied: false, articleStates: new Map(), sessionCoverBase64: null,
    sessionThumbMediaId: '', sessionTitle: '', sessionDigest: '', sessionDraftMediaId: '',
    currentHtml: '', baseRenderedHtml: '', lastActiveFile: file, getPublishContextFile: () => file,
    lastResolvedSourcePath: file.path, lastResolvedMarkdown: source,
  });
  if (renderArticle) {
    const html = await context.renderMarkdownForPreview(stripMarkdownFrontmatter(source), file.path);
    if (!html?.trim()) throw new Error('RENDER_UNAVAILABLE');
    context.currentHtml = html;
    context.baseRenderedHtml = html;
  }
  return context;
};

/**
 * @param {AgentPlugin} plugin
 * @param {Register} register
 * @param {import('obsidian').CliFlag} pathFlag
 * @param {(vault: import('obsidian').Vault, path: string) => import('obsidian').TFile|null} resolveNote
 * @param {(plugin: AgentPlugin) => WechatAccountLike|null} accountFor
 */
export const registerPublishCommands = (plugin, register, pathFlag, resolveNote, accountFor) => {
  /** @type {Plan|null} */
  let prepared = null;
  let expiryTimer = 0;
  const resetPlan = () => {
    window.clearTimeout(expiryTimer);
    prepared = null;
  };
  const vault = plugin.app.vault;
  const enabled = () => !plugin._unloaded && !plugin._settingsSafeMode;
  const browserEnabled = () => enabled() && plugin.settings.agentBrowserEnabled === true;
  const currentPending = () => plugin.settings.agentPublishPending;
  const blocked = () => currentPending() || plugin.settings.agentDraftPending;
  const pendingError = () => fail(currentPending()?.syncId ? 'PENDING_TASK' : 'NEEDS_VERIFICATION');
  const bridgeFor = () => plugin.getWechatSyncBridgeService();
  const reader = () => /** @type {import('./agent-browser.js').BrowserReader} */ (bridgeFor());
  const client = () => bridgeFor().getActiveClientDescriptor();

  /** @param {Target} target @param {string} path */
  const inspect = async (target, path) => {
    if (!enabled()) throw new Error('NOT_AUTHORIZED');
    if (target.platforms.length) {
      if (!browserEnabled()) throw new Error('NOT_AUTHORIZED');
      const active = client();
      if (!active?.connectionId) throw new Error('BRIDGE_UNAVAILABLE');
      if (target.xMode && active.capabilities?.xPublishMode !== true) throw new Error('BRIDGE_UNSUPPORTED');
      if (target.kind === 'xiaohongshu' && active.capabilities?.xiaohongshuImageNote !== true) {
        throw new Error('IMAGE_NOTE_UNSUPPORTED');
      }
      const { accounts } = await inspectTargets(reader(), target.platforms, target.xMode, target.kind === 'xiaohongshu');
      if (!browserEnabled() || client()?.connectionId !== active.connectionId) throw new Error('PREPARE_AGAIN');
      return {
        binding: JSON.stringify([active.connectionId, active.extensionInstanceId, accounts]),
        accounts, connectionId: active.connectionId, browserId: active.extensionInstanceId,
      };
    }
    if (target.kind === 'feishu') {
      if (plugin.settings.agentFeishuEnabled !== true) throw new Error('NOT_AUTHORIZED');
      const { binding, name } = inspectFeishu(plugin.settings, path);
      return { binding, accounts: [{ id: 'feishu', name }] };
    }
    const account = accountFor(plugin);
    if (!account || plugin.settings.agentImagesEnabled !== true) throw new Error('NOT_AUTHORIZED');
    return { binding: JSON.stringify([account.id, account.appId]), accounts: [{ id: 'wechat', name: account.name }] };
  };

  /** @param {string} id */
  const queryTask = async id => {
    if (!browserEnabled()) throw new Error('NOT_AUTHORIZED');
    const pending = currentPending();
    const matching = pending?.syncId === id;
    if (matching && pending.browserId && client()?.extensionInstanceId !== pending.browserId) {
      throw new Error('BRIDGE_UNAVAILABLE');
    }
    const task = await readAgentTask(reader(), id);
    if (!browserEnabled()) throw new Error('NOT_AUTHORIZED');
    if (!matching) return { ok: true, ...task, taskVerified: false };
    if (currentPending()?.operationId !== pending.operationId
      || (pending.browserId && client()?.extensionInstanceId !== pending.browserId)) throw new Error('NEEDS_VERIFICATION');
    const complete = task.status === 'success' && !task.needsVerification
      && pending.platforms.length > 0 && pending.platforms.length === task.platforms.length
      && pending.platforms.every(platform => task.platforms.some(row => row.id === platform && row.status === 'success'));
    if (complete) {
      const saved = await plugin.saveSettings({ ...plugin.settings, agentPublishPending: null });
      const cleared = saved?.success === true && !currentPending();
      return { ok: true, ...task, taskVerified: cleared, needsVerification: !cleared };
    }
    const manualCheck = task.needsVerification || !['queued', 'syncing'].includes(task.status);
    if (manualCheck && !pending.manualCheck) {
      await plugin.saveSettings({ ...plugin.settings, agentPublishPending: { ...pending, manualCheck: true } });
    }
    return { ok: true, ...task, taskVerified: false, needsVerification: manualCheck || !!pending.manualCheck };
  };

  /** @param {PendingOperation} pending @param {string} syncId */
  const recordTask = async (pending, syncId) => {
    const accepted = { ok: true, status: 'accepted', syncId };
    try {
      const saved = await plugin.saveSettings({ ...plugin.settings, agentPublishPending: { ...pending, syncId } });
      if (!saved?.success || currentPending()?.syncId !== syncId) throw new Error('NEEDS_VERIFICATION');
      const task = await queryTask(syncId);
      return { ...accepted, taskStatus: task.status, pendingTask: !task.taskVerified, needsVerification: task.needsVerification };
    } catch {
      return { ...accepted, pendingTask: true, needsVerification: true };
    }
  };

  register('platforms', '查看可用的已登录平台', {}, async () => {
    if (!browserEnabled()) return fail('NOT_AUTHORIZED');
    const platforms = await discoverPlatforms(reader());
    return browserEnabled() ? { ok: true, platforms } : fail('NOT_AUTHORIZED');
  });
  register('task', '查看浏览器插件任务状态', {
    id: { value: '<id>', description: '任务编号', required: true },
  }, ({ id }) => queryTask(id));

  register('plan', '预检多渠道投递，不上传素材', {
    path: pathFlag,
    kind: { value: '<kind>', description: 'article / xiaohongshu / wechat-cards / wechat-sticker / feishu', required: true },
    platforms: { value: '<ids>', description: '文章目标，英文逗号分隔' },
    xMode: { value: '<mode>', description: 'auto / article / thread' },
    pages: { value: '<pages>', description: '卡片或贴图序号，从 1 开始，英文逗号分隔' },
  }, async args => {
    resetPlan();
    if (blocked()) return pendingError();
    const { path } = args;
    const target = parseTarget(args);
    const file = resolveNote(vault, path);
    if (!file) return fail('INVALID_NOTE');
    const { binding, accounts, connectionId, browserId } = await inspect(target, path);
    const source = await vault.read(file);
    if (!stripMarkdownFrontmatter(source).trim()) return fail('EMPTY_NOTE');
    /** @type {Plan['images']} */
    let images;
    if (target.kind !== 'article' && target.kind !== 'feishu') {
      const context = await createAgentContext(plugin, file, source, false);
      const meta = context.getFrontmatterPublishMeta(file);
      images = await prepareAgentImages(context, target.kind, {
        title: meta.title || file.basename, desc: meta.excerpt || '', pages: target.pages, markdown: source,
      });
    }
    const ticket = window.crypto.randomUUID();
    prepared = { ticket, path, source, target, binding, connectionId, browserId, expires: Date.now() + lifetimeMs, images };
    expiryTimer = window.setTimeout(resetPlan, lifetimeMs);
    return { ok: true, status: 'prepared', path, ...target, accounts, count: images?.count, ticket, expiresInSeconds: lifetimeMs / 1000 };
  });

  register('sync', '按预检结果提交，不公开发布', {
    path: pathFlag,
    ticket: { value: '<ticket>', description: 'plan 返回的一次性编号', required: true },
    confirm: { description: '确认写入', required: true },
  }, async ({ path, ticket, confirm }) => {
    if (confirm !== 'true') return fail('CONFIRM_REQUIRED');
    if (blocked()) return pendingError();
    const plan = prepared;
    if (!plan || plan.path !== path || plan.ticket !== ticket || plan.expires <= Date.now()) return fail('PREPARE_AGAIN');
    resetPlan();
    const { target, source, binding, images, connectionId, browserId } = plan;
    const file = resolveNote(vault, path);
    const sameNote = async () => file && resolveNote(vault, path) === file && await vault.read(file) === source;
    if (!await sameNote() || (await inspect(target, path)).binding !== binding) return fail('PREPARE_AGAIN');
    const operationId = window.crypto.randomUUID();
    const pending = { path, kind: target.kind, platforms: target.platforms, operationId, browserId };
    const beforeWrite = async () => {
      if (blocked() || plan.expires <= Date.now() || !await sameNote()) throw new Error('PREPARE_AGAIN');
      if ((await inspect(target, path)).binding !== binding) throw new Error('PREPARE_AGAIN');
      const saved = await plugin.saveSettings({ ...plugin.settings, agentPublishPending: pending });
      if (!saved?.success || currentPending()?.operationId !== operationId) throw new Error('WRITE_BLOCKED');
      if (!await sameNote() || !enabled() || plan.expires <= Date.now()
        || (connectionId ? !browserEnabled() || client()?.connectionId !== connectionId : (await inspect(target, path)).binding !== binding)
        || currentPending()?.operationId !== operationId) throw new Error('WRITE_BLOCKED');
    };
    let result;
    if (target.kind === 'feishu') {
      result = await submitFeishu(plugin, file, source, beforeWrite);
    } else if (images) {
      if (connectionId) {
        const policy = await checkDispatchPolicy(plugin, target.platforms, obsidianApi.requestUrl);
        if (policy.blocked || policy.platformTruncation.truncated) return fail('POLICY_BLOCKED');
      }
      result = await images.submit({
        account: connectionId ? undefined : accountFor(plugin), bridge: connectionId ? bridgeFor() : undefined,
        connectionId, beforeWrite,
      });
    } else {
      const context = await createAgentContext(plugin, file, source);
      const response = await dispatchArticle(context, {
        requestedPlatformIds: target.platforms, xPublishMode: target.xMode, requestUrl: obsidianApi.requestUrl,
        beforeEnqueue: beforeWrite, connectionId,
      });
      if (response.blocked) return fail('POLICY_BLOCKED');
      const receipt = response.result;
      if (receipt?.accepted === false) result = { status: 'rejected' };
      else if (receipt?.accepted === true && typeof receipt.syncId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(receipt.syncId)) {
        result = { status: 'accepted', syncId: receipt.syncId };
      } else return fail('NEEDS_VERIFICATION');
    }
    if (currentPending()?.operationId !== operationId) return fail('NEEDS_VERIFICATION');
    if (result.status === 'accepted') return recordTask(pending, result.syncId);
    const saved = await plugin.saveSettings({ ...plugin.settings, agentPublishPending: null });
    if (!saved?.success || currentPending()) return fail('NEEDS_VERIFICATION');
    return { ok: result.status !== 'rejected', ...result, needsVerification: false };
  });
  return resetPlan;
};
