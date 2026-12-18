/*
## 核心功能

验证微信贴图草稿服务会按账号评论设置调用 createImageDraft。

## 输入

使用显式定义的测试替身验证运行时接口。

接收 mock 微信 API、公众号账号、贴图标题文案与 media_id 列表。

## 输出

输出草稿结果映射与不支持 API 时的错误断言。

## 定位

位于 tests/，保护 services/wechat-sync.js 的贴图草稿契约。

## 依赖

关键依赖：Vitest 与 services/wechat-sync.js。

## 维护规则

- 贴图草稿 API 参数或错误语义变化时同步更新契约断言。
- 所有 API 行为必须使用 mock，测试不得访问真实公众号。
*/

import { describe, it, expect, vi } from 'vitest';
import { syncStickerDraft } from '../services/wechat-sync.js';
import { WechatAPI } from '../services/wechat-api.js';

describe('wechat-sync - syncStickerDraft', () => {
  it('should call api.createImageDraft with account comments options', async () => {
    const mockApi = {
      createImageDraft: vi.fn().mockResolvedValue({ media_id: 'sticker-123' })
    };

    const account = {
      appId: 'wx123',
      appSecret: 'secret123',
      openComment: true,
      onlyFansCanComment: false
    };

    const result = await syncStickerDraft({
      account,
      api: mockApi,
      title: '测试贴图',
      content: '纯文本内容',
      imageMediaIds: ['media-1', 'media-2']
    });

    expect(result).toEqual({ mediaId: 'sticker-123' });
    expect(mockApi.createImageDraft).toHaveBeenCalledWith({
      title: '测试贴图',
      content: '纯文本内容',
      imageMediaIds: ['media-1', 'media-2'],
      needOpenComment: 1,
      onlyFansCanComment: 0
    });
  });

  it('should throw error when api instance does not support createImageDraft', async () => {
    const invalidApi = {};
    const account = { appId: 'wx123', appSecret: 'secret123' };

    await expect(
      syncStickerDraft({
        account,
        api: invalidApi,
        title: '测试',
        imageMediaIds: ['m1']
      })
    ).rejects.toThrow('当前微信 API 实例未支持 createImageDraft 方法');
  });

  it('should reject titles longer than 32 characters before calling the api', async () => {
    const mockApi = {
      createImageDraft: vi.fn().mockResolvedValue({ media_id: 'sticker-123' })
    };

    await expect(
      syncStickerDraft({
        account: { appId: 'wx123', appSecret: 'secret123' },
        api: mockApi,
        title: '字'.repeat(33),
        imageMediaIds: ['m1']
      })
    ).rejects.toThrow('微信贴图标题不能超过 32 字');

    expect(mockApi.createImageDraft).not.toHaveBeenCalled();
  });

  it('should reject content longer than 1000 characters before calling the api', async () => {
    const mockApi = {
      createImageDraft: vi.fn().mockResolvedValue({ media_id: 'sticker-123' })
    };

    await expect(
      syncStickerDraft({
        account: { appId: 'wx123', appSecret: 'secret123' },
        api: mockApi,
        title: '测试贴图',
        content: '字'.repeat(1001),
        imageMediaIds: ['m1']
      })
    ).rejects.toThrow('微信贴图文案不能超过 1000 字');

    expect(mockApi.createImageDraft).not.toHaveBeenCalled();
  });

  it('should accept title and content exactly at their limits', async () => {
    const mockApi = {
      createImageDraft: vi.fn().mockResolvedValue({ media_id: 'sticker-123' })
    };

    await syncStickerDraft({
      account: { appId: 'wx123', appSecret: 'secret123' },
      api: mockApi,
      title: '字'.repeat(32),
      content: '文'.repeat(1000),
      imageMediaIds: ['m1']
    });

    expect(mockApi.createImageDraft).toHaveBeenCalledTimes(1);
  });

  it('should reject more than 20 images before calling the api', async () => {
    const mockApi = {
      createImageDraft: vi.fn().mockResolvedValue({ media_id: 'sticker-123' })
    };

    await expect(
      syncStickerDraft({
        account: { appId: 'wx123', appSecret: 'secret123' },
        api: mockApi,
        title: '测试贴图',
        imageMediaIds: Array.from({ length: 21 }, (_, index) => `m${index + 1}`)
      })
    ).rejects.toThrow('微信贴图最多支持 20 张图片');

    expect(mockApi.createImageDraft).not.toHaveBeenCalled();
  });

  it('should accept a 32-character card title and reject 33 characters', async () => {
    const mockApi = {
      createImageDraft: vi.fn().mockResolvedValue({ media_id: 'card-32' })
    };

    await syncStickerDraft({
      account: { appId: 'wx123', appSecret: 'secret123' },
      api: mockApi,
      title: '字'.repeat(32),
      content: '卡片配文',
      imageMediaIds: ['m1'],
      maxTitleLength: 32,
      titleLabel: '微信卡片标题',
      contentLabel: '微信卡片配文'
    });
    expect(mockApi.createImageDraft).toHaveBeenCalledTimes(1);

    await expect(syncStickerDraft({
      account: { appId: 'wx123', appSecret: 'secret123' },
      api: mockApi,
      title: '字'.repeat(33),
      content: '卡片配文',
      imageMediaIds: ['m1'],
      maxTitleLength: 32,
      titleLabel: '微信卡片标题',
      contentLabel: '微信卡片配文'
    })).rejects.toThrow('微信卡片标题不能超过 32 字');
    expect(mockApi.createImageDraft).toHaveBeenCalledTimes(1);
  });

  it('should create a newspic article without forbidden article fields', async () => {
    const api = new WechatAPI('wx123', 'secret123');
    api.createDraft = vi.fn().mockResolvedValue({ media_id: 'draft-card' });

    await api.createImageDraft({
      title: '卡片标题',
      content: '卡片配文',
      imageMediaIds: ['m1', 'm2'],
      needOpenComment: 1,
      onlyFansCanComment: 0
    });

    expect(api.createDraft).toHaveBeenCalledTimes(1);
    const article = vi.mocked(api.createDraft).mock.calls[0][0];
    expect(article).toEqual({
      article_type: 'newspic',
      title: '卡片标题',
      content: '卡片配文',
      need_open_comment: 1,
      only_fans_can_comment: 0,
      image_info: {
        image_list: [
          { image_media_id: 'm1' },
          { image_media_id: 'm2' }
        ]
      }
    });
    expect(article).not.toHaveProperty('thumb_media_id');
    expect(article).not.toHaveProperty('author');
    expect(article).not.toHaveProperty('digest');
    expect(article).not.toHaveProperty('content_source_url');
    expect(article).not.toHaveProperty('cover_info');
  });

  it('should pass cover_info through only when card publishing provides it', async () => {
    const mockApi = {
      createImageDraft: vi.fn().mockResolvedValue({ media_id: 'card-cover' })
    };
    const coverInfo = {
      crop_percent_list: [
        { ratio: '1_1', x1: '0', y1: '0.125', x2: '1', y2: '0.875' }
      ]
    };

    await syncStickerDraft({
      account: { appId: 'wx123', appSecret: 'secret123' },
      api: mockApi,
      title: '卡片标题',
      content: '卡片配文',
      imageMediaIds: ['m1'],
      coverInfo
    });

    expect(mockApi.createImageDraft).toHaveBeenCalledWith(expect.objectContaining({
      coverInfo
    }));

    mockApi.createImageDraft.mockClear();
    await syncStickerDraft({
      account: { appId: 'wx123', appSecret: 'secret123' },
      api: mockApi,
      title: '贴图标题',
      content: '贴图配文',
      imageMediaIds: ['m1']
    });
    expect(mockApi.createImageDraft.mock.calls[0][0]).not.toHaveProperty('coverInfo');
  });
});
