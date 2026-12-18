/*
## 核心功能

覆盖 svg rasterizer 相关行为的 Vitest 测试用例。

## 输入

接收被测模块、mock 的 Obsidian/jsdom 环境、fixture Markdown/HTML 和断言数据。

## 输出

输出自动化断言结果，保护渲染、同步、设置、安全或 UI 行为不回归。

## 定位

位于 tests/，是回归测试层；测试应描述用户可见或服务契约行为。

## 依赖

关键依赖：Vitest、项目 mock/helper，以及被测的 svg rasterizer 模块。

## 维护规则

- 修改逻辑后同步更新本文件说明书，并检查 tests 的文件夹 README 是否仍准确。
- 保持职责边界清晰，跨层行为优先通过既有服务、视图或测试 helper 协作。
*/

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  getSvgLogicalSize,
  rasterizeSvgToPngDataUrl,
  rasterizeEmbeddedSvgImagesForWechat,
} = require('../services/svg-rasterizer');

describe('SVG Rasterizer', () => {
  beforeEach(() => {
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = vi.fn(() => 'blob:mock');
      static revokeObjectURL = vi.fn();
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('should derive logical size from viewBox when layout size is unavailable', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 240 120');
    const size = getSvgLogicalSize(svg);
    expect(size.logicalWidth).toBe(240);
    expect(size.logicalHeight).toBe(120);
  });

  it('should use the viewBox ratio when SVG width is a percentage', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '100%');
    svg.setAttribute('viewBox', '0 0 240 120');
    expect(getSvgLogicalSize(svg)).toMatchObject({ logicalWidth: 240, logicalHeight: 120 });
  });

  it('should export embedded SVG as PNG while preserving aspect ratio and image attributes', async () => {
    const root = document.createElement('div');
    root.innerHTML = '<img alt="Excalidraw" width="500" src="data:image/svg+xml,%3Csvg%3E">';
    const source = { decode: vi.fn(async () => {}), naturalWidth: 2400, naturalHeight: 1200 };
    vi.stubGlobal('Image', class { constructor() { return source; } });
    const drawImage = vi.fn();
    const canvas = Object.assign(document.createElement('canvas'), { getContext: vi.fn(() => ({ drawImage })) });
    vi.spyOn(canvas, 'toDataURL').mockReturnValue('data:image/png;base64,AA==');
    vi.spyOn(document, 'createElement').mockReturnValue(canvas);

    await rasterizeEmbeddedSvgImagesForWechat(root);

    expect(source.decode).toHaveBeenCalledOnce();
    expect(drawImage).toHaveBeenCalledWith(source, 0, 0, 1920, 960);
    expect(canvas.toDataURL).toHaveBeenCalledWith('image/png');
    expect(root.querySelector('img').getAttribute('src')).toBe('data:image/png;base64,AA==');
    expect(root.querySelector('img').getAttribute('width')).toBe('500');
    expect(root.querySelector('img').getAttribute('alt')).toBe('Excalidraw');
  });

  it('should inline computed styles before rasterization so Mermaid colors are preserved', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 120 80');
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('width', '120');
    rect.setAttribute('height', '80');
    svg.appendChild(rect);

    vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
      const computed = document.createElement('div').style;
      if (el === svg) computed.setProperty('background-color', 'rgb(255, 255, 255)');
      if (el === rect) {
        computed.setProperty('fill', 'rgb(236, 235, 255)');
        computed.setProperty('stroke', 'rgb(139, 124, 246)');
        computed.setProperty('stroke-width', '1px');
      }
      return computed;
    });

    let serialized = '';
    vi.stubGlobal('XMLSerializer', class XMLSerializerMock {
      serializeToString(node) {
        serialized = node.outerHTML;
        return serialized;
      }
    });

    const drawImage = vi.fn();
    const toDataURL = vi.fn(() => 'data:image/png;base64,mock');
    const getContext = vi.fn(() => ({ scale: vi.fn(), drawImage }));
    const createElement = document.createElement.bind(document);
    const canvas = Object.assign(document.createElement('canvas'), { getContext, toDataURL });
    vi.spyOn(document, 'createElement').mockImplementation(tag => tag === 'canvas' ? canvas : createElement(tag));

    class FakeImage {
      /** @type {(() => void) | null} */
      onload = null;
      set src(_value) {
        setTimeout(() => {
          if (typeof this.onload === 'function') this.onload();
        }, 0);
      }
    }
    vi.stubGlobal('Image', FakeImage);

    const result = await rasterizeSvgToPngDataUrl(svg);

    expect(result.dataUrl).toContain('data:image/png;base64,mock');
    expect(serialized).toContain('fill="rgb(236, 235, 255)"');
    expect(serialized).toContain('stroke="rgb(139, 124, 246)"');
    expect(serialized).toContain('stroke-width="1px"');
  });
});
