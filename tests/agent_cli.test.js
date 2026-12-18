/*
## 核心功能
验证桌面 Agent 草稿命令的授权、预检、写入与恢复。
## 输入
模拟 Vault、微信同步服务和持久化设置。
## 输出
命令 JSON、调用顺序和草稿关联断言。
## 定位
隔离真实微信网络及用户设置的命令契约测试。
## 依赖
Vitest、Agent CLI 与草稿缓存。
## 维护规则
保持默认拒绝、单次确认和未知结果不重试。
*/
import { describe, expect, it, vi } from 'vitest';
import { registerAgentCli } from '../services/agent-cli.js';
import { obsidianApi } from '../services/obsidian-compat.js';
import { getDraftAssociation } from '../services/wechat-draft-cache.js';
import { createViewDraftService } from '../views/publish-modal/wechat-sync-action.js';

vi.mock('../services/obsidian-compat.js', () => ({ obsidianApi: {
  normalizePath: path => path.trim(), TFile: class {}, Platform: { isMobile: false },
} }));
vi.mock('../views/publish-modal/wechat-sync-action.js', () => ({ createViewDraftService: vi.fn() }));

const path = '文章/测试.md';
const setup = settings => {
  const commands = {};
  const file = Object.assign(new obsidianApi.TFile(), { path, extension: 'md', basename: '测试' });
  const vault = {
    configDir: 'private', getAbstractFileByPath: name => name === path ? file : null,
    read: vi.fn(async () => '---\ntitle: 标题\n---\n正文'),
  };
  const view = {
    currentHtml: '另一篇笔记', getActiveRenderPipeline: () => ({}),
    getFrontmatterPublishMeta: () => ({ title: '标题', excerpt: '摘要' }),
    renderMarkdownForPreview: vi.fn(async () => '<p>正文</p>'),
    getFirstImageFromArticle: () => 'cover.png',
  };
  const plugin = {
    app: { vault }, getConverterView: () => view,
    registerCliHandler: (name, description, flags, handler) => { commands[name] = handler; },
    settings: settings || {
      wechatAccounts: [{ id: 'one', appId: 'wx', appSecret: 'secret', name: '公众号' }],
      defaultAccountId: 'one', agentDraftAccountId: 'one', agentDraftAppId: 'wx',
    },
    saveSettings: vi.fn(async next => {
      plugin.settings = JSON.parse(JSON.stringify(next));
      return { success: true };
    }),
  };
  const syncToDraft = vi.fn(async options => {
    await options.beforeDraftWrite();
    return { mediaId: 'draft-id', placeholderImageSources: ['missing'] };
  });
  vi.mocked(createViewDraftService).mockReturnValue({ syncToDraft });
  registerAgentCli(plugin);
  const run = async (name, params = {}) => JSON.parse(await commands[`wechat-converter:${name}`]({ path, ...params }));
  const draft = async () => run('draft', { ticket: (await run('prepare')).ticket, confirm: 'true' });
  return { plugin, vault, view, syncToDraft, run, draft };
};

