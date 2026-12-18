/**
 * ## 核心功能
 *
 * 测试小红书卡片封面独立选图工作台（Media Picker Modal）。
 * 覆盖 Unsplash 批量候选抓取、宿主 Modal 容器、Tab 切换状态机、
 * 笔记插图提取平铺、本地上传入口以及 AI 生图风格画廊交互。
 *
 * ## 约束
 *
 * - 严禁包含任何 emoji；
 * - 遵守单文件软线 800 行约束；
 * - 使用 Obsidian DOM 操作与事件监听。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

require('obsidian');
const obsidian = require('obsidian');
const { __applyExtensions: applyExtensions } = require('../__mocks__/obsidian.js');

const {
  fetchUnsplashPhotos,
} = await import('../services/card-cover-source.js');

const {
  showCardMediaPickerModal,
} = await import('../views/converter/card-media-picker-modal.js');

const {
  renderUnsplashMediaPickerTab,
  clearUnsplashCache,
} = await import('../views/converter/card-media-picker-unsplash.js');

const {
  renderNoteMediaPickerTab,
} = await import('../views/converter/card-media-picker-note.js');

const {
  renderAiMediaPickerTab,
} = await import('../views/converter/card-media-picker-ai.js');

const {
  buildCardCoverSettingsSubpanel,
} = await import('../views/converter/card-cover-settings.js');

describe('卡片独立选图工作台 (Media Picker Modal)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    globalThis.__obsidianModalRegistry = [];
    obsidian.requestUrl = vi.fn().mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'image/png' },
      arrayBuffer: new Uint8Array([137, 80, 78, 71]).buffer,
    });
  });

  describe('fetchUnsplashPhotos 接口服务', () => {
    it('缺少 apiKey 时抛出清晰的中文错误', async () => {
      await expect(
        fetchUnsplashPhotos({ apiKey: '' })
      ).rejects.toThrow('未配置 Unsplash Access Key');
    });

    it('携带 query 时调用 search/photos 接口并解析结果列表', async () => {
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 200,
        json: {
          total: 100,
          total_pages: 10,
          results: [
            {
              id: 'photo-1',
              urls: {
                small: 'https://images.unsplash.com/thumb-1',
                regular: 'https://images.unsplash.com/regular-1',
                raw: 'https://images.unsplash.com/raw-1',
              },
              user: {
                name: '摄影师张三',
                username: 'zhangsan',
                links: { html: 'https://unsplash.com/@zhangsan' },
              },
              alt_description: '壮丽山河风景',
              links: {
                download_location: 'https://api.unsplash.com/photos/photo-1/download',
              },
            },
          ],
        },
      });

      const res = await fetchUnsplashPhotos({
        apiKey: 'test-key-abc',
        query: 'landscape',
        page: 1,
        perPage: 12,
        ratioId: '3:4',
        requestUrl: mockRequestUrl,
      });

      expect(mockRequestUrl).toHaveBeenCalledTimes(1);
      const reqArgs = mockRequestUrl.mock.calls[0][0];
      expect(reqArgs.url).toContain('https://api.unsplash.com/search/photos');
      expect(reqArgs.url).toContain('query=landscape');
      expect(reqArgs.headers.Authorization).toBe('Client-ID test-key-abc');

      expect(res.total).toBe(100);
      expect(res.totalPages).toBe(10);
      expect(res.results).toHaveLength(1);
      expect(res.results[0]).toEqual({
        id: 'photo-1',
        thumbUrl: 'https://images.unsplash.com/thumb-1',
        regularUrl: 'https://images.unsplash.com/regular-1',
        rawUrl: 'https://images.unsplash.com/raw-1',
        downloadLocation: 'https://api.unsplash.com/photos/photo-1/download',
        authorName: '摄影师张三',
        authorUsername: 'zhangsan',
        authorLink: 'https://unsplash.com/@zhangsan?utm_source=obsidian_wechat_converter&utm_medium=referral',
        altDescription: '壮丽山河风景',
      });
    });

    it('未携带 query 时调用 photos/random 接口批量获取随机候选', async () => {
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 200,
        json: [
          {
            id: 'random-1',
            urls: {
              small: 'https://images.unsplash.com/rand-thumb-1',
              regular: 'https://images.unsplash.com/rand-reg-1',
              raw: 'https://images.unsplash.com/rand-raw-1',
            },
            user: { name: 'Alice' },
          },
        ],
      });

      const res = await fetchUnsplashPhotos({
        apiKey: 'test-key-abc',
        query: '',
        perPage: 12,
        ratioId: '3:4',
        requestUrl: mockRequestUrl,
      });

      expect(mockRequestUrl).toHaveBeenCalledTimes(1);
      const reqArgs = mockRequestUrl.mock.calls[0][0];
      expect(reqArgs.url).toContain('https://api.unsplash.com/photos/random');
      expect(reqArgs.url).toContain('count=12');
      expect(res.results).toHaveLength(1);
      expect(res.results[0].id).toBe('random-1');
    });

    it('接口返回 HTTP 错误时抛出异常', async () => {
      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 403,
        text: 'Rate Limit Exceeded',
      });

      await expect(
        fetchUnsplashPhotos({
          apiKey: 'test-key-abc',
          query: 'nature',
          requestUrl: mockRequestUrl,
        })
      ).rejects.toThrow('Unsplash 检索失败 (403): Rate Limit Exceeded');
    });
  });

  describe('showCardMediaPickerModal 宿主弹窗与 Tab 调度', () => {
    it('能够成功唤起 Modal 并渲染 3 个选项卡', () => {
      const mockView = {
        app: {
          setting: {
            open: vi.fn(),
            openTabById: vi.fn(),
          },
        },
        plugin: {
          settings: {
            unsplashAccessKey: 'test-key',
          },
        },
        getCurrentCardLayoutSettings: vi.fn().mockReturnValue({ ratioId: '3:4' }),
        getCurrentDocContent: vi.fn().mockReturnValue('# 标题\n这是一段正文。'),
      };

      const onSelect = vi.fn();
      showCardMediaPickerModal({
        view: mockView,
        onSelect,
      });

      const modal = globalThis.__obsidianModalRegistry[globalThis.__obsidianModalRegistry.length - 1];
      expect(modal).toBeDefined();

      const modalEl = modal.modalEl;
      expect(modalEl.classList.contains('card-media-picker-modal')).toBe(true);

      const contentEl = modal.contentEl;
      const titleEl = contentEl.querySelector('.card-media-picker-title');
      expect(titleEl?.textContent).toBe('选择封面配图');

      const tabs = Array.from(contentEl.querySelectorAll('.card-media-picker-tab-btn'));
      expect(tabs.map((t) => t.textContent)).toEqual([
        '笔记与本地',
        'AI 生图',
        'Unsplash 摄影',
      ]);

      // 默认初始选中「笔记与本地」
      expect(tabs[0].classList.contains('is-active')).toBe(true);

      // 模拟点击切换到「AI 生图」
      tabs[1].dispatchEvent(new MouseEvent('click'));
      expect(tabs[1].classList.contains('is-active')).toBe(true);
      expect(tabs[0].classList.contains('is-active')).toBe(false);

      // 模拟点击切换到「Unsplash 摄影」
      tabs[2].dispatchEvent(new MouseEvent('click'));
      expect(tabs[2].classList.contains('is-active')).toBe(true);
    });

    it('切换 Tab 时通过独立 Pane 保持视图驻留，不销毁旧 Tab 的 DOM', () => {
      const mockView = {
        app: {
          setting: { open: vi.fn(), openTabById: vi.fn() },
          metadataCache: { getFirstLinkpathDest: vi.fn() },
          vault: { readBinary: vi.fn() },
        },
        plugin: {
          settings: { unsplashAccessKey: 'test-key' },
        },
        getCurrentCardLayoutSettings: vi.fn().mockReturnValue({ ratioId: '3:4' }),
        getCurrentDocContent: vi.fn().mockReturnValue('# 标题\n这是一段正文。'),
      };

      showCardMediaPickerModal({
        view: mockView,
        initialTab: 'unsplash',
        onSelect: vi.fn(),
      });

      const modal = globalThis.__obsidianModalRegistry[globalThis.__obsidianModalRegistry.length - 1];
      const contentEl = modal.contentEl;
      const tabs = Array.from(contentEl.querySelectorAll('.card-media-picker-tab-btn'));

      const unsplashPane = contentEl.querySelector('.card-media-picker-pane--unsplash');
      const notePane = contentEl.querySelector('.card-media-picker-pane--note');
      expect(unsplashPane?.classList.contains('is-hidden')).toBe(false);
      expect(notePane?.classList.contains('is-hidden')).toBe(true);

      // 输入一个自定义关键词
      const input = unsplashPane?.querySelector('.card-media-picker-search-input');
      if (input) input.value = '测试保留搜索词';

      // 切换到笔记与本地（tabs[0]）
      tabs[0].dispatchEvent(new MouseEvent('click'));
      expect(unsplashPane?.classList.contains('is-hidden')).toBe(true);
      expect(notePane?.classList.contains('is-hidden')).toBe(false);

      // 切回 Unsplash（tabs[2]）
      tabs[2].dispatchEvent(new MouseEvent('click'));
      expect(unsplashPane?.classList.contains('is-hidden')).toBe(false);
      expect(notePane?.classList.contains('is-hidden')).toBe(true);
      // 输入框内容原样保留，没有被清空重载
      expect(unsplashPane?.querySelector('.card-media-picker-search-input')?.value).toBe('测试保留搜索词');
    });
  });

  describe('renderUnsplashMediaPickerTab 交互', () => {
    it('在未配置 Unsplash Key 时展示配置引导卡片与随机降级入口', () => {
      const container = applyExtensions(document.createElement('div'));
      const mockView = {
        plugin: {
          settings: {
            unsplashAccessKey: '',
          },
        },
      };

      const onOpenSettings = vi.fn();
      const onSelect = vi.fn();

      renderUnsplashMediaPickerTab({
        container,
        view: mockView,
        ratioId: '3:4',
        onSelect,
        onOpenSettings,
      });

      const promptCard = container.querySelector('.card-media-picker-empty');
      expect(promptCard).not.toBeNull();
      expect(promptCard.textContent).toContain('尚未配置 Unsplash Access Key');

      const settingsBtn = promptCard.querySelector('button:not(.mod-cta)');
      expect(settingsBtn?.textContent).toBe('前往设置配置 Key');
      settingsBtn.dispatchEvent(new MouseEvent('click'));
      expect(onOpenSettings).toHaveBeenCalled();
    });

    it('在已配置 Key 时展示搜索框、推荐标签并可发起检索', async () => {
      const container = applyExtensions(document.createElement('div'));
      const mockView = {
        plugin: {
          settings: {
            unsplashAccessKey: 'valid-api-key',
          },
        },
      };

      renderUnsplashMediaPickerTab({
        container,
        view: mockView,
        ratioId: '3:4',
        onSelect: vi.fn(),
        onOpenSettings: vi.fn(),
      });

      const searchInput = container.querySelector('.card-media-picker-search-input');
      expect(searchInput).not.toBeNull();

      const chips = container.querySelectorAll('.card-media-picker-chip');
      expect(chips.length).toBeGreaterThan(0);

      // 点击热门标签芯片，应将关键词同步到输入框中
      const firstChip = chips[0];
      firstChip.dispatchEvent(new MouseEvent('click'));
      expect(searchInput.value).toBe(firstChip.textContent);
    });

    it('命中缓存时无需再次发起网络请求，点击换一批可穿透缓存刷新', async () => {
      clearUnsplashCache();
      const container = applyExtensions(document.createElement('div'));
      const mockFetch = vi.spyOn(await import('../services/card-cover-source.js'), 'fetchUnsplashPhotos');
      mockFetch.mockResolvedValue({
        total: 1,
        totalPages: 1,
        results: [
          {
            id: 'photo-cached-1',
            thumbUrl: 'https://images.unsplash.com/thumb-c1',
            regularUrl: 'https://images.unsplash.com/regular-c1',
            rawUrl: 'https://images.unsplash.com/raw-c1',
            authorName: '张三',
            authorUsername: '',
            authorLink: '',
            altDescription: '',
            downloadLocation: '',
          },
        ],
      });

      const mockView = {
        plugin: { settings: { unsplashAccessKey: 'valid-api-key' } },
      };

      renderUnsplashMediaPickerTab({
        container,
        view: mockView,
        ratioId: '3:4',
        onSelect: vi.fn(),
        onOpenSettings: vi.fn(),
      });

      // 等待初始异步加载完成
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // 重新对同一关键词发起搜索（此时应命中缓存）
      const searchBtn = container.querySelector('.card-media-picker-search-btn');
      searchBtn?.dispatchEvent(new MouseEvent('click'));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // 点击「换一批」应穿透缓存重新发起请求
      const refreshBtn = container.querySelector('.card-media-picker-refresh-btn');
      expect(refreshBtn).not.toBeNull();
      refreshBtn?.dispatchEvent(new MouseEvent('click'));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe('renderNoteMediaPickerTab 交互', () => {
    it('能够提取并平铺当前笔记中的图片', () => {
      const container = applyExtensions(document.createElement('div'));
      const markdown = `
# 测试笔记
![[photo1.jpg]]
![配图](https://example.com/banner.png)
      `;

      const mockView = {
        app: {
          metadataCache: {
            getFirstLinkpathDest: vi.fn(),
          },
          vault: {
            readBinary: vi.fn(),
          },
        },
        getCurrentDocContent: vi.fn().mockReturnValue(markdown),
      };

      renderNoteMediaPickerTab({
        container,
        view: mockView,
        onSelect: vi.fn(),
      });

      const noteItems = container.querySelectorAll('.card-media-picker-item');
      expect(noteItems.length).toBe(2);

      const dropzone = container.querySelector('.card-media-picker-dropzone');
      expect(dropzone).not.toBeNull();
      expect(dropzone.textContent).toContain('拖拽本地图片至此处，或点击浏览文件');
      expect(dropzone.querySelector('.card-media-picker-dropzone-btn')?.textContent).toBe('浏览文件');

      // 回归保护：隐式 file input 必须显式通过 hidden 属性与 display:none 隐藏，不可裸露
      const fileInput = container.querySelector('input[type="file"]');
      expect(fileInput).not.toBeNull();
      expect(fileInput?.getAttribute('hidden')).toBe('true');
      expect(fileInput?.style.display).toBe('none');
      expect(fileInput?.className).toContain('card-media-picker-file-input');
    });

    it('能够优先从 cardPreviewPendingInput 中读取当前活跃 Markdown 正文', () => {
      const container = applyExtensions(document.createElement('div'));
      const mockView = {
        app: {
          metadataCache: {
            getFirstLinkpathDest: vi.fn(),
          },
          vault: {
            readBinary: vi.fn(),
          },
        },
        cardPreviewPendingInput: {
          markdown: '# 实时待预览笔记\n![[gallery.png]]\n<img src="https://example.com/cover.png">',
          sourcePath: 'Notes/Daily.md',
        },
      };

      renderNoteMediaPickerTab({
        container,
        view: mockView,
        onSelect: vi.fn(),
      });

      const noteItems = container.querySelectorAll('.card-media-picker-item');
      expect(noteItems.length).toBe(2);
    });

    it('点击笔记中的本地图片时能够读取二进制并触发 onSelect 回调', async () => {
      const container = applyExtensions(document.createElement('div'));
      const fakeBinary = new Uint8Array([137, 80, 78, 71]).buffer;
      const fakeFile = { path: 'attachments/diagram.png', extension: 'png' };

      const mockView = {
        app: {
          metadataCache: {
            getFirstLinkpathDest: vi.fn().mockReturnValue(fakeFile),
          },
          vault: {
            readBinary: vi.fn().mockResolvedValue(fakeBinary),
          },
        },
        lastResolvedMarkdown: '![流程架构](attachments/diagram.png)',
        lastResolvedSourcePath: 'Posts/Tech.md',
      };

      const onSelect = vi.fn();
      renderNoteMediaPickerTab({
        container,
        view: mockView,
        onSelect,
      });

      const noteItems = container.querySelectorAll('.card-media-picker-item');
      expect(noteItems.length).toBe(1);

      // 触发点击项
      await noteItems[0].dispatchEvent(new MouseEvent('click'));
      // 等待微任务加载完成
      await Promise.resolve();
      await Promise.resolve();

      expect(onSelect).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'note',
          dataUrl: expect.stringContaining('data:image/png;base64,'),
        })
      );
    });

    it('能够正确解析笔记中的相对路径图片 (../assets/img.png) 并展示与选择', async () => {
      const container = applyExtensions(document.createElement('div'));
      const fakeBinary = new Uint8Array([255, 216, 255, 224]).buffer;
      const fakeFile = { path: 'Notes/assets/banner.jpg', extension: 'jpg' };

      const mockView = {
        app: {
          metadataCache: {
            getFirstLinkpathDest: vi.fn().mockReturnValue(null),
          },
          vault: {
            getAbstractFileByPath: vi.fn((p) => (p === 'Notes/assets/banner.jpg' ? fakeFile : null)),
            readBinary: vi.fn().mockResolvedValue(fakeBinary),
            getResourcePath: vi.fn().mockReturnValue('app://obsidian.md/Notes/assets/banner.jpg'),
          },
        },
        lastResolvedMarkdown: '![父级相对配图](../assets/banner.jpg)',
        lastResolvedSourcePath: 'Notes/SubFolder/Article.md',
      };

      const onSelect = vi.fn();
      renderNoteMediaPickerTab({
        container,
        view: mockView,
        onSelect,
      });

      const noteItems = container.querySelectorAll('.card-media-picker-item');
      expect(noteItems.length).toBe(1);

      await noteItems[0].dispatchEvent(new MouseEvent('click'));
      await Promise.resolve();
      await Promise.resolve();

      expect(onSelect).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'note',
          dataUrl: expect.stringContaining('data:image/jpeg;base64,'),
        })
      );
    });

    it('点击笔记中的图床网络图片时能够下载为 Base64 并触发 onSelect 回调', async () => {
      const container = applyExtensions(document.createElement('div'));
      const fakeBinary = new Uint8Array([137, 80, 78, 71]).buffer;

      // Mock obsidian.requestUrl for downloadAsBase64
      const origObsidianReq = obsidian.requestUrl;
      obsidian.requestUrl = vi.fn().mockResolvedValue({
        status: 200,
        headers: { 'content-type': 'image/png' },
        arrayBuffer: fakeBinary,
      });

      try {
        const mockView = {
          app: {
            metadataCache: { getFirstLinkpathDest: vi.fn() },
            vault: { readBinary: vi.fn() },
          },
          lastResolvedMarkdown: '![CDN图床](https://cdn.example.com/images/hero.png)',
          lastResolvedSourcePath: 'Notes/Article.md',
        };

        const onSelect = vi.fn();
        renderNoteMediaPickerTab({
          container,
          view: mockView,
          onSelect,
        });

        const noteItems = container.querySelectorAll('.card-media-picker-item');
        expect(noteItems.length).toBe(1);

        await noteItems[0].dispatchEvent(new MouseEvent('click'));
        await Promise.resolve();
        await Promise.resolve();

        expect(onSelect).toHaveBeenCalledWith(
          expect.objectContaining({
            source: 'note',
            dataUrl: expect.stringContaining('data:image/png;base64,'),
          })
        );
      } finally {
        obsidian.requestUrl = origObsidianReq;
      }
    });

    it('笔记中无图片时展示提示占位', () => {
      const container = applyExtensions(document.createElement('div'));
      const mockView = {
        app: {},
        getCurrentDocContent: vi.fn().mockReturnValue('纯文本，没有插图。'),
      };

      renderNoteMediaPickerTab({
        container,
        view: mockView,
        onSelect: vi.fn(),
      });

      const emptyEl = container.querySelector('.card-media-picker-empty');
      expect(emptyEl).not.toBeNull();
      expect(emptyEl.textContent).toContain('当前笔记暂无插图');
    });
  });

  describe('renderAiMediaPickerTab 交互', () => {
    it('渲染 AI 封面风格卡片并支持选择与提示词响应', () => {
      const container = applyExtensions(document.createElement('div'));
      const mockView = {
        plugin: {
          settings: {
            ai: {
              providers: [
                {
                  id: 'p-1',
                  name: 'OpenAI 图像服务',
                  enabled: true,
                  apiKey: 'sk-123',
                  supportsImage: true,
                  imageModel: 'dall-e-3',
                },
              ],
              defaultImageProviderId: 'p-1',
            },
          },
        },
        getCurrentCardCoverFields: vi.fn().mockReturnValue({}),
        getActiveFileTitle: vi.fn().mockReturnValue('深度思考与写作'),
        getActiveDocExcerpt: vi.fn().mockReturnValue('这是一篇探讨深度写作方法的文章。'),
      };

      renderAiMediaPickerTab({
        container,
        view: mockView,
        ratioId: '3:4',
        onSelect: vi.fn(),
        onOpenSettings: vi.fn(),
      });

      const styleCards = container.querySelectorAll('.card-media-picker-ai-card');
      expect(styleCards.length).toBeGreaterThan(0);

      const textarea = container.querySelector('.card-media-picker-prompt-textarea');
      expect(textarea).not.toBeNull();
      expect(textarea.value.length).toBeGreaterThan(0);
      expect(textarea.value).toContain('深度思考与写作');

      // 切换风格卡片
      const secondCard = styleCards[1];
      secondCard.dispatchEvent(new MouseEvent('click'));
      expect(secondCard.classList.contains('is-selected')).toBe(true);

      const generateBtn = container.querySelector('.mod-cta');
      expect(generateBtn?.textContent).toBe('开始生成封面');
    });

    it('打开弹窗时正确回显 session 中已保存的 coverImageStyle 与 coverPrompt', () => {
      const container = applyExtensions(document.createElement('div'));
      const mockSession = {
        getCoverFields: vi.fn().mockReturnValue({
          coverImageStyle: 'cyberpunk-tech',
          coverPrompt: '用户之前自定义保存的提示词内容',
          title: '已存文章标题',
        }),
      };
      const mockView = {
        plugin: {
          settings: {
            ai: {
              providers: [
                {
                  id: 'p-1',
                  name: 'OpenAI 图像服务',
                  enabled: true,
                  apiKey: 'sk-123',
                  supportsImage: true,
                  imageModel: 'dall-e-3',
                },
              ],
              defaultImageProviderId: 'p-1',
            },
          },
        },
        getCardSettingsSession: vi.fn().mockReturnValue(mockSession),
      };

      renderAiMediaPickerTab({
        container,
        view: mockView,
        ratioId: '3:4',
        onSelect: vi.fn(),
      });

      const techCard = container.querySelector('.card-media-picker-ai-card.is-selected');
      expect(techCard?.textContent).toContain('未来科技');

      const textarea = container.querySelector('.card-media-picker-prompt-textarea');
      expect(textarea?.value).toBe('用户之前自定义保存的提示词内容');
    });

    it('点击开始生成封面时透传正确的提示词与比例并调用生图服务', async () => {
      const container = applyExtensions(document.createElement('div'));
      const mockView = {
        plugin: {
          settings: {
            ai: {
              providers: [
                {
                  id: 'p-1',
                  name: '测试提供商',
                  baseUrl: 'https://api.openai.com/v1',
                  apiKey: 'sk-123',
                  supportsImage: true,
                  imageModel: 'dall-e-3',
                },
              ],
              defaultImageProviderId: 'p-1',
            },
          },
        },
        getCurrentCardCoverFields: vi.fn().mockReturnValue({}),
        getActiveFileTitle: vi.fn().mockReturnValue('测试笔记标题'),
        getActiveDocExcerpt: vi.fn().mockReturnValue('测试笔记摘要'),
      };

      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 200,
        json: {
          data: [{ b64_json: 'aW1n' }],
        },
      });

      renderAiMediaPickerTab({
        container,
        view: mockView,
        ratioId: '3:5',
        onSelect: vi.fn(),
        onOpenSettings: vi.fn(),
      });

      // 提取输入框内容
      const textarea = container.querySelector('.card-media-picker-prompt-textarea');
      expect(textarea.value).toContain('测试笔记标题');

      // 替身覆盖 requestUrl
      const originalRequestUrl = obsidian.requestUrl;
      obsidian.requestUrl = mockRequestUrl;

      try {
        const generateBtn = container.querySelector('.mod-cta');
        await generateBtn.dispatchEvent(new MouseEvent('click'));

        // 等待微任务
        await new Promise((r) => setTimeout(r, 50));

        expect(mockRequestUrl).toHaveBeenCalled();
        const callArgs = mockRequestUrl.mock.calls[0][0];
        const bodyObj = JSON.parse(callArgs.body);
        expect(bodyObj.prompt).toBeDefined();
        expect(bodyObj.prompt.length).toBeGreaterThan(0);
        expect(bodyObj.prompt).toContain('测试笔记标题');
        expect(bodyObj.size).toBe('1792x1024');
      } finally {
        obsidian.requestUrl = originalRequestUrl;
      }
    });

    it('全屏版式 (mixed / full-bleed) 下点击开始生成封面时按整卡竖版比例请求尺寸', async () => {
      const container = applyExtensions(document.createElement('div'));
      const mockSession = {
        getCoverFields: vi.fn().mockReturnValue({ coverMode: 'mixed' }),
        getLayoutSettings: vi.fn().mockReturnValue({ themeId: 'simple-white', ratioId: '3:5' }),
      };
      const mockView = {
        plugin: {
          settings: {
            ai: {
              providers: [
                {
                  id: 'p-1',
                  name: '测试提供商',
                  baseUrl: 'https://api.openai.com/v1',
                  apiKey: 'sk-123',
                  supportsImage: true,
                  imageModel: 'dall-e-3',
                },
              ],
              defaultImageProviderId: 'p-1',
            },
          },
        },
        getCardSettingsSession: vi.fn().mockReturnValue(mockSession),
        getActiveFileTitle: vi.fn().mockReturnValue('全屏封面测试'),
        getActiveDocExcerpt: vi.fn().mockReturnValue('全屏封面摘要'),
      };

      const mockRequestUrl = vi.fn().mockResolvedValue({
        status: 200,
        json: {
          data: [{ b64_json: 'aW1n' }],
        },
      });

      renderAiMediaPickerTab({
        container,
        view: mockView,
        ratioId: '3:5',
        onSelect: vi.fn(),
        onOpenSettings: vi.fn(),
      });

      const originalRequestUrl = obsidian.requestUrl;
      obsidian.requestUrl = mockRequestUrl;

      try {
        const generateBtn = container.querySelector('.mod-cta');
        await generateBtn.dispatchEvent(new MouseEvent('click'));
        await new Promise((r) => setTimeout(r, 50));

        expect(mockRequestUrl).toHaveBeenCalled();
        const bodyObj = JSON.parse(mockRequestUrl.mock.calls[0][0].body);
        expect(bodyObj.size).toBe('1024x1792');
      } finally {
        obsidian.requestUrl = originalRequestUrl;
      }
    });

    it('支持在 AI 生图弹窗内直接切换「融入主题 / 全屏意境 / 纯海报」版式，联动更新标题提示词与竖版海报尺寸', () => {
      const container = applyExtensions(document.createElement('div'));
      const applyFieldSpy = vi.fn();
      const mockSession = {
        getCoverFields: vi.fn().mockReturnValue({ coverMode: 'adaptive', title: '高效笔记法则' }),
        getLayoutSettings: vi.fn().mockReturnValue({ themeId: 'simple-white', ratioId: '3:4' }),
      };
      const mockView = {
        plugin: {
          settings: {
            ai: {
              providers: [
                {
                  id: 'p-1',
                  name: '测试提供商',
                  baseUrl: 'https://api.openai.com/v1',
                  apiKey: 'sk-123',
                  supportsImage: true,
                  imageModel: 'flux',
                },
              ],
              defaultImageProviderId: 'p-1',
            },
          },
        },
        getCardSettingsSession: vi.fn().mockReturnValue(mockSession),
        applyCardCoverField: applyFieldSpy,
        getActiveFileTitle: vi.fn().mockReturnValue('高效笔记法则'),
      };

      renderAiMediaPickerTab({
        container,
        view: mockView,
        ratioId: '3:4',
        onSelect: vi.fn(),
      });

      const modeBtns = container.querySelectorAll('.card-media-picker-mode-btn');
      expect(modeBtns.length).toBe(3);

      const posterBtn = container.querySelector('.card-media-picker-mode-btn[data-cover-mode="full-bleed"]');
      expect(posterBtn).not.toBeNull();
      posterBtn.dispatchEvent(new MouseEvent('click'));

      expect(posterBtn.classList.contains('is-active')).toBe(true);
      expect(applyFieldSpy).toHaveBeenCalledWith('coverMode', 'full-bleed');

      const extractBtnText = container.querySelector('.card-media-picker-ai-extract-text');
      expect(extractBtnText?.textContent).toBe('AI 提炼标题');

      const textarea = container.querySelector('.card-media-picker-prompt-textarea');
      expect(textarea.value).toContain('主标题：“高效笔记法则”');
      expect(textarea.value).not.toContain('画面无文字');
    });

    it('未配置任何 AI 生图 Provider 时展示引导配置提示', () => {
      const container = applyExtensions(document.createElement('div'));
      const mockView = {
        plugin: {
          settings: {
            ai: {
              providers: [],
            },
          },
        },
      };

      const onOpenSettings = vi.fn();
      renderAiMediaPickerTab({
        container,
        view: mockView,
        ratioId: '3:4',
        onSelect: vi.fn(),
        onOpenSettings,
      });

      const emptyCard = container.querySelector('.card-media-picker-empty');
      expect(emptyCard).not.toBeNull();
      expect(emptyCard.textContent).toContain('尚未配置可用的 AI 生图服务商');

      const configBtn = emptyCard.querySelector('.mod-cta');
      configBtn.dispatchEvent(new MouseEvent('click'));
      expect(onOpenSettings).toHaveBeenCalled();
    });

    it('自定义风格提示词展示柔和变量提示，且支持点击插入变量', () => {
      const container = applyExtensions(document.createElement('div'));
      const mockView = {
        plugin: {
          settings: {
            ai: {
              imageProviderId: 'p1',
              providers: [
                {
                  id: 'p1',
                  name: 'Test Image Provider',
                  model: 'gpt-image-1',
                  imageModel: 'gpt-image-1',
                  baseUrl: 'https://api.openai.com/v1',
                  apiKey: 'sk-test',
                  supportsImage: true,
                },
              ],
            },
          },
        },
        getActiveFileTitle: () => '文章标题',
      };

      renderAiMediaPickerTab({
        container,
        view: mockView,
        ratioId: '3:4',
        onSelect: vi.fn(),
      });

      const cards = Array.from(container.querySelectorAll('.card-media-picker-ai-card'));
      const customCard = cards.find((c) => c.textContent?.includes('自定义'));
      expect(customCard).toBeDefined();

      const hintBox = container.querySelector('.card-media-picker-hint');
      expect(hintBox).not.toBeNull();
      expect(hintBox?.classList.contains('is-hidden')).toBe(true);

      // 切换至自定义风格
      customCard.dispatchEvent(new MouseEvent('click'));
      expect(hintBox?.classList.contains('is-hidden')).toBe(false);
      expect(hintBox?.textContent).toContain('支持变量：');
      expect(hintBox?.textContent).toContain('{topic}');
      expect(hintBox?.textContent).toContain('{title}');
      expect(hintBox?.textContent).toContain('{excerpt}');

      // 测试点击变量插入
      const textarea = container.querySelector('.card-media-picker-prompt-textarea');
      const varTopic = hintBox?.querySelector('.card-media-picker-hint-var');
      expect(varTopic?.textContent).toBe('{topic}');

      textarea.value = '视觉主体: ';
      varTopic.dispatchEvent(new MouseEvent('click'));
      expect(textarea.value).toBe('视觉主体: {topic}');
    });

    it('未配置文本模型时，AI 提炼观点按钮依然可见且点击后弹出配置指引 Notice', () => {
      const container = applyExtensions(document.createElement('div'));
      const mockView = {
        plugin: {
          settings: {
            ai: {
              imageProviderId: 'p1',
              providers: [
                {
                  id: 'p1',
                  name: 'Image Only Provider',
                  model: 'gpt-image-1',
                  imageModel: 'gpt-image-1',
                  baseUrl: 'https://api.openai.com/v1',
                  apiKey: 'sk-test',
                  supportsImage: true,
                  supportsText: false,
                },
              ],
            },
          },
        },
        getActiveFileTitle: () => '文章标题',
      };

      renderAiMediaPickerTab({
        container,
        view: mockView,
        ratioId: '3:4',
        onSelect: vi.fn(),
      });

      const extractBtn = container.querySelector('.card-media-picker-ai-extract-btn');
      expect(extractBtn).not.toBeNull();
      expect(extractBtn?.classList.contains('is-unconfigured')).toBe(true);

      globalThis.__obsidianNoticeRegistry = [];
      extractBtn?.dispatchEvent(new MouseEvent('click'));
      expect(globalThis.__obsidianNoticeRegistry.at(-1)?.message).toContain('请先在「插件设置 - AI 服务商」中配置并启用文本模型');
    });
  });

  describe('侧边栏封面选图入口与 Tab 智能路由', () => {
    it('点击「+ 添加封面配图」时默认打开「笔记与本地」Tab', () => {
      let currentCoverFields = { coverMode: 'none' };
      const mockView = {
        app: {
          setting: { open: vi.fn(), openTabById: vi.fn() },
        },
        plugin: {
          settings: {
            unsplashAccessKey: 'test-key',
            ai: { providers: [] },
          },
        },
        createSection: vi.fn((_parent, _title, callback) => {
          const sectionEl = applyExtensions(document.createElement('div'));
          callback(sectionEl);
          return sectionEl;
        }),
        getCardSettingsSession: () => ({
          getCoverFields: () => currentCoverFields,
        }),
        applyCardCoverField: vi.fn(),
        applyCardLayoutSetting: vi.fn(),
      };

      const coverSection = applyExtensions(document.createElement('div'));
      const refs = {};
      buildCardCoverSettingsSubpanel(mockView, coverSection, refs);

      expect(refs.coverAddImageBtn).toBeDefined();

      // 点击添加封面配图按钮
      refs.coverAddImageBtn.dispatchEvent(new MouseEvent('click'));

      const modal = globalThis.__obsidianModalRegistry[globalThis.__obsidianModalRegistry.length - 1];
      expect(modal).toBeDefined();

      const contentEl = modal.contentEl;
      const notePane = contentEl.querySelector('.card-media-picker-pane--note');
      const unsplashPane = contentEl.querySelector('.card-media-picker-pane--unsplash');
      expect(notePane?.classList.contains('is-hidden')).toBe(false);
      expect(unsplashPane?.classList.contains('is-hidden')).toBe(true);
    });

    it('点击「更换」配图时根据当前图片来源智能路由 Tab', () => {
      let currentSource = 'ai';
      const mockView = {
        app: {
          setting: { open: vi.fn(), openTabById: vi.fn() },
        },
        plugin: {
          settings: {
            unsplashAccessKey: 'test-key',
            ai: { providers: [] },
          },
        },
        createSection: vi.fn((_parent, _title, callback) => {
          const sectionEl = applyExtensions(document.createElement('div'));
          callback(sectionEl);
          return sectionEl;
        }),
        getCardSettingsSession: () => ({
          getCoverFields: () => ({
            coverMode: 'adaptive',
            coverImage: 'data:image/png;base64,123',
            coverImageSource: currentSource,
          }),
        }),
        applyCardCoverField: vi.fn(),
        applyCardLayoutSetting: vi.fn(),
      };

      const coverSection = applyExtensions(document.createElement('div'));
      const refs = {};
      buildCardCoverSettingsSubpanel(mockView, coverSection, refs);

      const changeBtn = refs.coverImagePreviewWrap.querySelector('.icard-settings-cover-btn');
      expect(changeBtn).toBeDefined();

      // 1. 当前来源为 'ai'，更换时打开 'ai'
      changeBtn.dispatchEvent(new MouseEvent('click'));
      let modal = globalThis.__obsidianModalRegistry[globalThis.__obsidianModalRegistry.length - 1];
      let aiPane = modal.contentEl.querySelector('.card-media-picker-pane--ai');
      let notePane = modal.contentEl.querySelector('.card-media-picker-pane--note');
      expect(aiPane?.classList.contains('is-hidden')).toBe(false);
      expect(notePane?.classList.contains('is-hidden')).toBe(true);

      // 2. 当前来源为 'unsplash'，更换时打开 'unsplash'
      currentSource = 'unsplash';
      changeBtn.dispatchEvent(new MouseEvent('click'));
      modal = globalThis.__obsidianModalRegistry[globalThis.__obsidianModalRegistry.length - 1];
      let unsplashPane = modal.contentEl.querySelector('.card-media-picker-pane--unsplash');
      expect(unsplashPane?.classList.contains('is-hidden')).toBe(false);
    });
  });
});
