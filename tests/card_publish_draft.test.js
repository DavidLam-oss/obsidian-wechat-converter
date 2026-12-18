/*
## 核心功能

验证卡片发布草稿编排：逐页上传顺序、账号隔离缓存、10MB 预检、
部分失败复用、20 张边界，以及 draft/add 明确失败 / uncertain 分类。

## 输入

接收 mock 微信 API、公众号账号、分页图片项、共享上传缓存与取消信号。

## 输出

输出自动化断言结果，保护卡片发布的 API 配额、错误语义与草稿载荷。

## 定位

位于 tests/，是 services/card-publish-draft.js 的单元测试。

## 依赖

关键依赖：Vitest 与 services/card-publish-draft.js。

## 维护规则

- 10MB、20 张、uncertain 或缓存键规则变化时同步更新断言。
- 所有网络调用必须使用 mock，禁止访问真实公众号。
*/

import { describe, expect, it, vi } from 'vitest';
import {
  CARD_PUBLISH_MAX_IMAGE_BYTES,
  CardPublishError,
  createCardPublishDraftSession,
} from '../services/card-publish-draft.js';
import { CardPublishImageError } from '../services/card-publish-image.js';

/**
 * @param {number} index
 * @param {{ blob?: Blob }} [overrides]
 */
function makeItem(index, overrides = {}) {
  return {
    pageId: index === 1 ? 'cover' : `page-${index}`,
    ordinal: index,
    blob: new Blob([new Uint8Array(128)], { type: 'image/png' }),
    bytes: 128,
    width: 1125,
    height: 1500,
    fingerprint: `card::notes/a.md::c1k1t1r1::${index === 1 ? 'cover' : `page-${index}`}::hash-${index}`,
    isCover: index === 1,
    ...overrides,
  };
}

function makeApi() {
  let uploadCount = 0;
  return {
    uploadCover: vi.fn(async () => {
      uploadCount += 1;
      return { media_id: `media-${uploadCount}` };
    }),
    createImageDraft: vi.fn(async () => ({ media_id: 'draft-card' })),
  };
}

