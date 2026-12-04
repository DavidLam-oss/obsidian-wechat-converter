/*
## 核心功能

维护待配对浏览器登记表，区分持久身份信息与每次重试都会变化的 detectedAt。

## 输入

接收现有待配对列表、extension hello、凭据指纹、拒绝原因和登记上限。

## 输出

输出 `mergePendingClientRegistry`，返回更新后的列表以及是否需要持久化。

## 定位

位于 services/，属于多平台桥接的纯数据模块；不处理 WebSocket、设置保存或 UI。

## 依赖

无外部运行时依赖。

## 维护规则

- 重复 hello 只允许刷新内存中的 detectedAt，不得触发持久化回调。
- 身份、凭据、浏览器信息或拒绝原因变化时必须报告 changed。
*/

/**
 * @typedef {{
 *   extensionInstanceId: string,
 *   credentialHash: string,
 *   detectedAt?: number,
 *   browserName?: string,
 *   profileLabel?: string,
 *   extensionVersion?: string,
 *   reason?: string,
 * }} PendingPairingLike
 */

/**
 * @typedef {{
 *   extensionInstanceId?: string,
 *   version?: string,
 *   browserName?: string,
 *   profileLabel?: string,
 * }} PendingHelloLike
 */

/**
 * @param {PendingPairingLike | null | undefined} left
 * @param {PendingPairingLike} right
 * @returns {boolean}
 */
function isSameDurablePendingClient(left, right) {
  if (!left) return false;
  return left.extensionInstanceId === right.extensionInstanceId
    && left.credentialHash === right.credentialHash
    && (left.browserName || '') === right.browserName
    && (left.profileLabel || '') === right.profileLabel
    && (left.extensionVersion || '') === right.extensionVersion
    && (left.reason || '') === right.reason;
}

/**
 * @param {PendingPairingLike[] | null | undefined} clients
 * @param {PendingHelloLike} hello
 * @param {string} credentialHash
 * @param {string} reason
 * @param {number} maxEntries
 * @returns {{ pendingClients: PendingPairingLike[], changed: boolean }}
 */
export function mergePendingClientRegistry(
  clients,
  hello,
  credentialHash,
  reason,
  maxEntries
) {
  const pendingClients = Array.isArray(clients)
    ? clients.map((client) => ({ ...client }))
    : [];
  const extensionInstanceId = String(hello?.extensionInstanceId || '');
  const next = {
    extensionInstanceId,
    credentialHash,
    detectedAt: Date.now(),
    browserName: hello?.browserName || '',
    profileLabel: hello?.profileLabel || '',
    extensionVersion: hello?.version || '',
    reason,
  };
  const index = pendingClients.findIndex(
    (client) => client.extensionInstanceId === extensionInstanceId
  );
  const previous = index >= 0 ? pendingClients[index] : null;
  const changed = !isSameDurablePendingClient(previous, next);
  if (index >= 0) pendingClients[index] = next;
  else pendingClients.push(next);
  pendingClients.sort(
    (left, right) => Number(right.detectedAt || 0) - Number(left.detectedAt || 0)
  );
  const limit = Number.isFinite(Number(maxEntries)) && Number(maxEntries) > 0
    ? Number(maxEntries)
    : pendingClients.length;

  return {
    pendingClients: pendingClients.slice(0, limit),
    changed,
  };
}
