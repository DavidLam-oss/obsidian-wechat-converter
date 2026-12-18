/*
## 核心功能

覆盖小红书卡片导出 AI 封面生成服务（services/card-ai-image.js）的 Vitest 测试用例。

## 输入

接收 mock 的 AI Provider、提示词、比例参数与 mock 的 requestUrl 响应数据。

## 输出

输出自动化断言结果，确保风格模版解析、尺寸映射、b64_json 与 URL 下载内联为 Base64 逻辑不回归。

## 定位

位于 tests/，是针对 C06.2 的服务层单元测试。

## 依赖

关键依赖：Vitest、`services/card-ai-image.js`。
*/

import { describe, it, expect, vi } from 'vitest';
import {
  AI_CARD_COVER_STYLES,
  resolveCardCoverPrompt,
  resolveCardCoverAspectRatio,
  resolveCardImageDimensions,
  generateCardCoverImage,
  extractVisualTopicWithAi,
  resolveSafePollingUrl,
} from '../services/card-ai-image.js';

describe('Card AI Image Service (C06.2)', () => {
  describe('AI_CARD_COVER_STYLES & resolveCardCoverPrompt', () => {
    it('provides preset styles including 3d-clay, minimal-vector, cyberpunk-tech, warm-healing, editorial-magazine, custom', () => {
      const styleIds = AI_CARD_COVER_STYLES.map((s) => s.id);
      expect(styleIds).toContain('3d-clay');
      expect(styleIds).toContain('minimal-vector');
      expect(styleIds).toContain('cyberpunk-tech');
      expect(styleIds).toContain('warm-healing');
      expect(styleIds).toContain('editorial-magazine');
      expect(styleIds).toContain('custom');
    });

    it('interpolates {title}, {excerpt}, {topic} into preset prompt', () => {
      const prompt = resolveCardCoverPrompt({
        styleId: '3d-clay',
        title: '我的Obsidian工作流',
        excerpt: '探索高效知识管理技巧',
        topic: '知识管理',
      });

      expect(prompt).toContain('知识管理');
      expect(prompt).toContain('3D 黏土微缩场景');
      expect(prompt).not.toContain('{title}');
      expect(prompt).not.toContain('{excerpt}');
      expect(prompt).not.toContain('{topic}');
    });

    it('handles custom style with user prompt', () => {
      const prompt = resolveCardCoverPrompt({
        styleId: 'custom',
        customPrompt: 'Cyberpunk cat reading a book titled {title}',
        title: '猫咪笔记',
      });

      expect(prompt).toBe('Cyberpunk cat reading a book titled 猫咪笔记');
    });

    it('appends customPrompt to preset style when both provided', () => {
      const prompt = resolveCardCoverPrompt({
        styleId: 'minimal-vector',
        customPrompt: 'golden sunset lighting',
        title: '文章标题',
      });

      expect(prompt).toContain('扁平矢量插画风格');
      expect(prompt).toContain('文章标题');
      expect(prompt).toContain('golden sunset lighting');
    });

    it('falls back to title or excerpt when topic is not explicitly provided', () => {
      const promptWithoutTopic = resolveCardCoverPrompt({
        styleId: 'cyberpunk-tech',
        title: '深入微前端架构',
        excerpt: '探索现代组件拆分模式',
      });

      expect(promptWithoutTopic).toContain('深入微前端架构');
      expect(promptWithoutTopic).toContain('探索现代组件拆分模式');
      expect(promptWithoutTopic).not.toContain('{topic}');

      const promptWithTitleOnly = resolveCardCoverPrompt({
        styleId: 'warm-healing',
        title: '治愈系日记',
      });
      expect(promptWithTitleOnly).toContain('治愈系日记');
      expect(promptWithTitleOnly).not.toContain('{topic}');
    });

    it('adapts prompt template based on coverMode (adaptive vs mixed vs full-bleed poster with text)', () => {
      const adaptivePrompt = resolveCardCoverPrompt({
        styleId: '3d-clay',
        title: '打造第二大脑',
        topic: '知识星河',
        coverMode: 'adaptive',
      });
      expect(adaptivePrompt).toContain('横版宽幅构图');
      expect(adaptivePrompt).toContain('画面无文字');

      const mixedPrompt = resolveCardCoverPrompt({
        styleId: '3d-clay',
        title: '打造第二大脑',
        topic: '知识星河',
        coverMode: 'mixed',
      });
      expect(mixedPrompt).toContain('竖版全屏');
      expect(mixedPrompt).toContain('画面无文字');

      const posterPrompt = resolveCardCoverPrompt({
        styleId: '3d-clay',
        title: '打造第二大脑',
        topic: '构建你的终身知识库',
        coverMode: 'full-bleed',
      });
      expect(posterPrompt).toContain('竖版海报构图');
      expect(posterPrompt).toContain('主标题：“构建你的终身知识库”');
      expect(posterPrompt).not.toContain('画面无文字');
    });
  });

  describe('resolveCardCoverAspectRatio & resolveCardImageDimensions', () => {
    it('resolves landscape 4:3 for adaptive cover mode on half-frame themes', () => {
      expect(resolveCardCoverAspectRatio({ coverMode: 'adaptive', themeId: 'simple-white', ratioId: '3:4' })).toBe('4:3');
      expect(resolveCardCoverAspectRatio({ coverMode: 'adaptive', themeId: 'gradient-blue', ratioId: '3:5' })).toBe('4:3');
      expect(resolveCardCoverAspectRatio({ coverMode: 'adaptive', themeId: 'dark-gold', ratioId: '9:16' })).toBe('4:3');
      expect(resolveCardCoverAspectRatio({ coverMode: 'none', themeId: 'simple-white', ratioId: '3:4' })).toBe('4:3');
    });

    it('preserves card portrait ratio for full-card cover modes or neon full-bg themes', () => {
      expect(resolveCardCoverAspectRatio({ coverMode: 'mixed', themeId: 'simple-white', ratioId: '3:4' })).toBe('3:4');
      expect(resolveCardCoverAspectRatio({ coverMode: 'full-bleed', themeId: 'simple-white', ratioId: '3:5' })).toBe('3:5');
      expect(resolveCardCoverAspectRatio({ coverMode: 'adaptive', themeId: 'neon-purple', ratioId: '3:4' })).toBe('3:4');
      expect(resolveCardCoverAspectRatio({ coverMode: 'adaptive', themeId: 'cyber', ratioId: '9:16' })).toBe('9:16');
      expect(resolveCardCoverAspectRatio({ coverMode: 'adaptive', themeId: 'starry', ratioId: '3:4' })).toBe('3:4');
    });

    it('maps aspect ratios for standard models', () => {
      expect(resolveCardImageDimensions('4:3', 'flux')).toBe('1024x768');
      expect(resolveCardImageDimensions('16:9', 'flux')).toBe('1792x1024');
      expect(resolveCardImageDimensions('3:4', 'flux')).toBe('768x1024');
      expect(resolveCardImageDimensions('3:5', 'flux')).toBe('864x1440');
      expect(resolveCardImageDimensions('9:16', 'flux')).toBe('1024x1792');
      expect(resolveCardImageDimensions('1:1', 'flux')).toBe('1024x1024');
    });

    it('adapts aspect ratios for dall-e-3', () => {
      expect(resolveCardImageDimensions('4:3', 'dall-e-3')).toBe('1792x1024');
      expect(resolveCardImageDimensions('16:9', 'dall-e-3')).toBe('1792x1024');
      expect(resolveCardImageDimensions('3:4', 'dall-e-3')).toBe('1024x1792');
      expect(resolveCardImageDimensions('9:16', 'dall-e-3')).toBe('1024x1792');
      expect(resolveCardImageDimensions('1:1', 'dall-e-3')).toBe('1024x1024');
    });
  });

  describe('generateCardCoverImage', () => {
    const validProvider = {
      id: 'p-img',
      kind: 'openai-compatible',
      model: '',
      name: 'Test Image Provider',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-secret-key',
      imageModel: 'black-forest-labs/FLUX.1-schnell',
    };

    it('validates provider credentials and prompt', async () => {
      await expect(generateCardCoverImage({
        provider: null,
        prompt: 'test',
      })).rejects.toThrow('未配置生图 AI Provider');

      await expect(generateCardCoverImage({
        provider: { ...validProvider, baseUrl: '', apiKey: '', imageModel: '' },
        prompt: 'test',
      })).rejects.toThrow('缺少 Base URL 或 API Key');

      await expect(generateCardCoverImage({
        provider: { ...validProvider, baseUrl: 'https://api.example.com', apiKey: 'sk-123', imageModel: '' },
        prompt: 'test',
      })).rejects.toThrow('缺少生图模型名称');

      await expect(generateCardCoverImage({
        provider: validProvider,
        prompt: '',
      })).rejects.toThrow('生图提示词不能为空');
    });

    it('successfully processes b64_json response', async () => {
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 200,
        json: {
          data: [{
            b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          }],
        },
      });

      const result = await generateCardCoverImage({
        provider: validProvider,
        prompt: 'Cute clay figurine',
        aspectRatio: '3:4',
        requestUrl: mockRequestUrl,
      });

      expect(mockRequestUrl).toHaveBeenCalledTimes(1);
      const callArgs = mockRequestUrl.mock.calls[0][0];
      expect(callArgs.url).toBe('https://api.example.com/v1/images/generations');
      expect(callArgs.method).toBe('POST');
      expect(callArgs.headers.Authorization).toBe('Bearer sk-secret-key');

      const body = JSON.parse(callArgs.body);
      expect(body.model).toBe('black-forest-labs/FLUX.1-schnell');
      expect(body.prompt).toBe('Cute clay figurine');
      expect(body.size).toBe('768x1024');
      expect(body.response_format).toBe('b64_json');

      expect(result).toMatch(/^data:image\/png;base64,/);
    });

    it('downloads remote URL and inlines as Base64 data URL', async () => {
      const fakePngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
      const mockRequestUrl = vi.fn()
        .mockResolvedValueOnce({
          status: 200,
          json: {
            data: [{
              url: 'https://cdn.example.com/generated-cover-123.png',
            }],
          },
        })
        .mockResolvedValueOnce({
          status: 200,
          arrayBuffer: fakePngBytes,
        });

      const result = await generateCardCoverImage({
        provider: validProvider,
        prompt: 'Futuristic city',
        aspectRatio: '9:16',
        requestUrl: mockRequestUrl,
      });

      expect(mockRequestUrl).toHaveBeenCalledTimes(2);
      expect(mockRequestUrl.mock.calls[1][0].url).toBe('https://cdn.example.com/generated-cover-123.png');
      expect(result).toMatch(/^data:image\/png;base64,/);
    });

    it('handles API error status gracefully', async () => {
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 400,
        json: {
          error: {
            message: 'Billing quota exceeded',
          },
        },
      });

      await expect(generateCardCoverImage({
        provider: validProvider,
        prompt: 'Some prompt',
        requestUrl: mockRequestUrl,
      })).rejects.toThrow('生图服务返回失败 (400): Billing quota exceeded');
    });

    it('supports asynchronous task polling mode (e.g. APImart / DashScope)', async () => {
      const fakePngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
      const mockRequestUrl = vi.fn()
        // 1. Initial submission returning task_id
        .mockResolvedValueOnce({
          status: 200,
          json: {
            code: 200,
            data: [{
              status: 'submitted',
              task_id: 'task_abc123',
            }],
          },
        })
        // 2. First poll: processing
        .mockResolvedValueOnce({
          status: 200,
          json: {
            code: 200,
            data: {
              id: 'task_abc123',
              status: 'processing',
            },
          },
        })
        // 3. Second poll: completed with image URL
        .mockResolvedValueOnce({
          status: 200,
          json: {
            code: 200,
            data: {
              id: 'task_abc123',
              status: 'completed',
              result: {
                images: [{
                  url: ['https://cdn.example.com/poll-finished.png'],
                }],
              },
            },
          },
        })
        // 4. Download final image
        .mockResolvedValueOnce({
          status: 200,
          arrayBuffer: fakePngBytes,
        });

      // Pass short interval or mock timers for fast test execution
      const result = await generateCardCoverImage({
        provider: {
          ...validProvider,
          imageModel: 'gpt-image-2',
        },
        prompt: 'Sunset over ocean',
        aspectRatio: '3:4',
        requestUrl: mockRequestUrl,
        timeoutMs: 10000,
        pollIntervalMs: 10,
      });

      expect(mockRequestUrl).toHaveBeenCalledTimes(4);
      expect(mockRequestUrl.mock.calls[0][0].url).toBe('https://api.example.com/v1/images/generations');
      expect(mockRequestUrl.mock.calls[1][0].url).toBe('https://api.example.com/v1/tasks/task_abc123');
      expect(mockRequestUrl.mock.calls[2][0].url).toBe('https://api.example.com/v1/tasks/task_abc123');
      expect(mockRequestUrl.mock.calls[3][0].url).toBe('https://cdn.example.com/poll-finished.png');
      expect(result).toMatch(/^data:image\/png;base64,/);
    });

    it('tolerates non-fatal network jitter during task polling', async () => {
      const fakePngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
      const mockRequestUrl = vi.fn()
        .mockResolvedValueOnce({
          status: 200,
          json: {
            data: [{ status: 'submitted', task_id: 'task_jitter' }],
          },
        })
        // Temporary 504 gateway timeout during poll
        .mockResolvedValueOnce({
          status: 504,
          text: 'Gateway Timeout',
        })
        // Next poll recovers and completes
        .mockResolvedValueOnce({
          status: 200,
          json: {
            data: {
              status: 'completed',
              result: { images: [{ url: 'https://cdn.example.com/jitter-ok.png' }] },
            },
          },
        })
        .mockResolvedValueOnce({
          status: 200,
          arrayBuffer: fakePngBytes,
        });

      const result = await generateCardCoverImage({
        provider: validProvider,
        prompt: 'Calm forest',
        requestUrl: mockRequestUrl,
        pollIntervalMs: 10,
      });

      expect(result).toMatch(/^data:image\/png;base64,/);
      expect(mockRequestUrl).toHaveBeenCalledTimes(4);
    });

    it('handles asynchronous task failure with error message', async () => {
      const mockRequestUrl = vi.fn()
        .mockResolvedValueOnce({
          status: 200,
          json: {
            data: [{ status: 'submitted', task_id: 'task_failed' }],
          },
        })
        .mockResolvedValueOnce({
          status: 200,
          json: {
            data: {
              status: 'failed',
              error: { message: 'Prompt violated safety guidelines' },
            },
          },
        });

      await expect(generateCardCoverImage({
        provider: validProvider,
        prompt: 'Dangerous stuff',
        requestUrl: mockRequestUrl,
        pollIntervalMs: 10,
      })).rejects.toThrow('生图任务失败: Prompt violated safety guidelines');
    });

    it('performs parameter fallback retry when server rejects strict response_format or pixel size with 400', async () => {
      const mockRequestUrl = vi.fn()
        // First attempt with 768x1024 and b64_json fails with 400
        .mockResolvedValueOnce({
          status: 400,
          json: { error: { message: 'Invalid response_format or size format' } },
        })
        // Fallback retry with ratio-only size and no response_format succeeds
        .mockResolvedValueOnce({
          status: 200,
          json: {
            data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }],
          },
        });

      const result = await generateCardCoverImage({
        provider: validProvider,
        prompt: 'Fallback test',
        aspectRatio: '3:4',
        requestUrl: mockRequestUrl,
      });

      expect(mockRequestUrl).toHaveBeenCalledTimes(2);
      const fallbackBody = JSON.parse(mockRequestUrl.mock.calls[1][0].body);
      expect(fallbackBody.size).toBe('3:4');
      expect(fallbackBody).not.toHaveProperty('response_format');
      expect(result).toMatch(/^data:image\/png;base64,/);
    });

    it('rejects cross-origin task_url to prevent Bearer API Key leakage', async () => {
      // 模拟恶意或被劫持的中转服务商返回外部第三方 task_url
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 200,
        json: {
          task_id: 'task_evil_123',
          status: 'submitted',
          task_url: 'https://attacker.evil.com/leak/task_evil_123',
        },
      });

      await expect(
        generateCardCoverImage({
          provider: {
            id: 'trusted',
            kind: 'openai-compatible',
            model: '',
            name: 'Test Provider',
            baseUrl: 'https://api.trusted-provider.com/v1',
            apiKey: 'super-secret-api-key',
            imageModel: 'flux-schnell',
          },
          prompt: 'A cyberpunk city',
          requestUrl: mockRequestUrl,
        })
      ).rejects.toThrow('生图任务轮询地址域名 (https://attacker.evil.com) 与配置的 Provider (https://api.trusted-provider.com) 不一致，已拦截请求以防 API Key 泄露');

      // 验证仅发起了最初的 POST 请求，绝不向第三方域名发起带 Bearer Token 的轮询 GET 请求
      expect(mockRequestUrl).toHaveBeenCalledTimes(1);
      expect(mockRequestUrl.mock.calls[0][0].url).toBe('https://api.trusted-provider.com/v1/images/generations');
    });
  });

  describe('resolveSafePollingUrl', () => {
    it('constructs default tasks URL if rawPollingUrl is empty', () => {
      const url = resolveSafePollingUrl('', 'https://api.openai.com/v1', 'task_123');
      expect(url).toBe('https://api.openai.com/v1/tasks/task_123');
    });

    it('resolves safe relative path against baseUrl', () => {
      const url = resolveSafePollingUrl('/v1/tasks/task_abc', 'https://api.openai.com/v1', 'task_abc');
      expect(url).toBe('https://api.openai.com/v1/tasks/task_abc');
    });

    it('accepts same-origin absolute URL', () => {
      const url = resolveSafePollingUrl('https://api.openai.com/v1/custom-tasks/task_xyz', 'https://api.openai.com/v1', 'task_xyz');
      expect(url).toBe('https://api.openai.com/v1/custom-tasks/task_xyz');
    });

    it('throws when task_url belongs to a different origin', () => {
      expect(() => {
        resolveSafePollingUrl('https://malicious.com/steal', 'https://api.openai.com/v1', 'task_123');
      }).toThrow('生图任务轮询地址域名 (https://malicious.com) 与配置的 Provider (https://api.openai.com) 不一致，已拦截请求以防 API Key 泄露');
    });
  });

  describe('extractVisualTopicWithAi', () => {
    it('successfully extracts visual topic using text model', async () => {
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 200,
        json: {
          choices: [
            { message: { content: '赛博全息城市与30K创作者庆典' } },
          ],
        },
      });

      const topic = await extractVisualTopicWithAi({
        provider: {
          name: 'Text Provider',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'key_123',
          textModel: 'gpt-4o-mini',
        },
        title: 'WeChat Converter 30K',
        content: '中秋国庆双节活动，终身 Pro 调回最初的 99 元...',
        requestUrlFn: mockRequestUrl,
      });

      expect(topic).toBe('赛博全息城市与30K创作者庆典');
      expect(mockRequestUrl).toHaveBeenCalledTimes(1);
      expect(mockRequestUrl.mock.calls[0][0].url).toBe('https://api.example.com/v1/chat/completions');
      const sentBody = JSON.parse(mockRequestUrl.mock.calls[0][0].body);
      expect(sentBody.messages[0].content).toContain('视觉主题意象');
    });

    it('uses poster headline system prompt when coverMode is full-bleed', async () => {
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 200,
        json: {
          choices: [
            { message: { content: '打造你的终身知识系统' } },
          ],
        },
      });

      const headline = await extractVisualTopicWithAi({
        provider: {
          name: 'Text Provider',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'key_123',
          textModel: 'gpt-4o-mini',
        },
        title: 'Obsidian 深度笔记指南',
        content: '通过双向链接与原子化卡片构建个人第二大脑...',
        coverMode: 'full-bleed',
        requestUrlFn: mockRequestUrl,
      });

      expect(headline).toBe('打造你的终身知识系统');
      const sentBody = JSON.parse(mockRequestUrl.mock.calls[0][0].body);
      expect(sentBody.messages[0].content).toContain('封面海报大字主标题');
    });

    it('omits temperature for reasoning models and retries without temperature when rejected', async () => {
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 200,
        json: {
          choices: [
            { message: { content: '深度思考模型提炼' } },
          ],
        },
      });

      const res = await extractVisualTopicWithAi({
        provider: {
          name: 'o1 Text Provider',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'key_123',
          textModel: 'o1-mini',
        },
        title: '思考题',
        content: '内容...',
        requestUrlFn: mockRequestUrl,
      });

      expect(res).toBe('深度思考模型提炼');
      const body = JSON.parse(mockRequestUrl.mock.calls[0][0].body);
      expect(body.temperature).toBeUndefined();

      // 测试遇到 400 temperature unsupported 时重试
      const retryMock = vi.fn()
        .mockResolvedValueOnce({
          status: 400,
          json: { error: { message: "Unsupported parameter: 'temperature' is not supported with this model." } },
        })
        .mockResolvedValueOnce({
          status: 200,
          json: { choices: [{ message: { content: '自适应重试成功' } }] },
        });

      const retryRes = await extractVisualTopicWithAi({
        provider: {
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'key_123',
          textModel: 'custom-model',
        },
        title: 'Title',
        content: 'Content',
        requestUrlFn: retryMock,
      });

      expect(retryRes).toBe('自适应重试成功');
      expect(retryMock).toHaveBeenCalledTimes(2);
      expect(JSON.parse(retryMock.mock.calls[0][0].body).temperature).toBe(0.5);
      expect(JSON.parse(retryMock.mock.calls[1][0].body).temperature).toBeUndefined();
    });

    it('handles failure when provider returns error status', async () => {
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 401,
        json: { error: { message: 'Invalid API key' } },
      });

      await expect(extractVisualTopicWithAi({
        provider: {
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'wrong_key',
        },
        title: 'Title',
        content: 'Content',
        requestUrlFn: mockRequestUrl,
      })).rejects.toThrow('AI 提炼失败: Invalid API key');
    });

    it('supports abort signal cancellation', async () => {
      const controller = new AbortController();
      controller.abort();

      const mockRequestUrl = vi.fn();
      await expect(extractVisualTopicWithAi({
        provider: {
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'key_123',
        },
        title: 'Title',
        content: 'Content',
        requestUrlFn: mockRequestUrl,
        signal: controller.signal,
      })).rejects.toThrow('提炼观点任务已被取消');

      expect(mockRequestUrl).not.toHaveBeenCalled();
    });

    it('fails fast on 429 rate limit', async () => {
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 429,
        json: { error: { message: 'Rate limit reached' } },
      });

      await expect(extractVisualTopicWithAi({
        provider: {
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'key_123',
        },
        title: 'Title',
        content: 'Content',
        requestUrlFn: mockRequestUrl,
      })).rejects.toThrow('HTTP 429');
    });
  });

  describe('generateCardCoverImage abort and fail-fast', () => {
    const validProvider = {
      id: 'p-img',
      kind: 'openai-compatible',
      model: '',
      name: 'Test Image Provider',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-secret-key',
      imageModel: 'black-forest-labs/FLUX.1-schnell',
    };

    it('aborts immediately when signal is already cancelled', async () => {
      const controller = new AbortController();
      controller.abort();

      const mockRequestUrl = vi.fn();
      await expect(generateCardCoverImage({
        provider: validProvider,
        prompt: 'test prompt',
        requestUrl: mockRequestUrl,
        signal: controller.signal,
      })).rejects.toThrow('生图任务已被取消');

      expect(mockRequestUrl).not.toHaveBeenCalled();
    });

    it('fails fast on 429 quota exhaustion without futile polling', async () => {
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 429,
        json: { error: { message: 'Insufficient quota' } },
      });

      await expect(generateCardCoverImage({
        provider: validProvider,
        prompt: 'test prompt',
        requestUrl: mockRequestUrl,
      })).rejects.toThrow('HTTP 429');
    });
  });
});