describe('card-publish-draft', () => {
  it('uploads pages in order and creates a newspic draft with comment settings', async () => {
    const api = makeApi();
    const session = createCardPublishDraftSession({
      account: { id: 'acc-1', appId: 'wx1', appSecret: 's1', openComment: true, onlyFansCanComment: false },
      api,
      title: '卡片标题',
      content: '卡片配文',
      expectedTotal: 3,
    });

    await session.addImage(makeItem(1));
    await session.addImage(makeItem(2));
    await session.addImage(makeItem(3));
    const result = await session.createDraft();

    expect(result).toEqual({ mediaId: 'draft-card' });
    expect(api.uploadCover).toHaveBeenCalledTimes(3);
    expect(api.createImageDraft).toHaveBeenCalledWith({
      title: '卡片标题',
      content: '卡片配文',
      imageMediaIds: ['media-1', 'media-2', 'media-3'],
      coverInfo: {
        crop_percent_list: [
          { ratio: '1_1', x1: '0', y1: '0.125', x2: '1', y2: '0.875' },
          { ratio: '16_9', x1: '0', y1: '0.289063', x2: '1', y2: '0.710938' },
          { ratio: '2.35_1', x1: '0', y1: '0.340426', x2: '1', y2: '0.659574' },
        ],
      },
      needOpenComment: 1,
      onlyFansCanComment: 0,
    });
    expect(session.getMediaIds()).toEqual(['media-1', 'media-2', 'media-3']);
    expect(session.getImageCount()).toBe(3);
  });

  it('keeps cache keys isolated by account and reuses successful uploads', async () => {
    const cache = new Map();
    const item = makeItem(1);
    const api = makeApi();

    const first = createCardPublishDraftSession({
      account: { id: 'acc-1' },
      api,
      title: '标题',
      content: '配文',
      cache,
    });
    await first.addImage(item);
    expect(api.uploadCover).toHaveBeenCalledTimes(1);

    const sameAccount = createCardPublishDraftSession({
      account: { id: 'acc-1' },
      api,
      title: '标题',
      content: '配文',
      cache,
    });
    await sameAccount.addImage(item);
    expect(api.uploadCover).toHaveBeenCalledTimes(1);

    const otherAccount = createCardPublishDraftSession({
      account: { id: 'acc-2' },
      api,
      title: '标题',
      content: '配文',
      cache,
    });
    await otherAccount.addImage(item);
    expect(api.uploadCover).toHaveBeenCalledTimes(2);
  });

  it('blocks a single image above 10MB with the real page label', async () => {
    const api = makeApi();
    const imageOptimizer = vi.fn(async () => {
      throw new CardPublishImageError('压缩到最低 JPEG 质量后仍超过单张 10MB 限制', {
        code: 'image-too-large-after-compression',
        originalBytes: CARD_PUBLISH_MAX_IMAGE_BYTES + 1,
        finalBytes: CARD_PUBLISH_MAX_IMAGE_BYTES + 1024,
      });
    });
    const session = createCardPublishDraftSession({
      account: { id: 'acc-1' },
      api,
      title: '标题',
      content: '配文',
      imageOptimizer,
    });

    await expect(session.addImage(makeItem(1, {
      blob: new Blob([new Uint8Array(CARD_PUBLISH_MAX_IMAGE_BYTES + 1)]),
    }))).rejects.toThrow('第 1 张（封面页）压缩到最低 JPEG 质量后仍超过微信单张 10MB 限制');
    expect(imageOptimizer).toHaveBeenCalledTimes(1);
    expect(api.uploadCover).not.toHaveBeenCalled();
    expect(api.createImageDraft).not.toHaveBeenCalled();
  });

  it('optimizes an oversized image to JPEG and includes the conversion tag in the cache key', async () => {
    const cache = new Map();
    const api = makeApi();
    const originalBlob = new Blob([new Uint8Array(CARD_PUBLISH_MAX_IMAGE_BYTES + 1)], { type: 'image/png' });
    const optimizedBlob = new Blob([new Uint8Array(2048)], { type: 'image/jpeg' });
    const imageOptimizer = vi.fn(async () => ({
      blob: optimizedBlob,
      originalBytes: originalBlob.size,
      finalBytes: optimizedBlob.size,
      width: 1125,
      height: 1500,
      quality: 0.84,
      mimeType: 'image/jpeg',
      optimized: true,
    }));
    const onProgress = vi.fn();
    const session = createCardPublishDraftSession({
      account: { id: 'acc-1' },
      api,
      title: '标题',
      content: '配文',
      cache,
      imageOptimizer,
      onProgress,
    });

    await session.addImage(makeItem(1, { blob: originalBlob }));

    expect(imageOptimizer).toHaveBeenCalledWith(originalBlob, expect.objectContaining({
      maxBytes: CARD_PUBLISH_MAX_IMAGE_BYTES,
    }));
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({
      stage: 'optimizing',
      ordinal: 1,
    }));
    expect(api.uploadCover).toHaveBeenCalledWith(optimizedBlob);
    expect([...cache.keys()]).toEqual([
      `acc-1::${makeItem(1).fingerprint}::jpeg-q0.84`,
    ]);
    expect(session.getImageOptimizations()).toEqual([
      expect.objectContaining({
        pageId: 'cover',
        originalBytes: originalBlob.size,
        finalBytes: optimizedBlob.size,
        quality: 0.84,
        mimeType: 'image/jpeg',
        optimized: true,
      }),
    ]);
  });

  it('uses the selected anchor for cover_info and exposes it for inspection', async () => {
    const api = makeApi();
    const session = createCardPublishDraftSession({
      account: { id: 'acc-1' },
      api,
      title: '标题',
      content: '配文',
      coverCropAnchor: 'top',
    });

    await session.addImage(makeItem(1));

    expect(session.getCoverInfo()).toEqual({
      crop_percent_list: [
        { ratio: '1_1', x1: '0', y1: '0', x2: '1', y2: '0.75' },
        { ratio: '16_9', x1: '0', y1: '0', x2: '1', y2: '0.421875' },
        { ratio: '2.35_1', x1: '0', y1: '0', x2: '1', y2: '0.319149' },
      ],
    });
  });

  it('keeps successful pages cached after a later upload failure', async () => {
    const cache = new Map();
    const firstItem = makeItem(1);
    const secondItem = makeItem(2);
    const failingApi = {
      uploadCover: vi.fn()
        .mockResolvedValueOnce({ media_id: 'media-1' })
        .mockRejectedValueOnce(new Error('配额暂不可用')),
      createImageDraft: vi.fn(),
    };
    const firstSession = createCardPublishDraftSession({
      account: { id: 'acc-1' },
      api: failingApi,
      title: '标题',
      content: '配文',
      cache,
    });

    await firstSession.addImage(firstItem);
    await expect(firstSession.addImage(secondItem)).rejects.toThrow('第 2 张图片上传失败');
    expect(failingApi.createImageDraft).not.toHaveBeenCalled();

    const retryApi = makeApi();
    const retrySession = createCardPublishDraftSession({
      account: { id: 'acc-1' },
      api: retryApi,
      title: '标题',
      content: '配文',
      cache,
    });
    await retrySession.addImage(firstItem);
    await retrySession.addImage(secondItem);
    expect(retryApi.uploadCover).toHaveBeenCalledTimes(1);
  });

  it('accepts exactly 20 images and blocks the 21st', async () => {
    const api = makeApi();
    const session = createCardPublishDraftSession({
      account: { id: 'acc-1' },
      api,
      title: '标题',
      content: '配文',
    });

    for (let index = 1; index <= 20; index += 1) {
      await session.addImage(makeItem(index));
    }
    expect(session.getImageCount()).toBe(20);

    await expect(session.addImage(makeItem(21))).rejects.toThrow('最多支持 20 张图片');
    expect(api.createImageDraft).not.toHaveBeenCalled();
  });

  it('classifies explicit WeChat errors as failed', async () => {
    const api = makeApi();
    api.createImageDraft.mockRejectedValueOnce(new Error('创建草稿失败: invalid title (40003)'));
    const session = createCardPublishDraftSession({
      account: { id: 'acc-1' },
      api,
      title: '标题',
      content: '配文',
    });
    await session.addImage(makeItem(1));

    await expect(session.createDraft()).rejects.toMatchObject({
      name: 'CardPublishError',
      state: 'failed',
    });
  });

  it('classifies timeout, 5xx, and N/A parse failures as uncertain', async () => {
    for (const message of [
      'socket hang up',
      'Request failed, status 502',
      '创建草稿失败: 系统繁忙 (N/A)',
    ]) {
      const api = makeApi();
      api.createImageDraft.mockRejectedValueOnce(new Error(message));
      const session = createCardPublishDraftSession({
        account: { id: 'acc-1' },
        api,
        title: '标题',
        content: '配文',
      });
      await session.addImage(makeItem(1));

      await expect(session.createDraft()).rejects.toMatchObject({
        name: 'CardPublishError',
        state: 'uncertain',
      });
      expect(api.createImageDraft).toHaveBeenCalledTimes(1);
    }
  });

  it('rejects draft creation without images and cancels before uploading', async () => {
    const api = makeApi();
    const emptySession = createCardPublishDraftSession({
      account: { id: 'acc-1' },
      api,
      title: '标题',
      content: '配文',
    });
    await expect(emptySession.createDraft()).rejects.toMatchObject({
      name: 'CardPublishError',
      state: 'failed',
    });

    const controller = new AbortController();
    controller.abort();
    const canceledSession = createCardPublishDraftSession({
      account: { id: 'acc-1' },
      api,
      title: '标题',
      content: '配文',
      signal: controller.signal,
    });
    await expect(canceledSession.addImage(makeItem(1))).rejects.toMatchObject({
      name: 'CardPublishError',
      state: 'canceled',
    });
    expect(api.uploadCover).not.toHaveBeenCalled();
  });

  it('exposes CardPublishError state for UI branching', () => {
    const error = new CardPublishError('结果不确定', { state: 'uncertain', pageId: 'page-2' });
    expect(error.name).toBe('CardPublishError');
    expect(error.state).toBe('uncertain');
    expect(error.pageId).toBe('page-2');
  });
});
