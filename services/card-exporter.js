/*
## 核心功能

卡片导出编排服务（B04，§5.4/§6.1/§6.2）：输出资格再校验（快照/版本/省略确认/选择/预算）、
安全批次目录创建（冲突重生成 ≤5 次）、逐页「捕获 → PNG 核验 → 排他写盘 → 落账」、
取消检查点（不中断已启动页）、失败批次的清单记录与修复续跑、同快照失败页重试与清单单独重试。
清单**只在批次出现失败页时才落盘**（干净批次不留文件，见下方「关键语义」）。

## 输入

`createCardExporter({ fs, now, capturePageBytes, onProgress })`：
- `fs` 适配器（vault 相对路径，全部注入以保证可测试）：`exists/mkdir/readText/writeBinary/
  createBinaryExclusive（create-only，绝不覆盖）/realpath（无法验证返回 null → 拒绝输出）`。
- `capturePageBytes({ pageId, ordinal })`：调用方注入的离屏重渲 + 捕获回调（本层无 DOM）。
- `onProgress(event)`（可选）：`{ stage: "begin"|"page"|"done", total, settled, saved, failed, current? }`，
  供上层刷新导出进度 UI；回调抛错被吞掉，不影响导出语义。
- `exportCards(input)`：session、snapshotId、sourcePath、rootPath、configDir、scale、pageSize、
  pages（{pageId, ordinal}）。省略不阻断导出（2026-09-20 David 定，确认闸门已退役）。

## 输出

导出控制器：`run()`（自动流程）、`retryManifest()`（清单单独重试，可收尾）、`resume()`
（清单修复后继续剩余页）、`retryFailedPages()`（同批次同快照重试失败页，成功页不重写）、
`getBatchInfo()`。结果结构化区分图片失败（capture/io/path）与清单失败（manifestPending），
错误细节经 sanitizeExportMessage 脱敏。

## 关键语义（§6.1/§6.2）

- **清单只在失败页出现时落盘**（2026-09-12 定）：全部成功或用户取消的批次**不写** export-manifest.json；
  第一个 failed 页出现时启用落盘，此后每次图片落盘后与收尾各写一次。理由：清单的价值只在
  「哪几页没导成、为什么」；干净批次写出去的是零信息量噪声，普通用户打开目录只会困惑。
- 清单写入失败 → 保留已存图片与内存记录、停止后续页（paused-manifest），不报整批成功；
  收尾写入失败标记 manifestPending（此时必然已有失败页，记录确实有价值）。
- 取消后不再调度下一页；已启动页写入成功仍计入已保存，不删除已存文件伪装取消更早。
- 批次内 createBinaryExclusive 遇非本任务同名文件 → 立即停止整批，不覆盖/改名/删除。
- 已成功 PNG 不可变；清单是本任务拥有的可更新文件，直接覆盖写（批次归属由批次目录创建语义保证）。
- **导出全程不在 vault 内创建或删除任何临时文件**：瞬时文件会触发同步类插件（Obsidian Sync /
  fast-note-sync 等）的文件事件，删除同步到远端时可能报「记录不存在」并弹错误提示；
  因此清单更新采用直接覆盖写，不采用「写临时文件再改名/删除」的写法。新增写盘能力须遵守这条。
- 每页到达终态（saved/failed/canceled）均落账到任务，供进度 UI 与结果页读取；未尝试的 skipped 页不落账。
- realpath 无法验证（能力不可验证）或祖先重定向出 vault 根 → 拒绝该位置。

## 定位

位于 services/，卡片导出的编排层；路径净化/保留目录等纯逻辑在 card-export-paths.js。
任务生命周期（begin/record/cancel/complete）经注入的 session 完成，本层不自建任务状态。

## 依赖

`./card-export-paths.js`（validateExportRoot/buildNoteDirName/buildBatchDirName/imageFileName/
sanitizeExportMessage/EXPORT_MANIFEST_NAME/MAX_BATCH_DIR_ATTEMPTS）、
`./card-render-capture.js`（readPngSize，PNG 头核验；不触发捕获引擎加载）。
不导入 Obsidian/DOM；fs 与捕获均依赖注入，可在 node 下独立测试。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 services 的文件夹 README 是否仍准确。
- 安全/冲突语义变更须同步 tests/card_exporter.test.js、tests/card_export_manifest.test.js 与规划 §6.1/§6.2。
- 禁止在此引入 DOM、Obsidian app 或直接调用捕获引擎（捕获经注入回调）。
*/

import {
  COVER_EXPORT_FILE_NAME,
  EXPORT_MANIFEST_NAME,
  MAX_BATCH_DIR_ATTEMPTS,
  buildBatchDirName,
  buildNoteDirName,
  imageFileName,
  sanitizeExportMessage,
  validateExportRoot,
} from './card-export-paths.js';
import { readPngSize, computeCardPixelSize } from './card-render-capture.js';

