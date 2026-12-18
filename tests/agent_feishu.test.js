/*
## 核心功能
验证 Agent 飞书新建权限与持久化。
## 输入
模拟笔记、飞书接口与设置队列。
## 输出
断言请求顺序、脱敏结果和历史合并。
## 定位
离线测试，不访问真实云文档。
## 依赖
Vitest、Obsidian 测试宿主和飞书服务。
## 维护规则
禁止同名重绑、覆盖、转移和自动重试。
*/
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inspectFeishu, submitFeishu } from '../services/agent-feishu.js';
import { addFeishuUploadHistory, normalizeFeishuSyncSettings } from '../services/feishu-settings.js';
import { getRequestHost, uploadText } from './helpers/obsidian-host.js';

const { requestUrl } = getRequestHost();
const file = /** @type {import('obsidian').TFile} */ ({ path: 'notes/test.md', basename: 'test' });
const source = '正文\n```mermaid\ngraph LR;A-->B\n```';
const pending = { path: file.path, kind: 'feishu' };
const setup = () => {
  const target = normalizeFeishuSyncSettings({ enabled: true, appId: 'app', appSecret: 'secret', folderToken: 'folder', userId: 'owner' });
  const plugin = {
    app: /** @type {import('obsidian').App} */ ({}),
    settings: /** @type {PluginSettingsLike} */ ({}),
    saveSettings: vi.fn(async (/** @type {PluginSettingsLike} */ draft) => {
      plugin.settings = draft;
      return { success: true };
    }),
  };
  plugin.settings.feishuSync = target;
  const beforeWrite = vi.fn(async () => {
    expect(requestUrl).not.toHaveBeenCalled();
    plugin.settings = { ...plugin.settings, agentPublishPending: pending };
  });
  const submit = () => submitFeishu(plugin, file, source, beforeWrite);
  return { plugin, target, beforeWrite, submit };
};

describe('Agent 飞书仅新建', () => {
  beforeEach(() => {
    requestUrl.mockReset().mockImplementation(async request => {
      if (request.url.includes('tenant_access_token')) return { json: { code: 0, tenant_access_token: 'tenant', expire: 7200 } };
      if (request.url.includes('files/upload_all')) return { json: { code: 0, data: { file_token: 'temporary' } } };
      if (request.url.includes('import_tasks') && request.method === 'POST') return { json: { code: 0, data: { ticket: 'ticket' } } };
      if (request.url.includes('import_tasks/ticket')) return { json: { code: 0, data: { result: {
        job_status: 0, token: 'doc_token_456', url: 'https://feishu.cn/docx/doc_token_456',
      } } } };
      if (request.url.includes('files/temporary') && request.method === 'DELETE') return { json: { code: 0 } };
      throw new Error('unexpected request');
    });
  });

  it('拒绝未配置和已有历史的笔记', async () => {
    const { plugin, target, submit } = setup();
    target.enabled = false;
    expect(() => inspectFeishu(plugin.settings, file.path)).toThrow('NOT_AUTHORIZED');
    target.enabled = true;
    addFeishuUploadHistory(target, { sourcePath: file.path, docToken: 'old' });
    await expect(submit()).rejects.toThrow('DOCUMENT_EXISTS');
    expect(requestUrl).not.toHaveBeenCalled();
  });

  it('锁失败或确认时目标变化均不发请求', async () => {
    const { target, beforeWrite, submit } = setup();
    beforeWrite.mockRejectedValueOnce(new Error('WRITE_BLOCKED'));
    await expect(submit()).rejects.toThrow('WRITE_BLOCKED');
    beforeWrite.mockImplementationOnce(async () => { target.folderToken = 'changed'; });
    await expect(submit()).rejects.toThrow('PREPARE_AGAIN');
    expect(requestUrl).not.toHaveBeenCalled();
  });

  it('保留现场设置、锁和并发用量，禁止搜索、转移和远程渲染', async () => {
    const { plugin, target, beforeWrite, submit } = setup();
    target.apiUsage.count = 3;
    const handler = requestUrl.getMockImplementation();
    requestUrl.mockImplementationOnce(async request => {
      addFeishuUploadHistory(target, { sourcePath: 'other.md', docToken: 'other' });
      target.apiUsage.count += 4;
      plugin.settings = { ...plugin.settings, theme: 'latest', feishuSync: { ...target, custom: true } };
      return handler(request);
    });
    await expect(submit()).resolves.toEqual({ status: 'document_created', needsReview: false });
    expect(beforeWrite).toHaveBeenCalledTimes(1);
    expect(requestUrl.mock.calls.map(([request]) => request.method)).toEqual(['POST', 'POST', 'POST', 'GET', 'DELETE']);
    expect(uploadText(requestUrl.mock.calls[1][0])).toContain(source);
    expect(plugin.settings).toMatchObject({ agentPublishPending: pending, theme: 'latest', feishuSync: {
      custom: true, apiUsage: { count: 12 }, uploadHistory: [{ sourcePath: file.path, docToken: 'doc_token_456' }, { sourcePath: 'other.md' }],
    } });
  });

  it('导入响应丢失时保留待核对状态且不重试', async () => {
    const { plugin, submit } = setup();
    const handler = requestUrl.getMockImplementation();
    requestUrl.mockImplementation(async request => {
      if (request.url.includes('import_tasks')) throw new Error('secret');
      return handler(request);
    });
    await expect(submit()).rejects.toThrow('NEEDS_VERIFICATION');
    expect(requestUrl).toHaveBeenCalledTimes(3);
    expect(plugin.saveSettings).not.toHaveBeenCalled();
    expect(plugin.settings.agentPublishPending).toEqual(pending);
  });

  it('临时文件清理失败不重复创建，返回人工检查标记', async () => {
    const { submit } = setup();
    const handler = requestUrl.getMockImplementation();
    requestUrl.mockImplementation(async request => {
      if (request.method === 'DELETE') throw new Error('timeout');
      return handler(request);
    });
    await expect(submit()).resolves.toEqual({ status: 'document_created', needsReview: true });
    expect(requestUrl).toHaveBeenCalledTimes(5);
  });

  it('保存失败不释放锁', async () => {
    const { plugin, submit } = setup();
    plugin.saveSettings.mockResolvedValueOnce({ success: false });
    await expect(submit()).rejects.toThrow('NEEDS_VERIFICATION');
    expect(plugin.settings.agentPublishPending).toEqual(pending);
  });
});
