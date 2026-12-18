/*
## 核心功能
验证 Agent 多渠道授权、确认、目标绑定和防重复提交。
## 输入
模拟宿主、浏览器和图片服务，实际执行文章导出、策略检查与投递。
## 输出
脱敏回执和写入次数。
## 定位
无网络的桌面命令集成测试。
## 依赖
Vitest 与 Agent CLI。
## 维护规则
不得访问真实账号。
*/
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { registerAgentCli } from '../services/agent-cli.js';
import { obsidianApi } from '../services/obsidian-compat.js';
import * as policy from '../services/obsidian-publisher-policy.js';
import { wechatPreviewExportMethods } from '../views/publish-modal/wechat-preview-export.js';

vi.mock('../services/obsidian-compat.js', () => ({ obsidianApi: {
  normalizePath: path => path.trim(), TFile: class {}, Platform: { isMobile: false },
} }));
vi.mock('../views/publish-modal/wechat-sync-action.js', () => ({ createViewDraftService: vi.fn() }));
vi.mock('../services/agent-feishu.js', () => ({
  inspectFeishu: () => ({ binding: 'secret', name: '飞书' }),
  submitFeishu: async (_plugin, _file, _source, beforeWrite) => {
    await beforeWrite();
    return { status: 'document_created' };
  },
}));
vi.mock('../services/agent-cards.js', () => ({
  prepareAgentImages: async (_view, kind) => ({ count: 2, submit: async ({ beforeWrite }) => {
    await beforeWrite();
    return kind === 'xiaohongshu' ? { status: 'accepted', syncId: 'sync_2' } : { status: 'draft_saved' };
  } }),
}));

beforeEach(() => {
  vi.spyOn(policy, 'getEffectiveObsidianPublisherPolicy').mockResolvedValue({
    payload: {}, source: 'fallback',
  });
});

const path = '文章/目标.md';
const fixture = () => {
  const file = Object.assign(new obsidianApi.TFile(), { path, extension: 'md', basename: '目标' });
  const read = vi.fn(async () => '目标正文');
  const session = { connectionId: 'one', extensionInstanceId: 'profile-a', capabilities: { xPublishMode: true, xiaohongshuImageNote: true } };
  const row = { id: 'zhihu', isAuthenticated: true, username: 'author' };
  const rows = () => [row, { ...row, id: 'xiaohongshu' }, { ...row, id: 'x' }];
  const bridge = {
    getActiveClientDescriptor: () => session,
    getStatus: async () => ({ connected: true, authenticated: true }),
    health: async () => ({ ok: true, proLicensed: true, capabilities: { enqueueSyncArticle: true, getSyncTask: true,
      quotaPolicy: true, xPublishMode: true, xiaohongshuImageNote: true } }),
    listSupportedPlatforms: async () => [{ id: 'zhihu', name: '知乎', capabilities: ['draft', 'article'] }, { id: 'x', name: 'X', capabilities: [] },
      { id: 'xiaohongshu', name: '小红书', capabilities: ['draft', 'article', 'image_upload'] }],
    checkAuth: async () => rows(),
    listPlatforms: async () => rows(),
    getSyncTask: vi.fn().mockImplementation(async id => ({
      found: true, syncId: id, status: 'success', platforms: [{ id: id === 'sync_2' ? 'xiaohongshu' : 'zhihu', status: 'success' }],
    })),
    enqueueSyncArticle: vi.fn().mockResolvedValue({ accepted: true, syncId: 'sync_1' }),
    sendArticle: vi.fn(),
  };
  const commands = {};
  const plugin = {
    app: { vault: { read, getAbstractFileByPath: () => file } },
    registerCliHandler: (name, _description, _flags, handler) => { commands[name] = handler; },
    getWechatSyncBridgeService: () => bridge,
    getConverterView: () => ({
      plugin, currentHtml: '其他笔记', baseRenderedHtml: '其他笔记', sessionCoverBase64: '上一张封面',
      articleStates: new Map([[path, { title: '其他标题' }]]), getActiveRenderPipeline: () => ({}),
      renderMarkdownForPreview: async markdown => '<p>' + markdown + '</p>', getFrontmatterPublishMeta: () => ({}),
      resolveArticleHtmlSource: wechatPreviewExportMethods.resolveArticleHtmlSource,
      getFirstImageFromArticle: () => '', convertMathToBridgeAssets: async (html, assets) => ({ html, assets, converted: 0 }),
      prepareHtmlForWechatsyncArticleViaBridge: async html => html,
    }),
    settings: { agentBrowserEnabled: true, agentPublishPending: null, agentImagesEnabled: true, agentFeishuEnabled: true,
      wechatAccounts: [{ id: 'one', appId: 'wx', appSecret: 'secret', name: '默认' }],
      agentDraftAccountId: 'one', agentDraftAppId: 'wx', defaultAccountId: 'one' },
    saveSettings: vi.fn(async next => { plugin.settings = next; return { success: true }; }),
  };
  registerAgentCli(plugin);
  const run = async (name, args = {}) => JSON.parse(await commands['wechat-converter:' + name]({ path, ...args }));
  const plan = () => run('plan', { kind: 'article', platforms: 'zhihu' });
  const sync = ticket => run('sync', { ticket, confirm: 'true' });
  return { plugin, read, row, session, bridge, run, plan, sync };
};