describe('Agent 微信草稿 CLI', () => {
  it('旧版和移动端跳过注册', () => {
    expect(() => registerAgentCli({})).not.toThrow();
    const registerCliHandler = vi.fn();
    obsidianApi.Platform.isMobile = true;
    try { registerAgentCli({ registerCliHandler }); } finally { obsidianApi.Platform.isMobile = false; }
    expect(registerCliHandler).not.toHaveBeenCalled();
  });

  it('未授权时不读取正文，不返回凭据', async () => {
    const { plugin, run, vault } = setup();
    plugin.settings.agentDraftAccountId = '';
    expect(await run('status')).toEqual({ ok: true, enabled: false, browserEnabled: false, imagesEnabled: false,
      feishuEnabled: false, pendingTaskId: null, busy: false, needsVerification: false });
    expect(await run('prepare')).toEqual({ ok: false, code: 'NOT_AUTHORIZED' });
    expect(vault.read).not.toHaveBeenCalled();
  });

  it.each(['../测试.md', '/测试.md', 'private/测试.md', '.hidden/测试.md', '测试.png', 'C:\\测试.md', ''])('拒绝路径 %s', async name => {
    const { run, vault } = setup();
    expect(await run('prepare', { path: name })).toMatchObject({ code: 'INVALID_NOTE' });
    expect(vault.read).not.toHaveBeenCalled();
  });

  it('拒绝空正文、过期或被替换的编号', async () => {
    const { run, vault } = setup();
    vault.read.mockResolvedValueOnce('---\ntitle: test\n---\n');
    expect(await run('prepare')).toMatchObject({ code: 'EMPTY_NOTE' });
    const first = await run('prepare');
    const second = await run('prepare');
    expect(await run('draft', { ticket: first.ticket, confirm: 'true' })).toMatchObject({ code: 'PREPARE_AGAIN' });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301000);
    try {
      expect(await run('draft', { ticket: second.ticket, confirm: 'true' })).toMatchObject({ code: 'PREPARE_AGAIN' });
    } finally { clock.mockRestore(); }
  });

  it('预检不上传，确认只新建并保存关联，不影响当前预览', async () => {
    const { run, plugin, view, syncToDraft } = setup();
    const plan = await run('prepare');
    expect(plan).toMatchObject({ ok: true, account: '公众号', path });
    expect(await run('draft', plan)).toMatchObject({ code: 'CONFIRM_REQUIRED' });
    expect(syncToDraft).not.toHaveBeenCalled();
    const result = await run('draft', { ticket: plan.ticket, confirm: 'true' });
    expect(result).toEqual({ ok: true, path, status: 'draft_saved', associationSaved: true, needsReview: true });
    expect(view.renderMarkdownForPreview).toHaveBeenCalledWith('正文', path);
    expect(view.currentHtml).toBe('另一篇笔记');
    expect(createViewDraftService).toHaveBeenCalledWith(expect.objectContaining({ currentHtml: '<p>正文</p>' }), expect.anything(), 'native', { allowCleanup: false });
    expect(syncToDraft).toHaveBeenCalledWith(expect.objectContaining({ sessionDigest: '摘要', sessionCoverBase64: 'cover.png', draftMediaId: '' }));
    expect(getDraftAssociation(plugin.settings, path)).toMatchObject({ mediaId: 'draft-id', accountId: 'one' });
    expect(await run('prepare')).toMatchObject({ code: 'DRAFT_EXISTS' });
    expect(syncToDraft).toHaveBeenCalledTimes(1);
  });

  it('切换账号或正文发生变化后阻止上传', async () => {
    const { run, plugin, vault, syncToDraft } = setup();
    const plan = await run('prepare');
    plugin.settings.wechatAccounts[0].appId = 'other';
    expect(await run('draft', { ...plan, confirm: 'true' })).toMatchObject({ code: 'NOT_AUTHORIZED' });
    plugin.settings.wechatAccounts[0].appId = 'wx';
    const next = await run('prepare');
    vault.read.mockResolvedValue('已修改');
    expect(await run('draft', { ...next, confirm: 'true' })).toMatchObject({ code: 'PREPARE_AGAIN' });
    expect(syncToDraft).not.toHaveBeenCalled();
  });

  it('缺失封面时不上传', async () => {
    const { draft, view, syncToDraft } = setup();
    view.getFirstImageFromArticle = () => null;
    expect(await draft()).toMatchObject({ code: 'COVER_REQUIRED' });
    expect(syncToDraft).not.toHaveBeenCalled();
  });

  it('拒绝并发、待核对标记保存失败和编号重放', async () => {
    const { run, plugin } = setup();
    plugin.saveSettings.mockResolvedValueOnce({ success: false });
    const params = { ticket: (await run('prepare')).ticket, confirm: 'true' };
    const inFlight = run('draft', params);
    expect(await run('prepare')).toMatchObject({ code: 'BUSY' });
    expect(await inFlight).toMatchObject({ code: 'PREPARATION_FAILED' });
    expect(await run('draft', params)).toMatchObject({ code: 'PREPARE_AGAIN' });
  });

  it('微信保存成功但本地关联保存失败时保留待核对状态', async () => {
    const { plugin, draft, run, syncToDraft } = setup();
    plugin.saveSettings.mockImplementation(async next => {
      if (!next.agentDraftPending) throw new Error('disk');
      plugin.settings = next;
      return { success: true };
    });
    expect(await draft()).toMatchObject({ ok: true, status: 'draft_saved', associationSaved: false });
    expect(await run('prepare')).toMatchObject({ code: 'NEEDS_VERIFICATION' });
    expect(syncToDraft).toHaveBeenCalledTimes(1);
  });

  it('素材处理期间撤销授权，阻止最终写入', async () => {
    const { plugin, draft, syncToDraft } = setup();
    syncToDraft.mockImplementationOnce(async options => {
      plugin.settings.agentDraftAccountId = '';
      await options.beforeDraftWrite();
      return { mediaId: 'unexpected', placeholderImageSources: [] };
    });
    expect(await draft()).toMatchObject({ code: 'PREPARATION_FAILED' });
    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });

  it.each(['断线', '空标识'])('写入后%s不泄露异常，重启后阻止重试', async reason => {
    const { plugin, draft, syncToDraft } = setup();
    syncToDraft.mockImplementationOnce(async options => {
      await options.beforeDraftWrite();
      if (reason === '断线') throw new Error('secret');
      return { mediaId: ' ', placeholderImageSources: [] };
    });
    expect(await draft()).toEqual({ ok: false, code: 'NEEDS_VERIFICATION' });
    const restarted = setup(plugin.settings);
    expect(await restarted.run('status')).toMatchObject({ needsVerification: true });
    expect(await restarted.run('prepare')).toMatchObject({ code: 'NEEDS_VERIFICATION' });
  });
});
