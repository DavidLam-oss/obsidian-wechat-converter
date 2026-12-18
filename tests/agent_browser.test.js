/*
## 核心功能
验证 Agent 浏览器只读接口的授权、能力门禁和隐私边界。
## 输入
模拟的配对状态、平台元数据、认证与任务响应。
## 输出
断言脱敏状态和拒绝原因。
## 定位
浏览器桥契约测试，不连接真实账号。
## 依赖
Vitest、agent-browser。
## 维护规则
测试不得执行发布操作。
*/
import { describe, expect, it, vi } from 'vitest';
import { discoverPlatforms, inspectTargets, readAgentTask } from '../services/agent-browser.js';

function fixture() {
  const capabilities = { enqueueSyncArticle: true, quotaPolicy: true, getSyncTask: true, xPublishMode: true, xiaohongshuImageNote: true };
  const health = { ok: true, capabilities, quota: { mode: 'daily_platform_count', freeLimit: 1 }, proLicensed: false };
  const metadata = [
    { id: 'xiaohongshu', name: '小红书', capabilities: ['article', 'draft', 'image_upload'] },
    { id: 'x', name: 'X', capabilities: [] },
    { id: 'zhihu', name: '知乎', capabilities: ['article', 'draft'] },
    { id: 'public', name: '公开', capabilities: ['article'] },
    { id: 'offline', name: '未登录', capabilities: ['article', 'draft'] },
  ];
  const rows = metadata.map(({ id }) => ({ id, isAuthenticated: id !== 'offline', username: 'private' }));
  const bridge = {
    getStatus: vi.fn().mockResolvedValue({ connected: true, authenticated: true }),
    health: vi.fn().mockResolvedValue(health), listSupportedPlatforms: vi.fn().mockResolvedValue(metadata),
    listPlatforms: vi.fn().mockResolvedValue(rows), checkAuth: vi.fn().mockResolvedValue(rows),
    getSyncTask: vi.fn(), enqueueSyncArticle: vi.fn(),
  };
  return { bridge, health, metadata, capabilities };
}

describe('Agent 浏览器只读预检', () => {
  it('只展示已认证且支持草稿或人工确认的平台', async () => {
    const { bridge } = fixture();
    expect(await discoverPlatforms(bridge)).toEqual([
      { id: 'xiaohongshu', name: '小红书', authenticated: true, imageNote: true },
      { id: 'x', name: 'X', authenticated: true, imageNote: false },
      { id: 'zhihu', name: '知乎', authenticated: true, imageNote: false },
    ]);
    expect(bridge.listPlatforms).toHaveBeenCalledWith({ forceRefresh: true });
  });

  it.each(['enqueueSyncArticle', 'getSyncTask', 'quotaPolicy', 'xiaohongshuImageNote'])('缺少 %s 时不进入认证', async key => {
    const { bridge, capabilities } = fixture();
    capabilities[key] = false;
    await expect(inspectTargets(bridge, ['xiaohongshu'], undefined, true)).rejects.toThrow(/UNSUPPORTED/);
    expect(bridge.checkAuth).not.toHaveBeenCalled();
  });

  it('图文仅支持小红书草稿，不接受公开发布配置', async () => {
    const { bridge, metadata } = fixture();
    await expect(inspectTargets(bridge, ['x'], undefined, true)).rejects.toThrow('INVALID_IMAGE_NOTE');
    await expect(inspectTargets(bridge, ['xiaohongshu'], undefined, { publish: true })).rejects.toThrow('INVALID_IMAGE_NOTE');
    Object.assign(metadata[0], { draftOnly: false });
    await expect(inspectTargets(bridge, ['xiaohongshu'], undefined, true)).rejects.toThrow('UNSUPPORTED_PLATFORM');
    expect(bridge.checkAuth).not.toHaveBeenCalled();
  });

  it('按目标强制刷新认证，不使用历史快照或提交任务', async () => {
    const { bridge } = fixture();
    await inspectTargets(bridge, ['xiaohongshu'], undefined, true);
    expect(bridge.checkAuth).toHaveBeenCalledWith(['xiaohongshu'], { forceRefresh: true });
    await expect(inspectTargets(bridge, ['offline'], undefined)).rejects.toThrow('NOT_AUTHENTICATED');
    bridge.checkAuth.mockResolvedValue([]);
    await expect(inspectTargets(bridge, ['xiaohongshu'], undefined)).rejects.toThrow('NOT_AUTHENTICATED');
    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
  });

  it('仅对支持 X 模式的浏览器开放草稿与人工确认路径', async () => {
    const { bridge, capabilities } = fixture();
    for (const mode of ['auto', 'article', 'thread']) {
      expect((await inspectTargets(bridge, ['x'], mode)).xPublishMode).toBe(mode);
    }
    await expect(inspectTargets(bridge, ['x'], 'publish')).rejects.toThrow('INVALID_X_MODE');
    await expect(inspectTargets(bridge, ['zhihu'], 'thread')).rejects.toThrow('INVALID_X_MODE');
    capabilities.xPublishMode = false;
    await expect(inspectTargets(bridge, ['x'], 'thread')).rejects.toThrow('UNSUPPORTED_PLATFORM');
    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
  });

  it('免费额度不足时整批拒绝，Pro 保持目标顺序', async () => {
    const { bridge, health } = fixture();
    const targets = ['xiaohongshu', 'zhihu'];
    await expect(inspectTargets(bridge, targets)).rejects.toThrow('QUOTA_BLOCKED');
    health.proLicensed = true;
    expect((await inspectTargets(bridge, targets)).platforms).toEqual(targets);
  });

  it('未知结果保留核实标记，不返回文章、账号、链接或错误', async () => {
    const { bridge } = fixture();
    bridge.getSyncTask.mockResolvedValue({
      found: true, syncId: 'sync_1', status: 'cancelled', title: 'private', desc: 'private', orderedAssetIds: ['private'],
      platforms: [{ id: 'x', status: 'needs_verification', username: 'private', error: 'private', draftUrl: 'private' }],
    });
    expect(await readAgentTask(bridge, 'sync_1')).toEqual({
      syncId: 'sync_1', status: 'cancelled', needsVerification: true,
      platforms: [{ id: 'x', status: 'needs_verification', needsVerification: true }],
    });
    await expect(readAgentTask(bridge, 'sync_2')).rejects.toThrow('TASK_NOT_FOUND');
    bridge.getSyncTask.mockRejectedValue(new Error('private'));
    await expect(readAgentTask(bridge, 'sync_1')).rejects.toThrow(/^BRIDGE_UNAVAILABLE$/);
  });
});
