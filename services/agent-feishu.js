/*
## 核心功能
预检飞书目标并只新建一份云文档。
## 输入
已授权的设置、笔记、原文与写入前确认回调。
## 输出
仅返回创建状态与人工检查提示；配置绑定只供内存比较。
## 定位
连接本机命令与飞书同步服务。
## 依赖
Obsidian 请求接口、飞书设置与同步编排。
## 维护规则
禁止覆盖、重绑和重试；由调用方管理待核对标记。
*/
import { obsidianApi } from './obsidian-compat.js';
import { syncNoteToFeishu } from './feishu-sync.js';
import { addFeishuUploadHistory, findFeishuHistoryByPath, incrementFeishuApiUsage, normalizeFeishuSyncSettings } from './feishu-settings.js';

/** @param {PluginSettingsLike} settings @param {string} path */
export const inspectFeishu = (settings, path) => {
  const target = normalizeFeishuSyncSettings(settings.feishuSync);
  const { enabled, appId, appSecret, folderToken } = target;
  if (!enabled || !appId || !appSecret || !folderToken) throw new Error('NOT_AUTHORIZED');
  if (findFeishuHistoryByPath(target, path)) throw new Error('DOCUMENT_EXISTS');
  return { binding: JSON.stringify([appId, folderToken, appSecret]), name: '飞书云文档' };
}

/**
 * @param {Pick<import('./agent-cli.js').AgentPlugin, 'app'|'settings'|'saveSettings'> & {_saveQueue?: Promise<void>}} plugin
 * @param {import('obsidian').TFile} file
 * @param {string} source
 * @param {() => Promise<void>} beforeWrite
 * @returns {Promise<{status: 'document_created', needsReview: boolean}>}
 */
export const submitFeishu = async (plugin, file, source, beforeWrite) => {
  const { path } = file;
  const { binding } = inspectFeishu(plugin.settings, path);
  const settings = normalizeFeishuSyncSettings(plugin.settings.feishuSync);
  settings.apiUsage.count = 0;
  const checkTarget = () => {
    if (file.path !== path || inspectFeishu(plugin.settings, path).binding !== binding) throw new Error('PREPARE_AGAIN');
  };
  if (typeof obsidianApi.requestUrl !== 'function') throw new Error('WRITE_BLOCKED');
  let started = false;
  try {
    const result = await syncNoteToFeishu({
      app: plugin.app, settings, activeFile: file, markdown: source,
      requestUrl: obsidianApi.requestUrl, createOnly: true, mermaidRenderMode: 'source',
      beforeWrite: async () => {
        checkTarget();
        await beforeWrite();
        checkTarget();
        started = true;
      },
    });
    await plugin._saveQueue;
    checkTarget();
    const raw = plugin.settings.feishuSync;
    const latest = normalizeFeishuSyncSettings(raw);
    if (!raw || typeof raw !== 'object' || latest.uploadHistory.some(item => item.docToken === result.docToken)) {
      throw new Error('NEEDS_VERIFICATION');
    }
    addFeishuUploadHistory(latest, { title: result.title, url: result.url, docToken: result.docToken, sourcePath: path });
    const apiUsage = incrementFeishuApiUsage(latest, settings.apiUsage.count);
    const saved = await plugin.saveSettings({ ...plugin.settings, feishuSync: { ...raw, uploadHistory: latest.uploadHistory, apiUsage } });
    if (!saved?.success) throw new Error('NEEDS_VERIFICATION');
    return { status: 'document_created', needsReview: Boolean(result.cleanupWarning || result.imageSummary.failed || result.imageSummary.skipped) };
  } catch (error) {
    if (started) throw new Error('NEEDS_VERIFICATION');
    throw error;
  }
};
