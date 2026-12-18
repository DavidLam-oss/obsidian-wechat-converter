import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as appleStyleViewShared from '../views/apple-style-view-shared.js';
import { showCustomThemeModal, buildCustomThemeSampleHtml } from '../views/converter/custom-theme-modal.js';
import * as clipboardModule from '../views/shared/clipboard.js';
import * as aiGeneratorModule from '../services/ai-theme-generator.js';

function findByClass(root, className) {
  if (!root) return null;
  if (root.classList?.has?.(className)) return root;
  for (const child of root.children || []) {
    const match = findByClass(child, className);
    if (match) return match;
  }
  return null;
}

function findByText(root, text) {
  if (!root) return null;
  if (root.textContent === text) return root;
  for (const child of root.children || []) {
    const match = findByText(child, text);
    if (match) return match;
  }
  return null;
}

describe('Custom Theme Modal View', () => {
  let mockApp;
  let mockPlugin;
  let modalInstance;

  beforeEach(() => {
    vi.restoreAllMocks();

    const createMockElement = (tag, options = {}) => {
      const children = [];
      const classList = new Set();
      if (options.cls) {
        options.cls.split(' ').filter(Boolean).forEach((c) => classList.add(c));
      }

      const el = {
        tagName: tag.toUpperCase(),
        className: options.cls || '',
        textContent: options.text || '',
        value: options.value || '',
        placeholder: options.placeholder || '',
        disabled: false,
        title: '',
        children,
        classList,
        style: {},
        addClass(cls) {
          cls.split(' ').filter(Boolean).forEach((c) => classList.add(c));
          this.className = Array.from(classList).join(' ');
        },
        removeClass(cls) {
          cls.split(' ').filter(Boolean).forEach((c) => classList.delete(c));
          this.className = Array.from(classList).join(' ');
        },
        hasClass(cls) {
          return classList.has(cls);
        },
        setText(text) {
          this.textContent = String(text);
        },
        setCssStyles(styles) {
          Object.assign(this.style, styles);
        },
        empty() {
          children.length = 0;
        },
        createDiv(opts = {}) {
          const div = createMockElement('div', opts);
          children.push(div);
          return div;
        },
        createEl(tagName, opts = {}) {
          const child = createMockElement(tagName, opts);
          children.push(child);
          return child;
        },
        addEventListener(event, handler) {
          this[`on${event}`] = handler;
        },
        setAttribute(name, val) {
          this[name] = val;
        },
        focus() {},
      };
      return el;
    };

    const modalEl = createMockElement('div', { cls: 'modal' });
    const contentEl = createMockElement('div', { cls: 'modal-content' });

    mockApp = {};
    modalInstance = Object.assign(appleStyleViewShared.createObsidianModal(mockApp), {
      modalEl,
      contentEl,
      open: vi.fn(),
      close: vi.fn(),
    });

    vi.spyOn(appleStyleViewShared, 'createObsidianModal').mockReturnValue(modalInstance);

    mockPlugin = {
      settings: {
        customThemes: [],
        theme: 'github',
        ai: {
          providers: [
            {
              id: 'p1',
              kind: 'openai-compatible',
              enabled: true,
              baseUrl: 'https://api.openai.com/v1',
              apiKey: 'sk-test',
              supportsText: true,
              textModel: 'gpt-4o',
            },
          ],
        },
      },
      saveSettings: vi.fn().mockResolvedValue(undefined),
    };
  });

  it('should initialize modal and render header with tabs', () => {
    showCustomThemeModal({ app: mockApp, plugin: mockPlugin });
    expect(modalInstance.open).toHaveBeenCalledTimes(1);

    const titleEl = modalInstance.contentEl.children[0].children[0];
    expect(titleEl.textContent).toBe('自定义排版主题');
  });

  it('should render import tab with inspiration pills and copy prompt functionality', async () => {
    const copySpy = vi.spyOn(clipboardModule, 'writeClipboardText').mockResolvedValue(true);

    showCustomThemeModal({ app: mockApp, plugin: mockPlugin });

    // Header -> tabsContainer -> [listTabBtn, importTabBtn]
    const header = modalInstance.contentEl.children[0];
    const tabsContainer = header.children[1];
    const importTabBtn = tabsContainer.children[1];

    // Click Import Tab
    importTabBtn.onclick();

    // Body container
    const body = modalInstance.contentEl.children[1];
    const step1 = body.children[0];

    // Check requirement textarea
    const reqTextarea = step1.children[1];
    expect(reqTextarea.placeholder).toContain('偏暖的秋日森林系');

    // Check inspiration pills
    const pillsRow = step1.children[2];
    expect(pillsRow.children.length).toBeGreaterThanOrEqual(5);

    // Click first pill (🍂 秋日森系)
    const firstPillBtn = pillsRow.children[1];
    firstPillBtn.onclick();
    expect(reqTextarea.value).toContain('秋日森林系');

    // Test Copy Prompt Button
    const btnRow = step1.children[3];
    const copyPromptBtn = btnRow.children[1];
    await copyPromptBtn.onclick();

    expect(copySpy).toHaveBeenCalledTimes(1);
    const copiedText = copySpy.mock.calls[0][0];
    expect(copiedText).toContain('秋日森林系');
    expect(copiedText).toContain('schemaVersion');
  });

  it('should support in-app AI direct generation when AI is configured', async () => {
    const mockTheme = {
      schemaVersion: /** @type {const} */ (1),
      id: 'custom-autumn-forest',
      name: '秋日森林',
      headingStyle: 'badge',
      colors: {
        accent: '#d97706',
      },
    };

    vi.spyOn(aiGeneratorModule, 'generateCustomThemeWithAi').mockResolvedValue({
      success: true,
      token: mockTheme,
      json: JSON.stringify(mockTheme, null, 2),
    });

    showCustomThemeModal({ app: mockApp, plugin: mockPlugin });

    const header = modalInstance.contentEl.children[0];
    const tabsContainer = header.children[1];
    const importTabBtn = tabsContainer.children[1];
    importTabBtn.onclick();

    const body = modalInstance.contentEl.children[1];
    const step1 = body.children[0];
    const reqTextarea = step1.children[1];
    reqTextarea.value = '想要秋日温暖系';

    const btnRow = step1.children[3];
    const aiGenBtn = btnRow.children[0];

    await aiGenBtn.onclick();

    // Step 2 textarea should be populated with generated JSON
    const step2 = body.children[1];
    const textarea = findByClass(step2, 'custom-theme-json-textarea');
    expect(textarea.value).toContain('"name": "秋日森林"');

    // Preview card should be updated
    const previewCard = step2.children[1];
    expect(previewCard.hasClass('is-hidden')).toBe(false);

    // Refine button & CSS quick editor should become visible
    const aiRefineBtn = btnRow.children[2];
    expect(aiRefineBtn.hasClass('is-hidden')).toBe(false);
    const cssPanel = findByClass(step2, 'custom-theme-css-panel');
    expect(cssPanel.hasClass('is-hidden')).toBe(false);

    // Editing CSS textarea should sync back into JSON textarea (including recovery after half-typed CSS)
    const cssTextarea = cssPanel.children[1];
    cssTextarea.value = 'h2 { color: #16a34a;';
    cssTextarea.oninput();
    cssTextarea.value = 'h2 { color: #16a34a; }';
    cssTextarea.oninput();
    expect(textarea.value).toContain('#16a34a');

    // Clicking refine button should pass currentTheme + refineInstruction
    const refineSpy = vi.spyOn(aiGeneratorModule, 'generateCustomThemeWithAi').mockResolvedValue({
      success: true,
      token: {
        ...mockTheme,
        css: 'h2 { border-bottom: 1px solid #d97706; }',
      },
      json: JSON.stringify({
        ...mockTheme,
        css: 'h2 { border-bottom: 1px solid #d97706; }',
      }, null, 2),
    });
    reqTextarea.value = '改成细下划线';
    await aiRefineBtn.onclick();
    expect(refineSpy).toHaveBeenCalledWith(expect.objectContaining({
      refineInstruction: '改成细下划线',
      currentTheme: expect.objectContaining({ id: 'custom-autumn-forest' }),
    }));
    expect(cssTextarea.value).toContain('border-bottom: 1px solid #d97706');
  });

  it('should render saved theme cards without technical ID or default heading label', () => {
    mockPlugin.settings.customThemes = [
      {
        schemaVersion: /** @type {const} */ (1),
        id: 'custom-autumn-forest-amber-pine',
        name: '秋林琥珀',
        description: '以琥珀黄与松针绿构建的温润秋日森林系主题',
        headingStyle: 'default',
        colors: {
          accent: '#d97706',
          light: '#fef3c7',
          title: '#78350f',
          border: '#fde68a',
        },
      },
      {
        schemaVersion: /** @type {const} */ (1),
        id: 'custom-modern-capsule',
        name: '胶囊商务',
        description: '胶囊徽标排版',
        headingStyle: 'badge',
        colors: {
          accent: '#2563eb',
        },
      },
    ];

    showCustomThemeModal({ app: mockApp, plugin: mockPlugin });

    const body = modalInstance.contentEl.children[1];
    const listEl = body.children[0];
    expect(listEl.children.length).toBe(2);

    const firstCard = listEl.children[0];
    const allTextFirst = JSON.stringify(firstCard);
    // Should NOT show technical ID or "default"
    expect(allTextFirst).not.toContain('custom-autumn-forest-amber-pine');
    expect(allTextFirst).not.toContain('default');

    const secondCard = listEl.children[1];
    const allTextSecond = JSON.stringify(secondCard);
    expect(allTextSecond).not.toContain('custom-modern-capsule');
    expect(allTextSecond).toContain('标题风格: 胶囊徽标');
  });

  it('should group CSS and JSON into one collapsed advanced section and anchor actions outside the scroll body', () => {
    showCustomThemeModal({ app: mockApp, plugin: mockPlugin });

    const header = modalInstance.contentEl.children[0];
    const body = modalInstance.contentEl.children[1];
    const footer = modalInstance.contentEl.children[2];

    expect(footer.hasClass('is-hidden')).toBe(true);
    expect(body.children.includes(footer)).toBe(false);

    header.children[1].children[1].onclick();

    const advanced = findByClass(body, 'custom-theme-advanced');
    expect(advanced.tagName).toBe('DETAILS');
    expect(Boolean(advanced.open)).toBe(false);
    expect(findByClass(advanced, 'custom-theme-css-panel')).toBeTruthy();
    expect(findByClass(advanced, 'custom-theme-json-textarea')).toBeTruthy();

    expect(footer.hasClass('is-hidden')).toBe(false);
    expect(findByClass(footer, 'custom-theme-ai-actions')).toBeTruthy();

    header.children[1].children[0].onclick();
    expect(footer.hasClass('is-hidden')).toBe(true);
  });

  it('should clearly edit an existing theme in place and force its original ID on save', async () => {
    const originalTheme = {
      schemaVersion: /** @type {const} */ (1),
      id: 'custom-editorial',
      name: '刊物风',
      description: '适合长文',
      colors: {
        accent: '#8C5A3C',
      },
    };
    mockPlugin.settings.customThemes = [originalTheme];
    const onThemeApplied = vi.fn();

    showCustomThemeModal({
      app: mockApp,
      plugin: mockPlugin,
      onThemeApplied,
    });

    const body = modalInstance.contentEl.children[1];
    const footer = modalInstance.contentEl.children[2];
    const editBtn = findByText(body, '调整此主题');

    expect(editBtn).toBeTruthy();
    editBtn.onclick();

    const editBanner = findByClass(body, 'custom-theme-edit-banner');
    expect(findByText(editBanner, '正在调整「刊物风」')).toBeTruthy();
    const saveBtn = findByText(footer, '保存修改并应用');
    expect(saveBtn).toBeTruthy();

    const textarea = findByClass(body, 'custom-theme-json-textarea');
    const editedJson = JSON.parse(textarea.value);
    editedJson.id = 'custom-renamed';
    editedJson.name = '刊物风新版';
    textarea.value = JSON.stringify(editedJson, null, 2);
    await saveBtn.onclick();

    expect(mockPlugin.settings.customThemes).toHaveLength(1);
    expect(mockPlugin.settings.customThemes[0].id).toBe('custom-editorial');
    expect(mockPlugin.settings.customThemes[0].name).toBe('刊物风新版');
    expect(mockPlugin.settings.theme).toBe('custom-editorial');
    expect(onThemeApplied).toHaveBeenCalledWith('custom-editorial');
    expect(footer.hasClass('is-hidden')).toBe(true);
  });

  it('should escape HTML in theme.name when rendering sample preview HTML (XSS protection)', async () => {
    const html = await buildCustomThemeSampleHtml({
      name: '恶意主题 <img src=x onerror=alert(1)>',
      colors: { accent: '#2563EB' },
      css: 'h2 { color: #2563EB; }',
    });

    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

