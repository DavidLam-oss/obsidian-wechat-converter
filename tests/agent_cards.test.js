/*
## 核心功能
验证 Agent 图片预检与一次性提交。
## 输入
离屏视图替身、固定图片和模拟平台回执。
## 输出
校验图片顺序、写入门禁和不确定结果。
## 定位
仅用于单元测试，不上传或创建真实草稿。
## 依赖
Vitest、Agent 图片发布服务。
## 维护规则
测试不得使用真实微信或浏览器账号。
*/
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Blob as NodeBlob } from 'node:buffer';
import { prepareAgentImages } from '../services/agent-cards.js';
import { createCardSessionRegistry } from '../services/card-session.js';

const red = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const blue = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC';
const png = (base64 = red) => new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], { type: 'image/png' });
const asJpeg = async blob => {
  const source = new Uint8Array(await blob.arrayBuffer());
  const bytes = new Uint8Array(source.length + 3);
  bytes.set([0xff, 0xd8, 0xff]);
  bytes.set(source, 3);
  return new Blob([bytes], { type: 'image/jpeg' });
};
const jpegBase64 = base64 => {
  const source = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  return btoa(String.fromCharCode(0xff, 0xd8, 0xff, ...source));
};
const account = { name: 'test', id: 'id', appId: 'app', appSecret: 'fixture' };
const options = { title: '测试', desc: '配文\n#话题 <文本>' };
const markdown = '![[a.png]]\n![[b.png]]';
const sourcePath = 'notes/target.md';

const setup = () => {
  const release = vi.fn();
  const beforeWrite = vi.fn(async () => {});
  const bridge = { enqueueSyncArticle: vi.fn(async () => ({ accepted: true, syncId: 'task_1' })) };
  const api = {
    uploadCover: vi.fn(async () => ({ media_id: 'image' })),
    createImageDraft: vi.fn(async () => ({ media_id: 'draft' })),
  };
  const context = { markdown, sourcePath, sourcePathKey: sourcePath, allPageIds: ['cover', '1', '2'], layoutKey: 'v1', pageCount: 2, hasCover: true };
  /** @type {AppleStyleViewContract['runCardPublishBridge']} */
  const capture = async (_, { pageIds, onPage }) => {
    for (const [index, pageId] of pageIds.entries()) {
      const blob = png(pageId === '1' ? blue : red);
      const item = { pageId, ordinal: index + 1, blob, bytes: blob.size, width: 1, height: 1, fingerprint: 'identical', isCover: !index };
      await onPage(item);
      item.blob = null;
    }
    return { ok: true, count: pageIds.length };
  };
  const view = {
    app: { vault: { read: vi.fn(async () => markdown) } },
    containerEl: { ownerDocument: document }, plugin: { settings: {} },
    getPublishContextFile: () => ({ path: sourcePath }),
    getCardSessions: () => createCardSessionRegistry(),
    cardPreviewOutcome: { sourcePath: 'active.md' },
    runCardLayoutPipeline: vi.fn(async () => ({ resources: { release } })),
    createCardPublishContext: () => ({ ok: /** @type {const} */ (true), context }),
    runCardPublishBridge: vi.fn(capture), assertCardPublishLayoutCurrent: vi.fn(),
    encodeCardImageNotePage: vi.fn(async blob => {
      const encoded = await asJpeg(blob);
      return {
        blob: encoded,
        originalBytes: blob.size,
        finalBytes: encoded.size,
        width: 1,
        height: 1,
        quality: 0.92,
        mimeType: 'image/jpeg',
        optimized: true,
        pageBudget: 10 * 1024 * 1024,
      };
    }),
    srcToBlob: vi.fn(async (src) => png(src === 'a.png' ? red : blue)),
    createCardPublishApi: vi.fn(() => api),
  };
  return { view, api, beforeWrite, bridge, release };
};