/** 导出预算（§5.5 初始值；C04 复核校准） */
export const CARD_EXPORT_LIMITS = Object.freeze({
  /** 每批最多页数 */
  MAX_PAGES_PER_BATCH: 50,
  /** 每批输出总像素上限（宽×高×scale² 累计） */
  MAX_TOTAL_OUTPUT_PIXELS: 150_000_000,
});

/** @typedef {"saved"|"failed"|"pending"|"canceled"|"skipped"} CardExportPageStatus */

/**
 * @typedef {{
 *   pageId: string, ordinal: number, fileName: string, status: CardExportPageStatus,
 *   bytes?: number, width?: number, height?: number, reason?: string, detail?: string
 * }} CardExportPageEntry
 */

/**
 * @typedef {{
 *   status: "completed"|"partial"|"failed"|"canceled"|"paused-manifest",
 *   manifestPending: boolean, batchDir: string, manifestPath: string,
 *   summary: { total: number, saved: number, failed: number, canceled: number, skipped: number },
 *   results: CardExportPageEntry[], reason?: string
 * }} CardExportOutcome
 */

/** fs 适配器契约说明见文件头；此处仅 JSDoc 形状，无运行时校验。 */

/**
 * @param {{
 *   session: import('./card-session.js').CardNoteSessionLike,
 *   fs: {
 *     exists(path: string): Promise<boolean>,
 *     mkdir(path: string): Promise<void>,
 *     createBinaryExclusive(path: string, bytes: Uint8Array): Promise<{ ok: boolean, reason?: string, message?: string }>,
 *     writeBinary(path: string, bytes: Uint8Array): Promise<void>,
 *     readText(path: string): Promise<string>,
 *     realpath(path: string): Promise<string | null>,
 *   },
 *   now?: () => Date,
 *   capturePageBytes: (input: { pageId: string, ordinal: number }) => Promise<{ bytes: Uint8Array }>,
 *   interPageDelayMs?: number,
 *   onProgress?: (event: { stage: "begin"|"page"|"done", total: number, settled: number, saved: number, failed: number, current?: number }) => void,
 * }} deps
 */