describe('多渠道命令', () => {
  it('预检不投递，明确确认后仅投递一次，接受不等于保存', async () => {
    const { plan, sync, run, bridge, plugin } = fixture();
    expect((await run('platforms')).platforms[0].id).toBe('zhihu');
    const { ticket } = await plan();
    expect(await run('sync', { ticket })).toMatchObject({ code: 'CONFIRM_REQUIRED' });
    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
    expect(await sync(ticket)).toMatchObject({ status: 'accepted', syncId: 'sync_1', taskStatus: 'success', pendingTask: false });
    expect(bridge.enqueueSyncArticle).toHaveBeenCalledWith(expect.objectContaining({
      markdown: '目标正文', content: '<p>目标正文</p>', title: '目标', cover: '', platforms: ['zhihu'],
      expectedConnectionId: 'one', quotaPolicy: 'block', source: 'obsidian',
    }));
    expect(plugin.saveSettings.mock.invocationCallOrder[0]).toBeLessThan(bridge.enqueueSyncArticle.mock.invocationCallOrder[0]);
    expect(await sync(ticket)).toMatchObject({ code: 'PREPARE_AGAIN' });
    expect(await run('task', { id: 'sync_1' })).toMatchObject({ status: 'success' });
  });
  it('持久化异步任务并阻止重复投递，查询成功后解除', async () => {
    const { plan, sync, run, bridge, plugin } = fixture();
    bridge.getSyncTask.mockResolvedValueOnce({ found: true, syncId: 'sync_1', status: 'syncing', platforms: [{ id: 'zhihu', status: 'syncing' }] });
    const {ticket} = await plan();
    expect(await sync(ticket)).toMatchObject({status:'accepted',pendingTask:true});
    expect(plugin.settings.agentPublishPending.syncId).toBe('sync_1');
    expect(await plan()).toMatchObject({code:'PENDING_TASK'});
    registerAgentCli(plugin);
    expect(await run('status')).toMatchObject({ pendingTaskId: 'sync_1', needsVerification: false });
    expect(await run('task',{id:'sync_1'})).toMatchObject({taskVerified:true,needsVerification:false});
    expect(plugin.settings.agentPublishPending).toBeNull();
  });
  it.each(['auto', 'article', 'thread'])('按确认的 X 模式发送，人工任务保留标记：%s', async mode => {
    const { run, bridge, sync } = fixture();
    const prepared = await run('plan', { kind: 'article', platforms: 'x', xMode: mode === 'auto' ? undefined : mode });
    expect(prepared).toMatchObject({ xMode: mode, accounts: [{ id: 'x', name: 'author' }] });
    bridge.getSyncTask.mockResolvedValueOnce({
      found: true, syncId: 'sync_1', status: 'human_loop', platforms: [{ id: 'x', status: 'human_loop' }],
    });
    expect(await sync(prepared.ticket)).toMatchObject({ status: 'accepted', taskStatus: 'human_loop', needsVerification: true });
    expect(bridge.enqueueSyncArticle).toHaveBeenCalledWith(expect.objectContaining({ xPublishMode: mode }));
    expect(await run('status')).toMatchObject({ needsVerification: true, pendingTaskId: 'sync_1' });
  });
  it.each(['missing', 'mismatch', 'uncertain', 'duplicate'])('不完整或矛盾的回读不得解除防重：%s', async reason => {
    const { plan, sync, run, bridge } = fixture();
    const row = { id: 'zhihu', status: 'success' };
    bridge.getSyncTask.mockResolvedValue({
      found: true, syncId: reason === 'mismatch' ? 'wrong' : 'sync_1', status: 'success',
      needsVerification: reason === 'uncertain',
      platforms: reason === 'missing' ? [] : reason === 'duplicate' ? [row, row] : [row],
    });
    expect(await sync((await plan()).ticket)).toMatchObject({ status: 'accepted', pendingTask: true, needsVerification: true });
    expect(await run('status')).toMatchObject({ pendingTaskId: 'sync_1' });
    expect(await plan()).toMatchObject({ code: 'PENDING_TASK' });
    expect(bridge.enqueueSyncArticle).toHaveBeenCalledTimes(1);
  });
  it('禁止另一浏览器以同一任务号解除原任务', async () => {
    const { plan, sync, run, session, bridge } = fixture();
    bridge.getSyncTask.mockRejectedValueOnce(new Error('offline'));
    expect(await sync((await plan()).ticket)).toMatchObject({ syncId: 'sync_1', pendingTask: true });
    session.extensionInstanceId = 'profile-b';
    expect(await run('task', { id: 'sync_1' })).toMatchObject({ code: 'BRIDGE_UNAVAILABLE' });
    expect(bridge.getSyncTask).toHaveBeenCalledOnce();
  });
  it('确认后不回退旧的无回执接口', async () => {
    const { plan, sync, bridge } = fixture();
    bridge.enqueueSyncArticle.mockRejectedValueOnce(new Error('Unknown method: enqueueSyncArticle'));
    expect(await sync((await plan()).ticket)).toMatchObject({ code: 'NEEDS_VERIFICATION' });
    expect(bridge.sendArticle).not.toHaveBeenCalled();
  });
  it('拒绝或缺少回执不能报告保存成功', async () => {
    const { plan, sync, bridge, plugin } = fixture();
    bridge.enqueueSyncArticle.mockResolvedValueOnce({ accepted: false, quotaBlocked: true }).mockResolvedValueOnce({});
    expect(await sync((await plan()).ticket)).toMatchObject({ ok: false, status: 'rejected' });
    expect(plugin.settings.agentPublishPending).toBeNull();
    expect(await sync((await plan()).ticket)).toMatchObject({ code: 'NEEDS_VERIFICATION' });
    expect(plugin.settings.agentPublishPending).not.toBeNull();
  });
  it('替换或过期的票据不允许提交', async () => {
    const { plan, sync, bridge } = fixture();
    const first = await plan();
    const latest = await plan();
    expect(await sync(first.ticket)).toMatchObject({ code: 'PREPARE_AGAIN' });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301000);
    try {
      expect(await sync(latest.ticket)).toMatchObject({ code: 'PREPARE_AGAIN' });
    } finally {
      clock.mockRestore();
    }
    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
  });
  it.each(['article', 'xiaohongshu'])('拒绝被版本策略拦截的 %s，写入前停止', async kind => {
    const { run, sync, bridge, plugin } = fixture();
    const prepared = await run('plan', kind === 'article' ? { kind, platforms: 'zhihu' } : { kind });
    vi.mocked(policy.getEffectiveObsidianPublisherPolicy).mockResolvedValueOnce({
      payload: { forceUpgradeExtension: true, minExtensionVersion: '999.0.0' }, source: 'cache',
    });
    expect(await sync(prepared.ticket)).toEqual({ ok: false, code: 'POLICY_BLOCKED' });
    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });
  it('图文与 X 在实时连接中缺少能力时拒绝预检', async () => {
    const { run, session, read } = fixture();
    session.capabilities.xPublishMode = false;
    session.capabilities.xiaohongshuImageNote = false;
    expect(await run('plan', { kind: 'xiaohongshu' })).toMatchObject({ code: 'IMAGE_NOTE_UNSUPPORTED' });
    expect(await run('plan', { kind: 'article', platforms: 'x' })).toMatchObject({ code: 'BRIDGE_UNSUPPORTED' });
    expect(read).not.toHaveBeenCalled();
  });
  it.each(['account', 'connection', 'source', 'permission', 'disk'])('变化或失败时拒绝：%s', async change => {
    const { row, session, read, plugin, plan, sync, bridge } = fixture();
    const { ticket } = await plan();
    if (change === 'account') row.username = 'other';
    if (change === 'connection') session.connectionId = 'two';
    if (change === 'source') read.mockResolvedValue('新正文');
    if (change === 'permission') plugin.settings.agentBrowserEnabled = false;
    if (change === 'disk') plugin.saveSettings.mockResolvedValue({ success: false });
    expect((await sync(ticket)).ok).toBe(false);
    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
  });
  it('断线后重启仍需人工核实', async () => {
    const { plan, sync, plugin, bridge } = fixture();
    bridge.enqueueSyncArticle.mockRejectedValue(new Error('secret'));
    expect(await sync((await plan()).ticket)).toEqual({ ok: false, code: 'NEEDS_VERIFICATION' });
    registerAgentCli(plugin);
    expect(await plan()).toMatchObject({ code: 'NEEDS_VERIFICATION' });
    expect(bridge.enqueueSyncArticle).toHaveBeenCalledTimes(1);
  });
  it.each(['wechat-cards', 'wechat-sticker', 'feishu', 'xiaohongshu'])('使用单独渠道授权：%s', async kind => {
    const { run, sync, plugin } = fixture();
    const key = kind === 'feishu' ? 'agentFeishuEnabled' : kind === 'xiaohongshu' ? 'agentBrowserEnabled' : 'agentImagesEnabled';
    plugin.settings[key] = false;
    expect(await run('plan', { kind })).toMatchObject({ code: 'NOT_AUTHORIZED' });
    plugin.settings[key] = true;
    const prepared = await run('plan', { kind });
    expect(JSON.stringify(prepared)).not.toContain('secret');
    const result = await sync(prepared.ticket);
    expect(result).toMatchObject({ ok: true, needsVerification: false });
    if (kind === 'xiaohongshu') expect(result).toMatchObject({ syncId: 'sync_2', taskStatus: 'success', pendingTask: false });
  });
});
