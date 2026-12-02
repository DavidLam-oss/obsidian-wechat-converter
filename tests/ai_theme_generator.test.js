import { describe, it, expect, vi } from 'vitest';
import {
  AI_THEME_SYSTEM_PROMPT,
  buildThemePromptWithRequirement,
  buildAiThemeUserMessage,
  hasRunnableTextProvider,
  generateCustomThemeWithAi,
} from '../services/ai-theme-generator.js';

describe('AI Theme Generator Service', () => {
  const mockValidTokenJson = JSON.stringify({
    schemaVersion: 1,
    id: 'autumn-forest',
    name: '秋日森林',
    description: '温润克制，适合户外与读书手记',
    headingStyle: 'badge',
    colors: {
      accent: '#d97706',
      light: '#fef3c7',
      highlight: '#fde68a',
      title: '#1c1917',
      text: '#292524',
      muted: '#78716c',
      border: '#e7e5e4',
    },
    typography: {
      fontPreset: 'sans-serif',
      baseFontSize: 15,
      lineHeight: 1.8,
      paragraphGap: 18,
    },
    footer: {
      showEngagementCard: true,
      ctaText: '如果对你有启发，欢迎点赞',
    },
  });

  describe('Prompt Builder & Helper Checks', () => {
    it('should build prompt with custom requirement', () => {
      const prompt = buildThemePromptWithRequirement('偏暖的秋日森林系，主色琥珀黄');
      expect(prompt).toContain('偏暖的秋日森林系，主色琥珀黄');
      expect(prompt).toContain('schemaVersion');
    });

    it('should use default prompt text when requirement is empty and exclude icon prompts', () => {
      const prompt = buildThemePromptWithRequirement('');
      expect(prompt).toContain('请自由设计一套优雅克制');
      expect(AI_THEME_SYSTEM_PROMPT).toContain('::before');
      expect(AI_THEME_SYSTEM_PROMPT).not.toContain('"customPath":');
      expect(AI_THEME_SYSTEM_PROMPT).not.toContain('"leaf"');
      expect(AI_THEME_SYSTEM_PROMPT).not.toContain('"terminal"');
    });

    it('should build incremental refine prompt preserving legacy and hybrid fields', () => {
      const prompt = buildAiThemeUserMessage({
        currentTheme: {
          id: 'custom-editorial',
          name: '刊物风',
          headingStyle: 'zen',
          h3Style: 'classic',
          blockquoteStyle: 'center',
          strongStyle: 'highlight',
          typography: { fontPreset: 'serif', baseFontSize: 16 },
          colors: { accent: '#8C5A3C' },
          css: 'h2 { color: #8C5A3C; }',
        },
        refineInstruction: '标题改成细下划线',
      });
      expect(prompt).toContain('custom-editorial');
      expect(prompt).toContain('"headingStyle": "zen"');
      expect(prompt).toContain('"blockquoteStyle": "center"');
      expect(prompt).toContain('标题改成细下划线');
      expect(prompt).toContain('基于当前主题配置做精准的局部修改');
    });

    it('should check if runnable text provider exists', () => {
      expect(hasRunnableTextProvider({})).toBe(false);
      expect(hasRunnableTextProvider({ providers: [] })).toBe(false);

      const validAiSettings = {
        providers: [
          {
            id: 'openai-1',
            enabled: true,
            baseUrl: 'https://api.openai.com/v1',
            apiKey: 'sk-test',
            supportsText: true,
            textModel: 'gpt-4o',
          },
        ],
      };
      expect(hasRunnableTextProvider(validAiSettings)).toBe(true);
    });
  });

  describe('generateCustomThemeWithAi Execution', () => {
    it('should fail cleanly if no runnable provider configured', async () => {
      const result = await generateCustomThemeWithAi({
        aiSettings: {},
        userRequirement: '极简黑白',
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain('未找到已启用的 AI 文本模型');
    });

    it('should successfully generate theme via OpenAI-compatible provider', async () => {
      const aiSettings = {
        providers: [
          {
            id: 'p1',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-123',
            supportsText: true,
            textModel: 'deepseek-chat',
          },
        ],
      };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: `\`\`\`json\n${mockValidTokenJson}\n\`\`\``,
              },
            },
          ],
        }),
      });

      const result = await generateCustomThemeWithAi({
        aiSettings,
        userRequirement: '秋日森林',
        fetchImpl: mockFetch,
      });

      expect(result.success).toBe(true);
      expect(result.token?.id).toBe('custom-autumn-forest');
      expect(result.token?.colors.accent).toBe('#d97706');
      expect(result.json).toContain('"name": "秋日森林"');
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should preserve the current theme ID when refining even if AI returns another ID', async () => {
      const aiSettings = {
        providers: [
          {
            id: 'p1',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-123',
            supportsText: true,
            textModel: 'deepseek-chat',
          },
        ],
      };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: `\`\`\`json\n${mockValidTokenJson}\n\`\`\``,
              },
            },
          ],
        }),
      });

      const result = await generateCustomThemeWithAi({
        aiSettings,
        currentTheme: {
          schemaVersion: 1,
          id: 'custom-editorial',
          name: '刊物风',
          colors: { accent: '#8C5A3C' },
        },
        refineInstruction: '标题改成细下划线',
        fetchImpl: mockFetch,
      });

      expect(result.success).toBe(true);
      expect(result.token?.id).toBe('custom-editorial');
      expect(result.json).toContain('"id": "custom-editorial"');
    });

    it('should omit temperature for reasoning models and retry without temperature if rejected', async () => {
      const aiSettings = {
        providers: [
          {
            id: 'p-reasoning',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'https://api.openai.com/v1',
            apiKey: 'sk-test',
            supportsText: true,
            textModel: 'o1-mini',
          },
        ],
      };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: `\`\`\`json\n${mockValidTokenJson}\n\`\`\``,
              },
            },
          ],
        }),
      });

      const res = await generateCustomThemeWithAi({
        aiSettings,
        userRequirement: '极客夜色',
        fetchImpl: mockFetch,
      });

      expect(res.success).toBe(true);
      const reqBody = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(reqBody.temperature).toBeUndefined();

      // 测试遇到 400 temperature unsupported 时重试
      const retryFetch = vi.fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 400,
          text: async () => "Unsupported parameter: 'temperature' is not supported with this model.",
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: `\`\`\`json\n${mockValidTokenJson}\n\`\`\`` } }],
          }),
        });

      const retrySettings = {
        providers: [
          {
            id: 'p-custom',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-test',
            supportsText: true,
            textModel: 'custom-model',
          },
        ],
      };

      const retryRes = await generateCustomThemeWithAi({
        aiSettings: retrySettings,
        userRequirement: '重试测试',
        fetchImpl: retryFetch,
      });

      expect(retryRes.success).toBe(true);
      expect(retryFetch).toHaveBeenCalledTimes(2);
      expect(JSON.parse(retryFetch.mock.calls[0][1].body).temperature).toBe(0.7);
      expect(JSON.parse(retryFetch.mock.calls[1][1].body).temperature).toBeUndefined();
    });

    it('should successfully generate theme via Gemini provider', async () => {
      const aiSettings = {
        providers: [
          {
            id: 'p2',
            kind: 'gemini',
            enabled: true,
            baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
            apiKey: 'gemini-key',
            supportsText: true,
            textModel: 'gemini-2.0-flash',
          },
        ],
      };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ text: mockValidTokenJson }],
              },
            },
          ],
        }),
      });

      const result = await generateCustomThemeWithAi({
        aiSettings,
        userRequirement: '秋日森林',
        fetchImpl: mockFetch,
      });

      expect(result.success).toBe(true);
      expect(result.token?.id).toBe('custom-autumn-forest');
    });

    it('should successfully generate theme via Anthropic provider', async () => {
      const aiSettings = {
        providers: [
          {
            id: 'p3',
            kind: 'anthropic',
            enabled: true,
            baseUrl: 'https://api.anthropic.com/v1',
            apiKey: 'sk-ant-test',
            supportsText: true,
            textModel: 'claude-3-5-sonnet',
          },
        ],
      };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          content: [
            {
              type: 'text',
              text: `Here is the JSON you requested:\n${mockValidTokenJson}`,
            },
          ],
        }),
      });

      const result = await generateCustomThemeWithAi({
        aiSettings,
        userRequirement: '秋日森林',
        fetchImpl: mockFetch,
      });

      expect(result.success).toBe(true);
      expect(result.token?.id).toBe('custom-autumn-forest');
    });

    it('should handle AI HTTP error response', async () => {
      const aiSettings = {
        providers: [
          {
            id: 'p1',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-123',
            supportsText: true,
            textModel: 'gpt-4o',
          },
        ],
      };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: async () => 'Invalid API Key',
      });

      const result = await generateCustomThemeWithAi({
        aiSettings,
        fetchImpl: mockFetch,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('AI 请求失败 (401)');
    });

    it('should handle AI returning non-JSON text', async () => {
      const aiSettings = {
        providers: [
          {
            id: 'p1',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-123',
            supportsText: true,
            textModel: 'gpt-4o',
          },
        ],
      };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: '对不起，我不能帮您生成这个设计。',
              },
            },
          ],
        }),
      });

      const result = await generateCustomThemeWithAi({
        aiSettings,
        fetchImpl: mockFetch,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('未包含合法的 JSON 格式');
    });

    it('should handle AI returning JSON with invalid schema', async () => {
      const aiSettings = {
        providers: [
          {
            id: 'p1',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-123',
            supportsText: true,
            textModel: 'gpt-4o',
          },
        ],
      };

      const invalidJson = JSON.stringify({
        id: 'broken',
        // missing schemaVersion, name, colors.accent
      });

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: invalidJson,
              },
            },
          ],
        }),
      });

      const result = await generateCustomThemeWithAi({
        aiSettings,
        fetchImpl: mockFetch,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('主题配置校验失败');
    });

    it('should auto-repair once when AI returns CSS with syntax error', async () => {
      const aiSettings = {
        providers: [
          {
            id: 'p1',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-123',
            supportsText: true,
            textModel: 'gpt-4o',
          },
        ],
      };

      const brokenCssToken = JSON.stringify({
        schemaVersion: 1,
        id: 'broken-css',
        name: '修复测试',
        colors: { accent: '#2563EB' },
        css: 'h2 { color: #2563EB;',
      });

      const repairedCssToken = JSON.stringify({
        schemaVersion: 1,
        id: 'broken-css',
        name: '修复测试',
        colors: { accent: '#2563EB' },
        css: 'h2 { color: #2563EB; }',
      });

      const mockFetch = vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: brokenCssToken } }] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: repairedCssToken } }] }),
        });

      const result = await generateCustomThemeWithAi({
        aiSettings,
        userRequirement: '蓝色简报',
        fetchImpl: mockFetch,
      });

      expect(result.success).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(result.token?.css).toBe('h2 { color: #2563EB; }');
    });

    it('should return validation error if CSS auto-repair retry also fails', async () => {
      const aiSettings = {
        providers: [
          {
            id: 'p1',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-123',
            supportsText: true,
            textModel: 'gpt-4o',
          },
        ],
      };

      const brokenCssToken = JSON.stringify({
        schemaVersion: 1,
        id: 'still-broken',
        name: '二次失败测试',
        colors: { accent: '#2563EB' },
        css: 'h2 { color: #2563EB;',
      });

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: brokenCssToken } }] }),
      });

      const result = await generateCustomThemeWithAi({
        aiSettings,
        userRequirement: '蓝色简报',
        fetchImpl: mockFetch,
      });

      expect(result.success).toBe(false);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(result.error).toContain('主题配置校验失败');
    });

    it('should strip hallucinated heading ornaments and customPath from AI-generated themes', async () => {
      const aiSettings = {
        providers: [
          {
            id: 'p1',
            kind: 'openai-compatible',
            enabled: true,
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'sk-123',
            supportsText: true,
            textModel: 'gpt-4o',
          },
        ],
      };

      const tokenWithHallucinatedOrnament = JSON.stringify({
        schemaVersion: 1,
        id: 'pure-css-only',
        name: '纯净排版',
        colors: { accent: '#2563EB' },
        heading: {
          ornament: 'leaf',
          h3Ornament: 'slash-bar',
          customPath: 'M12 2L2 7l10 5',
        },
        css: 'h2::before { content: "· "; color: #2563EB; }',
      });

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: tokenWithHallucinatedOrnament } }] }),
      });

      const result = await generateCustomThemeWithAi({
        aiSettings,
        userRequirement: '极简蓝',
        fetchImpl: mockFetch,
      });

      expect(result.success).toBe(true);
      expect(result.token?.heading).toBeUndefined();
      expect(result.token?.css).toContain('h2::before');
    });
  });
});