export function createCardExporter(deps) {
  const { session, fs, capturePageBytes } = deps;
  const onProgress = typeof deps.onProgress === 'function' ? deps.onProgress : null;
  const now = deps.now || (() => new Date());
  const interPageDelayMs = typeof deps.interPageDelayMs === 'number' && deps.interPageDelayMs > 0 ? deps.interPageDelayMs : 0;

  /**
   * 逐层核验路径及其存在祖先的真实位置仍在 vault 根内（§6.1 符号链接/重定向防护）。
   * realpath 返回 null（不存在或能力不可验证）：不存在 → 后续靠 createBinaryExclusive；
   * 能力不可验证由 fs 实现保证（无法验证必须返回特殊错误而非 null——契约约定
   * 「不存在返回 null，不可验证抛错」，抛错一律按拒绝处理）。
   * @param {string} path
   * @returns {Promise<{ ok: boolean, reason?: string }>}
   */
  async function verifyPathInsideRoot(path) {
    /** @type {string | null} */
    let rootReal = null;
    try {
      rootReal = await fs.realpath('');
    } catch {
      return { ok: false, reason: 'realpath-unavailable' };
    }
    if (!rootReal) return { ok: false, reason: 'realpath-unavailable' };
    const prefix = rootReal.endsWith('/') ? rootReal : `${rootReal}/`;
    const segments = String(path).split('/').filter(Boolean);
    /** @type {string[]} */
    const chain = [];
    let probe = segments.join('/');
    while (probe) {
      chain.push(probe);
      probe = probe.includes('/') ? probe.slice(0, probe.lastIndexOf('/')) : '';
    }
    for (const part of chain) {
      /** @type {string | null} */
      let real = null;
      try {
        real = await fs.realpath(part);
      } catch {
        return { ok: false, reason: 'realpath-unavailable' };
      }
      if (real === null) continue; // 尚不存在：无重定向载体，写入由排他创建兜底
      if (real !== rootReal && !real.startsWith(prefix)) {
        return { ok: false, reason: 'path-redirect' };
      }
    }
    return { ok: true };
  }

  /**
   * 导出控制器（与 deps.session 绑定；批次状态跨 retry/resume 存续）。
   */
  function createCardExporterForSession() {
    /** @type {ReturnType<typeof buildManifestState> | null} */
    let manifestState = null;
    /** @type {string | null} */
    let jobId = null;
    /** @type {Array<{ pageId: string, ordinal: number }>} */
    let remaining = [];
    let phase = /** @type {"idle"|"running"|"paused-manifest"|"done"} */ ('idle');
    /** @type {string | null} */
    let snapshotIdRef = null;
    /** 同步占位：exportCards 校验段无 await，从入口到首个 await 之间防并发穿透 */
    let runActive = false;
    /** 清单健康位：更新失败置 false，修复成功（retryManifest）才允许 resume 续跑（§6.1） */
    let manifestHealthy = true;
    /** 首份空清单是否成功落盘过：决定「最终清单失败」是否算 manifestPending（未开始 ≠ 记录未完成） */
    let manifestEverWritten = false;
    /**
     * 本次批次是否需要清单落盘（2026-09-12 定，David）：**干净批次不留文件**。
     * 清单只在「有页没导成」时才有信息价值（哪几页失败、为什么）；全部成功时它是零信息量的噪声，
     * 普通用户打开导出目录只会困惑。因此不再在任务开始、每页成功时写盘——
     * 由 patchPage 在首个 failed 页出现时置位；下载失败/取消的批次不落清单。
     */
    let manifestPersistRequested = false;
    /** 已收尾但最终清单写失败：retryManifest 修复成功后需再 finalize 更新任务状态 */
    let needsFinalSettle = false;

    /**
     * @param {{ batchId: string, batchDir: string, sourcePath: string, snapshotId: string,
     *   layoutKey: string, scale: number, pages: Array<{ pageId: string, ordinal: number }> }} input
     */
    function buildManifestState(input) {
      /** @type {CardExportPageEntry[]} */
      const pages = input.pages.map((page) => {
        const isCover = page.pageId === 'cover' || page.ordinal === 0;
        const defaultFileName = isCover ? COVER_EXPORT_FILE_NAME : imageFileName(page.ordinal);
        return {
          pageId: page.pageId,
          ordinal: page.ordinal,
          fileName: (/** @type {{fileName?: string}} */ (page)).fileName || defaultFileName,
          status: 'pending',
        };
      });
      return {
        batchId: input.batchId,
        batchDir: input.batchDir,
        manifestPath: `${input.batchDir}/${EXPORT_MANIFEST_NAME}`,
        sourcePath: input.sourcePath,
        snapshotId: input.snapshotId,
        layoutKey: input.layoutKey,
        scale: input.scale,
        createdAt: now().toISOString(),
        updatedAt: now().toISOString(),
        pages,
      };
    }

    /** @param {{ status: CardExportPageStatus, reason?: string, detail?: string, bytes?: number, width?: number, height?: number }} patch */
    function patchPage(pageId, patch) {
      const entry = manifestState ? manifestState.pages.find((p) => p.pageId === pageId) : null;
      if (!entry) return;
      Object.assign(entry, patch);
      // 失败页一出现，清单才开始有意义（任何失败路径都必须走 patchPage，故此处收口）
      if (patch.status === 'failed') manifestPersistRequested = true;
    }

    function manifestPayload() {
      if (!manifestState) return null;
      const saved = manifestState.pages.filter((p) => p.status === 'saved').length;
      const failed = manifestState.pages.filter((p) => p.status === 'failed').length;
      const canceled = manifestState.pages.filter((p) => p.status === 'canceled').length;
      const skipped = manifestState.pages.filter((p) => p.status === 'skipped').length;
      manifestState.updatedAt = now().toISOString();
      return {
        manifestVersion: 1,
        batchId: manifestState.batchId,
        batchDir: manifestState.batchDir,
        snapshotId: manifestState.snapshotId,
        layoutKey: manifestState.layoutKey,
        sourcePath: manifestState.sourcePath,
        scale: manifestState.scale,
        createdAt: manifestState.createdAt,
        updatedAt: manifestState.updatedAt,
        summary: {
          total: manifestState.pages.length, saved, failed, canceled, skipped,
        },
        pages: manifestState.pages.map((p) => {
          /** @type {Record<string, unknown>} */
          const row = {
            pageId: p.pageId, ordinal: p.ordinal, fileName: p.fileName, status: p.status,
          };
          if (p.bytes !== undefined) row.bytes = p.bytes;
          if (p.width !== undefined) row.width = p.width;
          if (p.height !== undefined) row.height = p.height;
          if (p.reason) row.reason = p.reason;
          if (p.detail) row.detail = p.detail;
          return row;
        }),
      };
    }

    /**
     * 清单更新：直接覆盖写本任务拥有的清单文件（批次归属由批次目录的创建语义保证）。
     * 刻意不用「临时文件 + 改名/删除」：vault 内的瞬时文件会被同步类插件当作新增/删除事件
     * 同步到远端，删除远端并不存在的记录时服务端会返回错误（用户可见的错误弹窗）。
     * @returns {Promise<{ ok: boolean, reason?: string, detail?: string, skipped?: boolean }>}
     */
    async function updateManifest(options = {}) {
      if (!manifestState) return { ok: false, reason: 'manifest-state-missing' };
      // 干净批次不落盘：没有失败页时清单是本任务内部的进度账本，写出去只是噪声（见 manifestPersistRequested）
      if (!manifestPersistRequested && options.force !== true) return { ok: true, skipped: true };
      const payload = manifestPayload();
      if (!payload) return { ok: false, reason: 'manifest-state-missing' };
      const bytes = new TextEncoder().encode(JSON.stringify(payload, null, 2));
      try {
        await fs.writeBinary(manifestState.manifestPath, bytes);
      } catch (error) {
        manifestHealthy = false;
        return { ok: false, reason: 'manifest-write-failed', detail: sanitizeExportMessage(error instanceof Error ? error.message : String(error)) };
      }
      manifestHealthy = true;
      manifestEverWritten = true;
      return { ok: true };
    }

    /** 进度计数（以清单为权威来源）：settled 为已定页数（saved/failed/canceled/skipped） */
    function progressCounts() {
      const pages = manifestState ? manifestState.pages : [];
      let settled = 0;
      let saved = 0;
      let failed = 0;
      for (const page of pages) {
        if (page.status === 'pending') continue;
        settled += 1;
        if (page.status === 'saved') saved += 1;
        else if (page.status === 'failed') failed += 1;
      }
      return { total: pages.length, settled, saved, failed };
    }

    /**
     * 进度回调（展示层可选接入）：回调自身抛错不得影响导出语义。
     * @param {"begin"|"page"|"done"} stage
     * @param {{ current?: number }} [extra]
     */
    function emitProgress(stage, extra = {}) {
      if (!onProgress) return;
      try {
        onProgress({ stage, ...progressCounts(), ...extra });
      } catch {
        // 展示层异常不影响导出结果，忽略
      }
    }

    /**
     * 单页终态落账（saved/failed/canceled 统一进入任务）：进度 UI 与结果页读同一份记录；
     * 未尝试的 skipped 页不落账，避免与「失败」混淆。
     * @param {string} pageId
     * @param {{ status: "saved"|"failed"|"canceled", bytes?: number, width?: number, height?: number, reason?: string }} result
     */
    function recordResult(pageId, result) {
      if (!jobId) return;
      session.recordPageResult(jobId, pageId, result);
    }

    /** @returns {{ total: number, saved: number, failed: number, canceled: number, skipped: number }} */
    function summaryOf() {
      const pages = manifestState ? manifestState.pages : [];
      return {
        total: pages.length,
        saved: pages.filter((p) => p.status === 'saved').length,
        failed: pages.filter((p) => p.status === 'failed').length,
        canceled: pages.filter((p) => p.status === 'canceled').length,
        skipped: pages.filter((p) => p.status === 'skipped').length,
      };
    }

    /**
     * 收尾：尽力写最终清单 → 状态映射 → completeExport。
     * @param {{ canceled?: boolean }} flags
     * @returns {Promise<CardExportOutcome>}
     */
    async function finalize(flags = {}) {
      phase = 'running';
      const finalWrite = await updateManifest();
      const finalWriteFailed = !finalWrite.ok;
      needsFinalSettle = finalWriteFailed;
      const manifestPending = finalWriteFailed && manifestEverWritten;
      const summary = summaryOf();
      const cancelRequested = flags.canceled === true ||
        Boolean(jobId && session.getActiveJob()?.cancelRequested);
      /** @type {CardExportOutcome["status"]} */
      let status;
      if (cancelRequested) status = 'canceled';
      else if (manifestPending && summary.saved > 0) status = 'partial';
      else if (manifestPending) status = 'failed';
      else if (summary.saved === summary.total && summary.total > 0) status = 'completed';
      else if (summary.saved === 0) status = 'failed';
      else status = 'partial';
      const summaryText = `已保存 ${summary.saved} / ${summary.total} 张` +
        (summary.failed ? `，${summary.failed} 张失败` : '') +
        (manifestPending ? '；结果记录（清单）未完成' : '');
      if (jobId) {
        session.completeExport(jobId, { status, summary: summaryText });
        jobId = null;
      }
      phase = 'done';
      runActive = false;
      emitProgress('done');
      return {
        status,
        manifestPending,
        batchDir: manifestState ? manifestState.batchDir : '',
        manifestPath: manifestState ? manifestState.manifestPath : '',
        summary,
        results: manifestState ? manifestState.pages.map((p) => ({ ...p })) : [],
        reason: finalWriteFailed ? 'manifest-write-failed' : undefined,
      };
    }

    /**
     * 逐页循环：取消检查点 → 捕获 → PNG 核验 → realpath 核验 → 排他写盘 → 落账 → 清单更新。
     * 页首发出进度事件（含当前页号，供「正在渲染第 N 页」）；每页进入终态即落账到任务。
     * @returns {Promise<{ pausedManifest: boolean, stopReason?: string }>}
     */
    async function runPageLoop() {
      while (remaining.length > 0) {
        if (jobId && !session.shouldStartNextPage(jobId)) {
          for (const page of remaining) {
            patchPage(page.pageId, { status: 'canceled' });
            recordResult(page.pageId, { status: 'canceled' });
          }
          remaining = [];
          return { pausedManifest: false };
        }
        const page = /** @type {{ pageId: string, ordinal: number }} */ (remaining.shift());
        emitProgress('page', { current: page.ordinal });
        /** @type {{ bytes: Uint8Array }} */
        let captured;
        try {
          captured = await capturePageBytes({ pageId: page.pageId, ordinal: page.ordinal });
        } catch (error) {
          patchPage(page.pageId, {
            status: 'failed',
            reason: 'capture-failed',
            detail: sanitizeExportMessage(error instanceof Error ? error.message : String(error)),
          });
          recordResult(page.pageId, { status: 'failed', reason: 'capture-failed' });
          continue;
        }
        /** @type {{ width: number, height: number }} */
        let size;
        try {
          size = readPngSize(captured.bytes);
        } catch {
          patchPage(page.pageId, { status: 'failed', reason: 'capture-invalid', detail: '非 PNG 输出' });
          recordResult(page.pageId, { status: 'failed', reason: 'capture-invalid' });
          continue;
        }
        const isCover = page.pageId === 'cover' || page.ordinal === 0;
        const defaultFileName = isCover ? COVER_EXPORT_FILE_NAME : imageFileName(page.ordinal);
        const fileName = (/** @type {{fileName?: string}} */ (page)).fileName || defaultFileName;
        const imagePath = manifestState ? `${manifestState.batchDir}/${fileName}` : '';
        const security = await verifyPathInsideRoot(imagePath);
        if (!security.ok) {
          patchPage(page.pageId, { status: 'failed', reason: security.reason || 'path-redirect' });
          recordResult(page.pageId, { status: 'failed', reason: security.reason || 'path-redirect' });
          for (const rest of remaining) patchPage(rest.pageId, { status: 'skipped' });
          remaining = [];
          return { pausedManifest: false, stopReason: security.reason || 'path-redirect' };
        }
        const write = await fs.createBinaryExclusive(imagePath, captured.bytes);
        if (!write.ok) {
          if (write.reason === 'conflict') {
            // 非本任务创建的同名文件：立即停止整批，不覆盖、改名认领或删除（§6.1）
            patchPage(page.pageId, { status: 'failed', reason: 'path-conflict' });
            recordResult(page.pageId, { status: 'failed', reason: 'path-conflict' });
            for (const rest of remaining) patchPage(rest.pageId, { status: 'skipped' });
            remaining = [];
            return { pausedManifest: false, stopReason: 'path-conflict' };
          }
          patchPage(page.pageId, {
            status: 'failed',
            reason: 'write-failed',
            detail: sanitizeExportMessage(write.message || 'binary create failed'),
          });
          recordResult(page.pageId, { status: 'failed', reason: 'write-failed' });
          continue;
        }
        patchPage(page.pageId, {
          status: 'saved',
          bytes: captured.bytes.byteLength,
          width: size.width,
          height: size.height,
        });
        recordResult(page.pageId, {
          status: 'saved',
          bytes: captured.bytes.byteLength,
          width: size.width,
          height: size.height,
        });
        const manifestUpdate = await updateManifest();
        if (!manifestUpdate.ok) {
          // 已存图片与内存记录保留；停止后续页，等待清单修复（§6.1 部分成功语义）
          patchPage(page.pageId, { status: 'saved' });
          return { pausedManifest: true, stopReason: 'manifest-write-failed' };
        }
        if (interPageDelayMs > 0 && remaining.length > 0) {
          await new Promise((resolve) => {
            window.setTimeout(resolve, interPageDelayMs);
          });
        }
      }
      return { pausedManifest: false };
    }

    /**
     * 导出入口：资格再校验 → 批次目录 → 任务 → 首份清单 → 逐页循环 → 收尾。
     * @param {{
     *   rootPath: string, configDir?: string, snapshotId: string, sourcePath: string,
     *   scale: number, pageSize: { width: number, height: number },
     *   pages: Array<{ pageId: string, ordinal: number, fileName?: string }>,
     * }} input
     * @returns {Promise<CardExportOutcome | { ok: false, reason: string, detail?: string }>}
     */
    async function exportCards(input) {
      if (runActive) {
        return { ok: false, reason: 'export-in-progress' };
      }
      if (phase === 'paused-manifest') {
        // 前序批次已暂停且未续跑，用户发起新导出时先将旧批次按取消收尾，释放会话锁与快照引用
        await finalize({ canceled: true });
      }
      if (phase !== 'idle' && phase !== 'done') {
        return { ok: false, reason: 'export-in-progress' };
      }
      const pages = Array.isArray(input.pages) ? input.pages : [];
      if (pages.length === 0) return { ok: false, reason: 'no-pages' };
      const seenIds = new Set();
      const seenOrdinals = new Set();
      for (const page of pages) {
        const ordinal = Math.floor(Number(page?.ordinal));
        // 封面页（C01③）固定 pageId='cover'、ordinal=0、fileName='cover.png'；正文页仍要求 ordinal ≥ 1
        const isCover = String(page?.pageId) === 'cover';
        if (!page?.pageId || !Number.isFinite(ordinal) || (!isCover && ordinal < 1)) return { ok: false, reason: 'page-invalid' };
        if (isCover && String(page.fileName || '') !== COVER_EXPORT_FILE_NAME) return { ok: false, reason: 'page-invalid' };
        if (seenIds.has(page.pageId) || seenOrdinals.has(ordinal)) return { ok: false, reason: 'page-duplicate' };
        seenIds.add(page.pageId);
        seenOrdinals.add(ordinal);
      }
      // 页数与总像素预算（§5.5；像素口径统一走 computeCardPixelSize，§4.3）
      if (pages.length > CARD_EXPORT_LIMITS.MAX_PAGES_PER_BATCH) return { ok: false, reason: 'budget-pages' };
      const scale = Number(input.scale) || 2;
      const width = Number(input.pageSize?.width) || 0;
      const height = Number(input.pageSize?.height) || 0;
      if (!(width > 0) || !(height > 0)) return { ok: false, reason: 'page-size-missing' };
      // 整个 pageSize（含 heightExact）交给统一取整口径（§4.3）
      const pixelSize = computeCardPixelSize(/** @type {{ width: number, height: number, heightExact?: number }} */ (input.pageSize), scale);
      const perPagePixels = pixelSize.width * pixelSize.height;
      if (perPagePixels * pages.length > CARD_EXPORT_LIMITS.MAX_TOTAL_OUTPUT_PIXELS) {
        return { ok: false, reason: 'budget-pixels' };
      }
      // 快照与版本（§5.4 禁止导出旧结果）
      const snapshot = session.getSnapshot(String(input.snapshotId || ''));
      if (!snapshot) return { ok: false, reason: 'snapshot-missing' };
      if (snapshot.layoutKey !== session.currentLayoutKey()) return { ok: false, reason: 'version-changed' };
      // 计划页数边界（ ordinal 不得超出快照页计划）
      const planPages = snapshot.plan && typeof snapshot.plan === 'object'
        ? /** @type {{ pages?: unknown[] }} */ (snapshot.plan).pages
        : null;
      const pageCount = Array.isArray(planPages) ? planPages.length : 0;
      if (pageCount > 0 && pages.some((p) => Math.floor(Number(p.ordinal)) > pageCount)) {
        return { ok: false, reason: 'page-out-of-range' };
      }
      // 路径配置校验（§6.1）——以上校验全部同步，此后进入异步段前先同步占位防并发
      const rootCheck = validateExportRoot(input.rootPath, { configDir: input.configDir });
      if (rootCheck.ok === false) return { ok: false, reason: String(rootCheck.reason) };
      const root = rootCheck.root;
      runActive = true;

      // 批次目录：`<笔记名>/<本地时间戳>`；同一秒重复导出时追加序号，最多 5 次（§6.1）
      // 时间戳在循环外冻结，保证冲突重试期间名字前缀稳定（同一批只差序号）。
      const noteDir = buildNoteDirName(input.sourcePath).dirName;
      const batchDate = now();
      /** @type {string | null} */
      let batchDir = null;
      /** @type {string | null} */
      let batchId = null;
      for (let attempt = 0; attempt < MAX_BATCH_DIR_ATTEMPTS; attempt += 1) {
        const candidateId = buildBatchDirName({ now: () => batchDate, attempt });
        const candidate = `${root}/${noteDir}/${candidateId}`;
        if (await fs.exists(candidate)) continue;
        batchDir = candidate;
        batchId = candidateId;
        break;
      }
      if (!batchDir || !batchId) {
        runActive = false;
        return { ok: false, reason: 'batch-conflict' };
      }
      try {
        await fs.mkdir(batchDir);
      } catch (error) {
        runActive = false;
        return { ok: false, reason: 'mkdir-failed', detail: sanitizeExportMessage(error instanceof Error ? error.message : String(error)) };
      }
      const dirSecurity = await verifyPathInsideRoot(batchDir);
      if (!dirSecurity.ok) {
        runActive = false;
        return { ok: false, reason: dirSecurity.reason || 'path-redirect' };
      }

      // 任务生命周期：单会话单任务；retain 失败（快照资源已最终释放）按快照失效拒绝
      const orderedPages = [...pages].sort((a, b) => Math.floor(a.ordinal) - Math.floor(b.ordinal));
      snapshotIdRef = String(input.snapshotId);
      /** @type {ReturnType<typeof session.beginExportJob>} */
      let jobBegin;
      try {
        jobBegin = session.beginExportJob({
          snapshotId: String(input.snapshotId),
          pageIds: orderedPages.map((p) => p.pageId),
          scale,
        });
      } catch {
        runActive = false;
        return { ok: false, reason: 'snapshot-released' };
      }
      if (!jobBegin.ok || !jobBegin.job) {
        runActive = false;
        return { ok: false, reason: jobBegin.reason || 'job-begin-failed' };
      }
      jobId = jobBegin.job.jobId;

      manifestState = buildManifestState({
        batchId, batchDir, sourcePath: String(input.sourcePath || ''),
        snapshotId: String(input.snapshotId), layoutKey: snapshot.layoutKey,
        scale, pages: orderedPages,
      });
      // fileName 一并带入队列（C01③ 封面页 cover.png 不走 imageFileName 回落）
      remaining = orderedPages.map((p) => {
        const isCover = p.pageId === 'cover' || p.ordinal === 0;
        const defaultFileName = isCover ? COVER_EXPORT_FILE_NAME : imageFileName(p.ordinal);
        return {
          pageId: p.pageId,
          ordinal: Math.floor(p.ordinal),
          fileName: (/** @type {{fileName?: string}} */ (p)).fileName || defaultFileName,
        };
      });

      // 刻意不再写「首份空清单」：批次目录已创建成功，该位置可写这件事已经成立；
      // 而清单要到出现失败页才有内容，任务一开始就落一份空账本只是给用户留垃圾（2026-09-12 策略）。
      phase = 'running';
      emitProgress('begin');
      const loopResult = await runPageLoop();
      if (loopResult.pausedManifest) {
        phase = 'paused-manifest';
        runActive = false;
        return {
          status: 'paused-manifest',
          manifestPending: true,
          batchDir: manifestState.batchDir,
          manifestPath: manifestState.manifestPath,
          summary: summaryOf(),
          results: manifestState.pages.map((p) => ({ ...p })),
          reason: 'manifest-write-failed',
        };
      }
      return await finalize({});
    }

    /**
     * 清单单独重试：paused-manifest 时修复后若还有剩余页由 resume() 续跑；
     * 已收尾（最终清单失败）时重写成功即视为记录修复完成。
     * @returns {Promise<{ ok: boolean, reason?: string, finalized?: boolean, outcome?: CardExportOutcome }>}
     */
    async function retryManifest() {
      if (!manifestState) return { ok: false, reason: 'no-batch' };
      if (phase === 'running') return { ok: false, reason: 'export-in-progress' };
      // 用户显式动作（「重试结果记录」）：按用户意图真写一次，不受「干净批次不落盘」的策略约束
      const update = await updateManifest({ force: true });
      if (!update.ok) return { ok: false, reason: update.reason || 'manifest-write-failed' };
      if (phase === 'paused-manifest' && remaining.length === 0) {
        const outcome = await finalize({});
        return { ok: true, finalized: true, outcome };
      }
      // 已收尾但最终清单失败：重写成功即视为记录修复完成，重新收尾更新任务状态
      if (phase === 'done' && needsFinalSettle) {
        const outcome = await finalize({});
        return { ok: true, finalized: true, outcome };
      }
      return { ok: true };
    }

    /** 清单修复后继续剩余页（§6.1：清单修复成功后才允许继续，不重新捕获已保存图片）。 */
    async function resume() {
      if (phase !== 'paused-manifest') return { ok: false, reason: 'not-paused' };
      // 清单不健康时先尝试修复（修复成功才允许续跑；修复失败拒绝）
      if (!manifestHealthy) {
        const repair = await updateManifest();
        if (!repair.ok) return { ok: false, reason: 'manifest-unhealthy' };
      }
      phase = 'running';
      emitProgress('begin');
      const loopResult = await runPageLoop();
      if (loopResult.pausedManifest) {
        phase = 'paused-manifest';
        runActive = false;
        return {
          ok: true,
          outcome: /** @type {CardExportOutcome} */ ({
            status: 'paused-manifest',
            manifestPending: true,
            batchDir: manifestState ? manifestState.batchDir : '',
            manifestPath: manifestState ? manifestState.manifestPath : '',
            summary: summaryOf(),
            results: manifestState ? manifestState.pages.map((p) => ({ ...p })) : [],
            reason: 'manifest-write-failed',
          }),
        };
      }
      return { ok: true, outcome: await finalize({}) };
    }

    /**
     * 同批次失败页重试（§6.2：同一冻结快照内重试；成功页不重写）。
     * 新任务引用同一 snapshotId（缓存内仍持有）；清单核验批次归属后合并结果。
     * @returns {Promise<{ ok: boolean, reason?: string, outcome?: CardExportOutcome }>}
     */
    async function retryFailedPages() {
      if (phase !== 'done') return { ok: false, reason: 'export-not-finished' };
      if (!manifestState || !snapshotIdRef) return { ok: false, reason: 'no-batch' };
      const failedPages = manifestState.pages.filter((p) => p.status === 'failed');
      if (failedPages.length === 0) return { ok: false, reason: 'no-failed-pages' };
      // 清单归属核验：批次标识与快照必须匹配现批次，不允许覆盖其他批次的清单（§6.1）
      try {
        const raw = await fs.readText(manifestState.manifestPath);
        const parsedJson = /** @type {unknown} */ (JSON.parse(raw));
        const parsed = /** @type {{ batchId?: string, snapshotId?: string }} */ (parsedJson);
        if (parsed?.batchId !== manifestState.batchId || parsed?.snapshotId !== snapshotIdRef) {
          return { ok: false, reason: 'manifest-foreign' };
        }
      } catch {
        // 清单缺失/损坏：重建为本任务自己的清单（首次创建走排他语义）
      }
      const snapshot = session.getSnapshot(snapshotIdRef);
      if (!snapshot) return { ok: false, reason: 'snapshot-missing' };
      const pageIds = failedPages.map((p) => p.pageId);
      /** @type {ReturnType<typeof session.beginExportJob>} */
      let jobBegin;
      try {
        jobBegin = session.beginExportJob({ snapshotId: snapshotIdRef, pageIds, scale: manifestState.scale });
      } catch {
        runActive = false;
        return { ok: false, reason: 'snapshot-released' };
      }
      if (!jobBegin.ok || !jobBegin.job) {
        runActive = false;
        return { ok: false, reason: jobBegin.reason || 'job-begin-failed' };
      }
      jobId = jobBegin.job.jobId;
      for (const page of failedPages) {
        // 失败页复位为待处理；此前成功页保持不动（不重新捕获/不重写）
        patchPage(page.pageId, { status: 'pending', reason: undefined, detail: undefined });
      }
      remaining = failedPages.map((p) => {
        const isCover = p.pageId === 'cover' || p.ordinal === 0;
        const defaultFileName = isCover ? COVER_EXPORT_FILE_NAME : imageFileName(p.ordinal);
        return {
          pageId: p.pageId,
          ordinal: p.ordinal,
          fileName: (/** @type {{fileName?: string}} */ (p)).fileName || defaultFileName,
        };
      });
      phase = 'running';
      emitProgress('begin');
      const loopResult = await runPageLoop();
      if (loopResult.pausedManifest) {
        phase = 'paused-manifest';
        runActive = false;
        return {
          ok: true,
          outcome: /** @type {CardExportOutcome} */ ({
            status: 'paused-manifest',
            manifestPending: true,
            batchDir: manifestState.batchDir,
            manifestPath: manifestState.manifestPath,
            summary: summaryOf(),
            results: manifestState.pages.map((p) => ({ ...p })),
            reason: 'manifest-write-failed',
          }),
        };
      }
      return { ok: true, outcome: await finalize({}) };
    }

    /** 取消当前导出：处于 paused-manifest 时立即按取消收尾，释放会话锁与快照引用。 */
    async function cancel() {
      if (phase === 'paused-manifest') {
        return await finalize({ canceled: true });
      }
      if (jobId) {
        session.requestCancel(jobId);
      }
      return { ok: true };
    }

    /** @returns {{ batchDir: string, manifestPath: string, batchId: string } | null} */
    function getBatchInfo() {
      if (!manifestState) return null;
      return {
        batchDir: manifestState.batchDir,
        manifestPath: manifestState.manifestPath,
        batchId: manifestState.batchId,
      };
    }

    return {
      exportCards,
      retryManifest,
      resume,
      retryFailedPages,
      cancel,
      getBatchInfo,
      isPausedManifest: () => phase === 'paused-manifest',
    };
  }

  return createCardExporterForSession();
}
