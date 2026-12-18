/** Vitest's CommonJS resolver shares this mutable host with the plugin. */
import { vi } from 'vitest';

/** @returns {TestObsidianHost} */
export function getTestHost() {
  const host = require('obsidian');
  if (!('__applyExtensions' in host) || typeof host.__applyExtensions !== 'function') {
    throw new Error('Expected the Obsidian test resolver');
  }
  return /** @type {typeof host & TestObsidianHost} */ (host);
}

/** @returns {TestObsidianHost & TestRequestHost} */
export function getRequestHost() {
  const host = getTestHost();
  if ('requestUrl' in host && vi.isMockFunction(host.requestUrl)) {
    return /** @type {TestObsidianHost & TestRequestHost} */ (host);
  }
  /** @type {TestRequestHost['requestUrl']} */
  const requestUrl = vi.fn();
  return Object.assign(host, { requestUrl });
}

/** @param {import('obsidian').RequestUrlParam} request */
export function jsonBody(request) {
  if (typeof request.body !== 'string') throw new TypeError('Expected a JSON request body');
  return JSON.parse(request.body);
}

/** @param {import('obsidian').RequestUrlParam} request */
export function uploadText(request) {
  if (!request.body || typeof request.body === 'string') throw new TypeError('Expected a binary upload');
  return new TextDecoder().decode(new Uint8Array(request.body));
}
