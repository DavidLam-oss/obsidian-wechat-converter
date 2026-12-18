/*
## 核心功能

覆盖 ai-layout service generation providers 相关行为的 Vitest 测试用例。

## 输入

接收被测模块、mock 的 Obsidian/jsdom 环境、fixture Markdown/HTML 和断言数据。

## 输出

输出自动化断言结果，保护AI 生成、schema 错误、JSON 修复、provider 格式和超时行为不回归。

## 定位

位于 tests/，是回归测试层；测试应描述用户可见或服务契约行为。

## 依赖

关键依赖：Vitest、项目 mock/helper，以及被测的 AI layout service 模块。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 tests 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import { describe, expect, it, vi } from 'vitest';
const {
  generateArticleLayout,
  testAiProviderConnection,
  AiLayoutSchemaError,
  AiLayoutTimeoutError,
  AiProviderConnectionTimeoutError,
} = require('../services/ai-layout');

/** @this {Pick<FetchResponseLike, 'json'>} */
async function responseText() {
  return JSON.stringify(await this.json());
}

describe('ai-layout service generation providers', () => {
  it('should test OpenAI-compatible providers with a minimal text request', async () => {
    const provider = {
      name: 'DeepSeek',
      kind: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'secret',
      model: 'deepseek-v4-flash',
    };
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'OK' } }] }),
    });

    await expect(testAiProviderConnection(provider, fetchImpl)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, options] = fetchImpl.mock.calls[0];
    const body = JSON.parse(options.body);
    expect(url).toBe('https://api.deepseek.com/chat/completions');
    expect(body).toEqual({
      model: 'deepseek-v4-flash',
      temperature: 0,
      max_tokens: 16,
      stream: false,
      messages: [{ role: 'user', content: 'Reply with OK only.' }],
    });
    expect(options.headers.Authorization).toBe('Bearer secret');
    expect(body).not.toHaveProperty('selection');
    expect(options.body).not.toContain('排版');
  });

  it('should automatically retry with max_completion_tokens when model rejects max_tokens', async () => {
    const provider = {
      name: 'OpenAI GPT-6.1-Terra',
      kind: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'secret',
      textModel: 'gpt-6.1-terra',
      supportsText: true,
      supportsImage: false,
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: async () => JSON.stringify({
          error: {
            message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
            type: 'invalid_request_error',
            param: 'max_tokens',
            code: 'unsupported_parameter',
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'OK' } }] }),
      });

    await expect(testAiProviderConnection(provider, fetchImpl)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const firstBody = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(firstBody.max_tokens).toBe(16);
    expect(firstBody.max_completion_tokens).toBeUndefined();

    const secondBody = JSON.parse(fetchImpl.mock.calls[1][1].body);
    expect(secondBody.max_completion_tokens).toBe(16);
    expect(secondBody.max_tokens).toBeUndefined();
    expect(secondBody.temperature).toBe(0);
  });

  it('should automatically retry without temperature when model rejects temperature parameter', async () => {
    const provider = {
      name: 'Custom Gateway Reasoning',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      textModel: 'custom-reasoning-model',
      supportsText: true,
      supportsImage: false,
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: async () => "Unsupported parameter: 'temperature' is not supported with this model.",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'OK' } }] }),
      });

    await expect(testAiProviderConnection(provider, fetchImpl)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const firstBody = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(firstBody.temperature).toBe(0);

    const secondBody = JSON.parse(fetchImpl.mock.calls[1][1].body);
    expect(secondBody.temperature).toBeUndefined();
    expect(secondBody.max_tokens).toBe(16);
  });

  it('should adaptively recover from sequential parameter rejections (max_tokens then temperature)', async () => {
    const provider = {
      name: 'Strict Reasoning Model',
      kind: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'secret',
      textModel: 'future-reasoning-x',
      supportsText: true,
      supportsImage: false,
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: async () => "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: async () => "temperature only supports default value (1) for this model",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'OK' } }] }),
      });

    await expect(testAiProviderConnection(provider, fetchImpl)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    const thirdBody = JSON.parse(fetchImpl.mock.calls[2][1].body);
    expect(thirdBody.max_completion_tokens).toBe(16);
    expect(thirdBody.max_tokens).toBeUndefined();
    expect(thirdBody.temperature).toBeUndefined();
  });

  it('should proactively use max_completion_tokens and omit temperature for known reasoning models like o1', async () => {
    const provider = {
      name: 'OpenAI o1',
      kind: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'secret',
      textModel: 'o1-mini',
      supportsText: true,
      supportsImage: false,
    };
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'OK' } }] }),
    });

    await expect(testAiProviderConnection(provider, fetchImpl)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body.model).toBe('o1-mini');
    expect(body.max_completion_tokens).toBe(16);
    expect(body.max_tokens).toBeUndefined();
    expect(body.temperature).toBeUndefined();
  });

  it('should test image-only OpenAI-compatible providers with GET /models', async () => {
    const provider = {
      name: 'APIMart Image',
      kind: 'openai-compatible',
      baseUrl: 'https://api.apimart.ai/v1',
      apiKey: 'secret',
      supportsText: false,
      supportsImage: true,
      imageModel: 'gpt-image-2',
    };
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: 'gpt-image-2' }] }),
    });

    await expect(testAiProviderConnection(provider, fetchImpl)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.apimart.ai/v1/models');
    expect(fetchImpl.mock.calls[0][1].method).toBe('GET');
  });

  it('should fall back to safe probe payload without burning quota when /models is unavailable', async () => {
    const provider = {
      name: 'APIMart Image',
      kind: 'openai-compatible',
      baseUrl: 'https://api.apimart.ai/v1',
      apiKey: 'secret',
      supportsText: false,
      supportsImage: true,
      imageModel: 'flux-schnell',
    };
    const fetchImpl = vi.fn().mockImplementation((url) => {
      if (url.endsWith('/models')) {
        return Promise.resolve({
          ok: false,
          status: 404,
          text: async () => 'Not Found',
        });
      }
      if (url.endsWith('/images/generations')) {
        return Promise.resolve({
          ok: false,
          status: 400,
          json: async () => ({ error: { message: 'prompt is required' } }),
        });
      }
      return Promise.reject(new Error('Unknown url: ' + url));
    });

    await expect(testAiProviderConnection(provider, fetchImpl)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [, genOptions] = fetchImpl.mock.calls[1];
    const genBody = JSON.parse(genOptions.body);
    expect(genBody.prompt).toBe('');
    expect(genBody).not.toHaveProperty('size');
  });

  it('should reject image capability connection test for gemini or anthropic', async () => {
    const provider = {
      name: 'Claude Image',
      kind: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'secret',
      supportsText: false,
      supportsImage: true,
      imageModel: 'claude-image',
    };
    const fetchImpl = vi.fn();
    await expect(testAiProviderConnection(provider, fetchImpl)).rejects.toThrow('当前卡片生图能力仅支持 OpenAI 兼容格式接口');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('should test dual capability providers and report clear results', async () => {
    const provider = {
      name: 'Dual Provider',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      supportsText: true,
      textModel: 'gpt-4o-mini',
      supportsImage: true,
      imageModel: 'dall-e-3',
    };
    const fetchImpl = vi.fn().mockImplementation((url) => {
      if (url.includes('/chat/completions')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: 'OK' } }] }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ data: [] }),
      });
    });

    await expect(testAiProviderConnection(provider, fetchImpl)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('should test Gemini providers with a minimal text request', async () => {
    const provider = {
      name: 'Gemini',
      kind: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'secret',
      model: 'gemini-3-flash-preview',
    };
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }),
    });

    await expect(testAiProviderConnection(provider, fetchImpl)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, options] = fetchImpl.mock.calls[0];
    const body = JSON.parse(options.body);
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent');
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'Reply with OK only.' }] }]);
    expect(body.generationConfig).toEqual({ temperature: 0, maxOutputTokens: 16 });
    expect(options.headers['x-goog-api-key']).toBe('secret');
  });

  it('should test Anthropic providers with a minimal text request', async () => {
    const provider = {
      name: 'Anthropic',
      kind: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'secret',
      model: 'claude-3-5-haiku-latest',
    };
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ content: [{ type: 'text', text: 'OK' }] }),
    });

    await expect(testAiProviderConnection(provider, fetchImpl)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, options] = fetchImpl.mock.calls[0];
    const body = JSON.parse(options.body);
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(body).toEqual({
      model: 'claude-3-5-haiku-latest',
      max_tokens: 16,
      temperature: 0,
      messages: [{ role: 'user', content: 'Reply with OK only.' }],
    });
    expect(options.headers['x-api-key']).toBe('secret');
  });

  it('should distinguish connection-test timeout from the configured layout timeout', async () => {
    vi.useFakeTimers();
    const provider = {
      name: '测试 Provider',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      model: 'test-model',
    };
    const fetchImpl = (_url, options) => new Promise((_, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });

    try {
      const errorPromise = testAiProviderConnection(provider, fetchImpl).catch((error) => error);
      await vi.advanceTimersByTimeAsync(15000);
      const error = await errorPromise;
      expect(error).toMatchObject({
        name: 'AiProviderConnectionTimeoutError',
        code: 'ai-provider-connection-timeout',
        timeoutMs: 15000,
        message: '连接测试超时（15s）。接口可能响应较慢，请稍后再试。',
      });
      expect(error).toBeInstanceOf(AiProviderConnectionTimeoutError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('should explain the 180-second timeout without suggesting an unavailable higher setting', () => {
    expect(new AiLayoutTimeoutError(180000).message).toBe(
      'AI 请求超时（180s）。本次生成已达到你设置的等待时间，当前已是最长等待时间（180 秒），可缩短文章或改用响应更快的模型后重试。'
    );
  });

  it('should return generation meta and fallback info for sparse model output', async () => {
    const provider = {
      id: 'p1',
      name: '测试 Provider',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      model: 'test-model',
      enabled: true,
    };
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      text: responseText,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                articleType: 'tutorial',
                stylePack: 'tech-green',
                title: 'AI 编排实践',
                summary: '一句摘要',
                blocks: [
                  { type: 'lead-quote', text: '模型只给了一句摘要' },
                ],
              }),
            },
          },
        ],
      }),
    });

    const result = await generateArticleLayout({
      provider,
      title: 'AI 编排实践',
      markdown: `
## 第一部分
这是一段导语。

## 第二部分
这里是补充说明。
      `,
      stylePack: 'tech-green',
      imageRefs: [{ id: 'image-1', src: 'https://example.com/1.png', alt: '截图', caption: '截图' }],
      fetchImpl,
      timeoutMs: 2000,
    });

    expect(result.layoutJson.blocks.length).toBeGreaterThan(1);
    expect(result.generationMeta.providerName).toBe('测试 Provider');
    expect(result.generationMeta.imageCount).toBe(1);
    expect(result.generationMeta.fallbackUsed).toBe(true);
    expect(result.generationMeta.blockOrigins.some((item) => item.source === 'fallback')).toBe(true);
  });

  it('should preserve schema validation warnings in generation meta', async () => {
    const provider = {
      id: 'p1',
      name: '测试 Provider',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      model: 'test-model',
      enabled: true,
    };
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      text: responseText,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                articleType: 'tutorial',
                stylePack: 'tech-green',
                title: 'AI 编排实践',
                summary: '一句摘要',
                blocks: [
                  { type: 'lead-quote', text: '模型给了一句摘要', extraField: 'should-warn' },
                ],
              }),
            },
          },
        ],
      }),
    });

    const result = await generateArticleLayout({
      provider,
      title: 'AI 编排实践',
      markdown: '这是一段导语。',
      stylePack: 'tech-green',
      imageRefs: [],
      fetchImpl,
      timeoutMs: 2000,
    });

    expect(result.generationMeta.schemaValidation.issueCount).toBeGreaterThan(0);
    expect(result.generationMeta.schemaValidation.fatal).toBe(false);
  });

  it('should infer missing block types from structured ai payloads', async () => {
    const provider = {
      id: 'p1',
      name: '测试 Provider',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      model: 'test-model',
      enabled: true,
    };
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      text: responseText,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                articleType: 'tutorial',
                stylePack: 'tech-green',
                title: 'AI 编排实践',
                summary: '一句摘要',
                blocks: [
                  { blockType: 'hero', title: '文章标题', subtitle: '导语' },
                  { blockType: 'lead-quote', text: '一句重点摘要' },
                  { blockType: 'section-block', sectionIndex: 0 },
                ],
              }),
            },
          },
        ],
      }),
    });

    const result = await generateArticleLayout({
      provider,
      title: 'AI 编排实践',
      markdown: `
## 第一部分
这里是正文。
      `,
      stylePack: 'tech-green',
      imageRefs: [],
      fetchImpl,
      timeoutMs: 2000,
    });

    expect(result.layoutJson.blocks[0].type).toBe('hero');
    expect(result.layoutJson.blocks[1].type).toBe('lead-quote');
    expect(result.layoutJson.blocks.some((block) => block.type === 'section-block')).toBe(true);
    expect(result.generationMeta.schemaValidation.issueCount).toBe(0);
  });

  it('should throw schema error when ai payload is fatally invalid', async () => {
    const provider = {
      id: 'p1',
      name: '测试 Provider',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      model: 'test-model',
      enabled: true,
    };
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      text: responseText,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                articleType: 'tutorial',
                stylePack: 'tech-green',
                title: 'AI 编排实践',
                summary: '一句摘要',
                blocks: [
                  { type: 'unknown-block' },
                ],
              }),
            },
          },
        ],
      }),
    });

    await expect(generateArticleLayout({
      provider,
      title: 'AI 编排实践',
      markdown: '这是一段导语。',
      stylePack: 'tech-green',
      imageRefs: [],
      fetchImpl,
      timeoutMs: 2000,
    })).rejects.toMatchObject({
      name: 'AiLayoutSchemaError',
      code: 'ai-layout-schema-invalid',
    });

    try {
      await generateArticleLayout({
        provider,
        title: 'AI 编排实践',
        markdown: '这是一段导语。',
        stylePack: 'tech-green',
        imageRefs: [],
        fetchImpl,
        timeoutMs: 2000,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(AiLayoutSchemaError);
      expect(error.schemaValidation.fatal).toBe(true);
      expect(error.generationMeta.schemaValidation.issueCount).toBeGreaterThan(0);
    }
  });

  it('should truncate oversized markdown before sending provider request', async () => {
    const provider = {
      id: 'p1',
      name: '测试 Provider',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      model: 'test-model',
      enabled: true,
    };
    /** @type {{messages: {content: string}[]}|null} */
    let requestBody = null;
    const longMarkdown = `# 标题\n\n${'长内容 '.repeat(5000)}\n\n## 尾部\n${'收尾 '.repeat(1000)}`;
    const fetchImpl = async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        text: responseText,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  articleType: 'tutorial',
                  stylePack: 'tech-green',
                  title: 'AI 编排实践',
                  summary: '一句摘要',
                  blocks: [
                    { type: 'lead-quote', text: '模型只给了一句摘要' },
                  ],
                }),
              },
            },
          ],
        }),
      };
    };

    await generateArticleLayout({
      provider,
      title: 'AI 编排实践',
      markdown: longMarkdown,
      stylePack: 'tech-green',
      imageRefs: [],
      fetchImpl,
      timeoutMs: 2000,
    });

    const userMessage = requestBody.messages[1].content;
    expect(userMessage.length).toBeLessThan(longMarkdown.length);
    expect(userMessage).toContain('内容已截断');
    expect(userMessage).toContain('原文如下');
  });

  it('should recover from raw control characters inside ai json strings', async () => {
    const provider = {
      id: 'p1',
      name: '测试 Provider',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      model: 'test-model',
      enabled: true,
    };
    const brokenJson = `{
  "articleType": "article",
  "selection": { "layoutFamily": "source-first", "colorPalette": "auto" },
  "resolved": { "layoutFamily": "source-first", "colorPalette": "tech-green" },
  "recommendedLayoutFamily": "source-first",
  "recommendedColorPalette": "tech-green",
  "title": "测试标题",
  "summary": "一句摘要",
  "blocks": [
    { "type": "lead-quote", "text": "第一行
第二行" }
  ]
}`;
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: responseText,
      json: async () => ({
        choices: [
          {
            message: {
              content: `\`\`\`json\n${brokenJson}\n\`\`\``,
            },
          },
        ],
      }),
    });

    const result = await generateArticleLayout({
      provider,
      title: '测试标题',
      markdown: '## 第一部分\n这里是正文。',
      selection: {
        layoutFamily: 'tutorial-cards',
        colorPalette: 'auto',
      },
      imageRefs: [],
      fetchImpl,
      timeoutMs: 2000,
    });

    const quoteBlock = result.layoutJson.blocks.find((block) => block.type === 'lead-quote');
    expect(quoteBlock).toBeTruthy();
    expect(quoteBlock.text).toContain('第一行');
    expect(quoteBlock.text).toContain('第二行');
  });

  it('should fall back to local source-first layout when ai json stays malformed', async () => {
    const provider = {
      id: 'p1',
      name: '测试 Provider',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      model: 'test-model',
      enabled: true,
    };
    const brokenJson = `{
  "articleType": "article",
  "selection": { "layoutFamily": "source-first", "colorPalette": "auto" },
  "resolved": { "layoutFamily": "source-first", "colorPalette": "tech-green" },
  "recommendedLayoutFamily": "source-first",
  "recommendedColorPalette": "tech-green",
  "title": "测试标题",
  "summary": "一句摘要",
  "blocks": [
    { "type": "lead-quote", "text": "第一行\x00第二行" }
  ]`;
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: responseText,
      json: async () => ({
        choices: [
          {
            message: {
              content: `\`\`\`json\n${brokenJson}\n\`\`\``,
            },
          },
        ],
      }),
    });

    const result = await generateArticleLayout({
      provider,
      title: '测试标题',
      markdown: '# 标题\n\n## 第一部分\n这里是正文。\n\n## 第二部分\n继续补充内容。',
      selection: {
        layoutFamily: 'source-first',
        colorPalette: 'auto',
      },
      imageRefs: [],
      fetchImpl,
      timeoutMs: 2000,
    });

    expect(result.layoutJson.layoutFamily).toBe('source-first');
    expect(result.generationMeta.fallbackUsed).toBe(true);
    expect(result.layoutJson.blocks.some((block) => block.type === 'section-block')).toBe(true);
  });

  it('should support gemini provider format', async () => {
    const provider = {
      id: 'g1',
      name: 'Gemini',
      kind: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'secret',
      model: 'gemini-2.5-flash',
      enabled: true,
    };
    /** @type {{url: string, options: {headers: Record<string, string>, body: string}}|null} */
    let request = null;
    const fetchImpl = vi.fn(async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        status: 200,
        text: responseText,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      articleType: 'tutorial',
                      selection: { layoutFamily: 'tutorial-cards', colorPalette: 'tech-green' },
                      resolved: { layoutFamily: 'tutorial-cards', colorPalette: 'tech-green' },
                      recommendedLayoutFamily: 'tutorial-cards',
                      recommendedColorPalette: 'tech-green',
                      title: 'Gemini 测试',
                      summary: '一句摘要',
                      blocks: [{ type: 'lead-quote', text: 'Gemini 结果' }],
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    });

    const result = await generateArticleLayout({
      provider,
      title: 'Gemini 测试',
      markdown: '## 第一部分\n正文',
      imageRefs: [],
      timeoutMs: 2000,
      fetchImpl,
    });

    expect(request.url).toContain('/models/gemini-2.5-flash:generateContent');
    expect(request.options.headers['x-goog-api-key']).toBe('secret');
    expect(result.layoutJson.blocks.some((block) => block.type === 'lead-quote')).toBe(true);
  });

  it('should support anthropic provider format', async () => {
    const provider = {
      id: 'a1',
      name: 'Anthropic',
      kind: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'secret',
      model: 'claude-3-5-haiku-latest',
      enabled: true,
    };
    /** @type {{url: string, options: {headers: Record<string, string>, body: string}}|null} */
    let request = null;
    const fetchImpl = vi.fn(async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        status: 200,
        text: responseText,
        json: async () => ({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                articleType: 'tutorial',
                selection: { layoutFamily: 'source-first', colorPalette: 'tech-green' },
                resolved: { layoutFamily: 'source-first', colorPalette: 'tech-green' },
                recommendedLayoutFamily: 'source-first',
                recommendedColorPalette: 'tech-green',
                title: 'Claude 测试',
                summary: '一句摘要',
                blocks: [{ type: 'lead-quote', text: 'Anthropic 结果' }],
              }),
            },
          ],
        }),
      };
    });

    const result = await generateArticleLayout({
      provider,
      title: 'Claude 测试',
      markdown: '## 第一部分\n正文',
      imageRefs: [],
      timeoutMs: 2000,
      fetchImpl,
    });

    expect(request.url).toBe('https://api.anthropic.com/v1/messages');
    expect(request.options.headers['x-api-key']).toBe('secret');
    expect(request.options.headers['anthropic-version']).toBe('2023-06-01');
    expect(JSON.parse(request.options.body).max_tokens).toBe(8192);
    expect(result.layoutJson.blocks[0].type).toBe('lead-quote');
  });

  it('should report a clear error when anthropic truncates output at max_tokens', async () => {
    const provider = {
      id: 'a1',
      name: 'Anthropic',
      kind: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'secret',
      model: 'claude-3-5-haiku-latest',
      enabled: true,
    };
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: responseText,
      json: async () => ({
        stop_reason: 'max_tokens',
        content: [
          {
            type: 'text',
            text: '{"articleType":"tutorial","blocks":[',
          },
        ],
      }),
    }));

    await expect(generateArticleLayout({
      provider,
      title: 'Claude 测试',
      markdown: '## 第一部分\n正文',
      imageRefs: [],
      timeoutMs: 2000,
      fetchImpl,
    })).rejects.toThrow('max_tokens 输出上限');
  });

  it('should omit temperature for reasoning models and retry requestOpenAiLayout without temperature when rejected', async () => {
    const o1Provider = {
      id: 'o1-1',
      name: 'OpenAI o1',
      kind: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'secret',
      model: 'o1-mini',
      enabled: true,
    };
    const o1Fetch = vi.fn(async (_url, _options) => ({
      ok: true,
      status: 200,
      text: responseText,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                articleType: 'tutorial',
                selection: { layoutFamily: 'source-first', colorPalette: 'tech-green' },
                resolved: { layoutFamily: 'source-first', colorPalette: 'tech-green' },
                recommendedLayoutFamily: 'source-first',
                recommendedColorPalette: 'tech-green',
                title: 'o1 测试',
                summary: '摘要',
                blocks: [{ type: 'lead-quote', text: 'o1 排版成功' }],
              }),
            },
          },
        ],
      }),
    }));

    const o1Result = await generateArticleLayout({
      provider: o1Provider,
      title: 'o1 测试',
      markdown: '## 标题\n内容',
      imageRefs: [],
      timeoutMs: 2000,
      fetchImpl: o1Fetch,
    });

    expect(o1Result.layoutJson.blocks[0].text).toBe('o1 排版成功');
    const o1ReqBody = JSON.parse(o1Fetch.mock.calls[0][1].body);
    expect(o1ReqBody.temperature).toBeUndefined();

    // 普通模型遇到 temperature 不受支持时重试
    const retryProvider = {
      id: 'p-custom',
      name: 'Custom LLM',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      model: 'custom-model',
      enabled: true,
    };
    const retryFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => "Unsupported parameter: 'temperature' is not supported with this model.",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: responseText,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  articleType: 'tutorial',
                  selection: { layoutFamily: 'source-first', colorPalette: 'tech-green' },
                  resolved: { layoutFamily: 'source-first', colorPalette: 'tech-green' },
                  recommendedLayoutFamily: 'source-first',
                  recommendedColorPalette: 'tech-green',
                  title: '重试测试',
                  summary: '摘要',
                  blocks: [{ type: 'lead-quote', text: '重试排版成功' }],
                }),
              },
            },
          ],
        }),
      });

    const retryResult = await generateArticleLayout({
      provider: retryProvider,
      title: '重试测试',
      markdown: '## 标题\n内容',
      imageRefs: [],
      timeoutMs: 2000,
      fetchImpl: retryFetch,
    });

    expect(retryResult.layoutJson.blocks[0].text).toBe('重试排版成功');
    expect(retryFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(retryFetch.mock.calls[0][1].body).temperature).toBe(0.2);
    expect(JSON.parse(retryFetch.mock.calls[1][1].body).temperature).toBeUndefined();
  });

  it('should convert aborted provider requests into timeout errors', async () => {
    const provider = {
      id: 'p1',
      name: '测试 Provider',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'secret',
      model: 'test-model',
      enabled: true,
    };
    const fetchImpl = (_url, options) => new Promise((_, reject) => {
      options.signal.addEventListener('abort', () => {
        reject(new Error('signal is aborted without reason'));
      }, { once: true });
    });

    await expect(generateArticleLayout({
      provider,
      title: 'AI 编排实践',
      markdown: '这是一段导语。',
      stylePack: 'tech-green',
      imageRefs: [],
      fetchImpl,
      timeoutMs: 10,
    })).rejects.toMatchObject({
      name: 'AiLayoutTimeoutError',
      code: 'ai-layout-timeout',
      message: 'AI 请求超时（1s）。本次生成已达到你设置的等待时间，可在插件设置 → AI 编排 → 高级选项中手动调高“AI 请求超时（秒）”（最高 180 秒）后重试。',
    });

    try {
      await generateArticleLayout({
        provider,
        title: 'AI 编排实践',
        markdown: '这是一段导语。',
        stylePack: 'tech-green',
        imageRefs: [],
        fetchImpl,
        timeoutMs: 10,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(AiLayoutTimeoutError);
      expect(error.timeoutMs).toBe(10);
    }
  });
});