describe('Agent 图片草稿', () => {
  beforeEach(() => {
    vi.stubGlobal('Blob', NodeBlob);
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close: vi.fn() }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('离屏准备小红书卡片，保留选页顺序、相同图片位置和纯文本', async () => {
    const { view, beforeWrite, bridge, release } = setup();
    const prepared = await prepareAgentImages(view, 'xiaohongshu', { ...options, pages: [2, 3, 1] });
    expect(prepared.count).toBe(3);
    expect(view.cardPreviewOutcome).toEqual({ sourcePath: 'active.md' });
    expect(view.encodeCardImageNotePage).toHaveBeenCalledTimes(3);
    expect(view.encodeCardImageNotePage).toHaveBeenNthCalledWith(
      1,
      expect.any(Blob),
      expect.objectContaining({
        imageCount: 3,
        ordinal: 1,
        themeId: '',
      }),
    );
    expect(release).toHaveBeenCalledOnce();
    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
    await expect(prepared.submit({ bridge, beforeWrite })).resolves.toEqual({ status: 'accepted', syncId: 'task_1' });
    expect(bridge.enqueueSyncArticle).toHaveBeenCalledWith({
      ...options, platforms: ['xiaohongshu'], publishFormat: 'image_note', source: 'obsidian', quotaPolicy: 'block', timeoutMs: 120000,
      cover: 'asset://card-01', assets: [blue, red, red].map(jpegBase64).map((base64, index) => expect.objectContaining({
        id: `card-0${index + 1}`,
        filename: `0${index + 1}.jpg`,
        mimeType: 'image/jpeg',
        base64,
      })),
    });
    await expect(prepared.submit({ bridge, beforeWrite })).rejects.toThrow('ALREADY_SUBMITTED');
    expect(beforeWrite).toHaveBeenCalledOnce();
  });

  it('小红书明确拒绝不冒充接单，提交只绑定到预检连接', async () => {
    const { view, beforeWrite, bridge } = setup();
    bridge.enqueueSyncArticle.mockResolvedValueOnce({ accepted: false, syncId: 'blocked' });
    const prepared = await prepareAgentImages(view, 'xiaohongshu', options);
    await expect(prepared.submit({ beforeWrite, bridge, connectionId: 'client-1' })).resolves.toEqual({ status: 'rejected' });
    expect(bridge.enqueueSyncArticle).toHaveBeenCalledWith(expect.objectContaining({ expectedConnectionId: 'client-1' }));
    await expect(prepared.submit({ beforeWrite, bridge })).rejects.toThrow('ALREADY_SUBMITTED');
  });

  it('微信卡片使用首图裁剪并保留所有选中位置', async () => {
    const { view, api, beforeWrite } = setup();
    const prepared = await prepareAgentImages(view, 'wechat-cards', { ...options, pages: [3, 1] });
    expect(api.uploadCover).not.toHaveBeenCalled();
    await expect(prepared.submit({ account, beforeWrite })).resolves.toEqual({ status: 'draft_saved' });
    expect(api.uploadCover).toHaveBeenCalledTimes(2);
    expect(api.createImageDraft).toHaveBeenCalledWith(expect.objectContaining({ coverInfo: expect.any(Object), imageMediaIds: ['image', 'image'] }));
  });

  it('微信贴图只读取选择的附件，不渲染卡片', async () => {
    const { view, api, beforeWrite } = setup();
    const prepared = await prepareAgentImages(view, 'wechat-sticker', { ...options, pages: [2] });
    expect(view.srcToBlob).toHaveBeenCalledExactlyOnceWith('b.png');
    expect(view.runCardLayoutPipeline).not.toHaveBeenCalled();
    await expect(prepared.submit({ account, beforeWrite })).resolves.toEqual({ status: 'draft_saved' });
    expect(api.createImageDraft).toHaveBeenCalledWith(expect.objectContaining({ content: options.desc, imageMediaIds: ['image'] }));
  });

  it.each(/** @type {const} */ (['wechat-cards', 'wechat-sticker', 'xiaohongshu']))('%s 必须等待写入门禁成功', async kind => {
    const { view, bridge, api, beforeWrite } = setup();
    beforeWrite.mockRejectedValueOnce(new Error('blocked'));
    const prepared = await prepareAgentImages(view, kind, options);
    await expect(prepared.submit({ account, bridge, beforeWrite })).rejects.toThrow('blocked');
    expect(bridge.enqueueSyncArticle).not.toHaveBeenCalled();
    expect(api.uploadCover).not.toHaveBeenCalled();
    expect(api.createImageDraft).not.toHaveBeenCalled();
  });

  it('拒绝越界、空选、重复及非整数页码', async () => {
    const { view } = setup();
    for (const pages of [[], [0], [4], [2, 2], [1.5]]) {
      await expect(prepareAgentImages(view, 'xiaohongshu', { ...options, pages })).rejects.toThrow('INVALID_PAGES');
    }
    expect(view.runCardPublishBridge).not.toHaveBeenCalled();
  });

  it('拒绝损坏的附件和不完整的捕获，且释放预览资源', async () => {
    const { view, api, release } = setup();
    view.srcToBlob.mockResolvedValueOnce(png()).mockResolvedValueOnce(new Blob(['bad'], { type: 'image/png' }));
    await expect(prepareAgentImages(view, 'wechat-sticker', options)).rejects.toThrow('INVALID_IMAGE_FORMAT');
    view.runCardPublishBridge.mockResolvedValueOnce({ ok: true, count: 0 });
    await expect(prepareAgentImages(view, 'wechat-cards', options)).rejects.toThrow('INCOMPLETE_CAPTURE');
    expect(release).toHaveBeenCalledOnce();
    expect(api.uploadCover).not.toHaveBeenCalled();
  });

  it('卡片使用已绑定的笔记快照，拒绝乱序捕获与尺寸不符的图片', async () => {
    const { view, release } = setup();
    view.runCardPublishBridge.mockImplementationOnce(async (_, { onPage }) => {
      const blob = png();
      await onPage({ pageId: '1', ordinal: 1, blob, bytes: blob.size, width: 1, height: 1, fingerprint: '1', isCover: true });
      return { ok: true, count: 1 };
    });
    await expect(prepareAgentImages(view, 'xiaohongshu', { ...options, markdown })).rejects.toThrow('INVALID_CAPTURE');
    vi.stubGlobal('createImageBitmap', async () => ({ width: 2, height: 1, close: vi.fn() }));
    await expect(prepareAgentImages(view, 'wechat-cards', { ...options, markdown })).rejects.toThrow('INVALID_IMAGE_DIMENSIONS');
    expect(view.app.vault.read).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('不将空回执视为成功，不重试结果不明的请求', async () => {
    const { view, bridge, beforeWrite, api } = setup();
    bridge.enqueueSyncArticle.mockResolvedValueOnce({ accepted: true, syncId: '' });
    api.createImageDraft.mockResolvedValueOnce({ media_id: ' ' });
    for (const kind of /** @type {const} */ (['xiaohongshu', 'wechat-sticker'])) {
      const prepared = await prepareAgentImages(view, kind, options);
      await expect(prepared.submit({ account, bridge, beforeWrite })).rejects.toThrow('NEEDS_VERIFICATION');
      await expect(prepared.submit({ account, bridge, beforeWrite })).rejects.toThrow('ALREADY_SUBMITTED');
    }
    expect(bridge.enqueueSyncArticle).toHaveBeenCalledOnce();
    expect(api.createImageDraft).toHaveBeenCalledOnce();
  });

  it('将小红书标题或配文校验失败归一化为公开错误码 INVALID_CARD_INPUT', async () => {
    const { view } = setup();
    await expect(prepareAgentImages(view, 'xiaohongshu', { title: '字'.repeat(21), desc: '配文' }))
      .rejects.toThrow('INVALID_CARD_INPUT');
  });

  it('微信贴图提交前统一裁剪标题和配文首尾空白', async () => {
    const { view, api, beforeWrite } = setup();
    const prepared = await prepareAgentImages(view, 'wechat-sticker', { title: '  贴图标题  ', desc: '  配文内容  ', pages: [1] });
    await expect(prepared.submit({ account, beforeWrite })).resolves.toEqual({ status: 'draft_saved' });
    expect(api.createImageDraft).toHaveBeenCalledWith(expect.objectContaining({
      title: '贴图标题',
      content: '配文内容',
    }));
  });
});
