/*
## 核心功能
为 Agent 发现已登录的草稿或人工确认平台、预检目标并查询任务。
## 输入
已配对浏览器桥、平台编号、X 方式、图文标志或任务编号。
## 输出
只返回平台能力和任务状态，仅确认时返回目标账号名，不返回正文、链接或原始异常。
## 定位
只读服务，不入队、不写入设置、不注册命令。
## 依赖
浏览器插件 RPC 和已有额度策略。
## 维护规则
预检重新认证；不得把每日上限当作剩余额度。
*/
import { getDailyPlatformQuotaLimit, checkExtensionPolicyGate } from './obsidian-publisher-policy.js';

/**
 * @typedef {{id: string, name: string, capabilities: string[], supportsDraft?: boolean, draftOnly?: boolean, publish?: boolean}} PlatformMeta
 * @typedef {{id: string, isAuthenticated: boolean, username?: string}} AuthRow
 * @typedef {{status: string, needsVerification?: boolean}} TaskState
 * @typedef {{ok: boolean, extensionConnected?: boolean, tokenValid?: boolean, version?: string, capabilities?: Record<string, unknown>, quota?: unknown, proLicensed?: boolean}} Health
 * @typedef {{
 *   getStatus: () => Promise<{connected: boolean, authenticated: boolean}>, health: () => Promise<Health>,
 *   listSupportedPlatforms: () => Promise<PlatformMeta[]>, listPlatforms: (options: {forceRefresh: boolean}) => Promise<AuthRow[]>,
 *   checkAuth: (ids: string[], options: {forceRefresh: boolean}) => Promise<AuthRow[]>,
 *   getSyncTask: (id: string) => Promise<TaskState & {found: boolean, syncId: string, platforms: (TaskState & {id: string})[]}>
 * }} BrowserReader
 */
/** @param {unknown} id */
const validPlatform = id => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) && id !== 'weixin';
const taskStates = new Set(['queued', 'syncing', 'success', 'partial_success', 'failed', 'needs_verification', 'cancelled', 'human_loop', 'quota_blocked']);
const platformStates = new Set([...taskStates, 'saving', 'quota_skipped']);

/** @template Result @param {() => Promise<Result>} operation */
const read = async operation => {
  try {
    return await operation();
  } catch {
    throw new Error('BRIDGE_UNAVAILABLE');
  }
};

/** @param {BrowserReader} bridge */
const getSession = async bridge => {
  const status = await read(() => bridge.getStatus());
  if (!status?.connected || status.authenticated !== true) throw new Error('BRIDGE_UNAVAILABLE');
  const health = await read(() => bridge.health());
  if (health?.ok !== true || health.extensionConnected === false || health.tokenValid === false) throw new Error('BRIDGE_UNAVAILABLE');
  const capabilities = health.capabilities || {};
  if (capabilities.enqueueSyncArticle !== true || capabilities.getSyncTask !== true || capabilities.quotaPolicy !== true) {
    throw new Error('BRIDGE_UNSUPPORTED');
  }
  const gate = checkExtensionPolicyGate(health, { currentVersion: health.version, remotePolicySupported: capabilities.remotePolicy === true });
  if (!gate.allowed) throw new Error('EXTENSION_UPGRADE_REQUIRED');
  const metadata = await read(() => bridge.listSupportedPlatforms());
  if (!Array.isArray(metadata)) throw new Error('BRIDGE_UNAVAILABLE');
  const supported = metadata.filter(platform => {
    if (!validPlatform(platform?.id) || platform.draftOnly === false || platform.publish === true) return false;
    if (platform.id === 'x') return capabilities.xPublishMode === true;
    return platform.supportsDraft !== false && Array.isArray(platform.capabilities)
      && platform.capabilities.includes('draft') && platform.capabilities.includes('article');
  });
  return { capabilities, health, supported };
};

/** @param {AuthRow[]} rows @param {string} id */
const authenticated = (rows, id) => {
  if (!Array.isArray(rows)) return false;
  const matches = rows.filter(row => row?.id === id);
  return matches.length === 1 && matches[0].isAuthenticated === true;
};

/** @param {BrowserReader} bridge */
export const discoverPlatforms = async bridge => {
  const { supported, capabilities } = await getSession(bridge);
  const rows = await read(() => bridge.listPlatforms({ forceRefresh: true }));
  return supported.filter(platform => authenticated(rows, platform.id)).map(platform => ({
    id: platform.id, name: platform.name, authenticated: true,
    imageNote: platform.id === 'xiaohongshu' && capabilities.xiaohongshuImageNote === true && platform.capabilities.includes('image_upload'),
  }));
};

/** @param {BrowserReader} bridge @param {string[]} platforms @param {string} [xMode] @param {unknown} [imageNote] */
export const inspectTargets = async (bridge, platforms, xMode, imageNote = false) => {
  if (!Array.isArray(platforms) || !platforms.length || !platforms.every(validPlatform)
    || new Set(platforms).size !== platforms.length) throw new Error('INVALID_PLATFORMS');
  if (typeof imageNote !== 'boolean' || (imageNote && (platforms.length !== 1 || platforms[0] !== 'xiaohongshu'))) {
    throw new Error('INVALID_IMAGE_NOTE');
  }
  if (xMode !== undefined && (!platforms.includes('x') || !['auto', 'article', 'thread'].includes(xMode))) {
    throw new Error('INVALID_X_MODE');
  }
  const { supported, health, capabilities } = await getSession(bridge);
  const targets = platforms.map(id => supported.find(platform => platform.id === id));
  if (targets.some(target => !target)) throw new Error('UNSUPPORTED_PLATFORM');
  if (imageNote && (capabilities.xiaohongshuImageNote !== true || !targets[0].capabilities.includes('image_upload'))) {
    throw new Error('IMAGE_NOTE_UNSUPPORTED');
  }
  const limit = getDailyPlatformQuotaLimit(health.quota ? health : capabilities, 0);
  if (health.proLicensed !== true && platforms.length > limit) throw new Error('QUOTA_BLOCKED');
  const rows = await read(() => bridge.checkAuth(platforms, { forceRefresh: true }));
  if (!platforms.every(id => authenticated(rows, id))) throw new Error('NOT_AUTHENTICATED');
  const accounts = platforms.map(id => {
    const name = rows.find(row => row.id === id)?.username;
    if (typeof name !== 'string' || !name.trim()) throw new Error('ACCOUNT_UNKNOWN');
    return { id, name };
  });
  return { accounts, platforms: [...platforms], imageNote, xPublishMode: platforms.includes('x') ? xMode ?? 'auto' : undefined };
};

/** @param {Pick<BrowserReader, 'getSyncTask'>} bridge @param {string} id */
export const readAgentTask = async (bridge, id) => {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('INVALID_TASK_ID');
  const task = await read(() => bridge.getSyncTask(id));
  if (task?.found !== true || task.syncId !== id) throw new Error('TASK_NOT_FOUND');
  if (!Array.isArray(task.platforms) || task.platforms.some(row => !validPlatform(row?.id))) {
    throw new Error('TASK_INVALID');
  }
  const platforms = task.platforms.map(row => ({
    id: row.id, status: platformStates.has(row.status) ? row.status : 'unknown',
    needsVerification: row.needsVerification === true || row.status === 'needs_verification',
  }));
  return {
    syncId: id, status: taskStates.has(task.status) ? task.status : 'unknown', platforms,
    needsVerification: task.needsVerification === true || task.status === 'needs_verification' || platforms.some(row => row.needsVerification),
  };
};
