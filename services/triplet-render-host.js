/*
## 核心功能

为 Obsidian Markdown 异步后处理器提供临时可见的渲染宿主，并在序列化后清理。

## 输入

接收当前文档、渲染容器和是否启用宿主挂载的标记。

## 输出

输出 `mountTripletRenderHost`、`releaseTripletRenderHost`，供 triplet 渲染服务复用。

## 定位

位于 services/，属于渲染服务层；避免把 DOM 生命周期细节堆回渲染主流程。

## 依赖

关键依赖：`./dom-utils.js`。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 services 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import { getActiveDocument } from './dom-utils.js';

/**
 * @param {HTMLElement} container
 * @returns {HTMLElement | null}
 */
export function mountTripletRenderHost(container) {
  const activeDocument = getActiveDocument();
  if (!activeDocument?.body) return null;
  const host = activeDocument.createElement('div');
  host.setAttribute('data-owc-triplet-render-host', 'true');
  host.setAttribute('class', 'owc-triplet-render-host');
  activeDocument.body.appendChild(host);
  host.appendChild(container);
  return host;
}

/**
 * @param {HTMLElement | null} host
 * @param {HTMLElement} container
 */
export function releaseTripletRenderHost(host, container) {
  container?.remove();
  host?.remove();
}
