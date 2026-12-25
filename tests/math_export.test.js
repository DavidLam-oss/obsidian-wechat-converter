/*
## 核心功能

覆盖宿主 CHTML / 旧 SVG 公式识别、截图边界、事务式替换、Bridge assets 与预算门禁。

## 输入

Vitest、jsdom DOM、模拟的截图 / 编码函数和资源预算。

## 输出

公式导出服务的行为回归，不触达真实 Obsidian 宿主或微信 API。

## 定位

位于 tests/，只验证 `services/math-export.js` 与 `services/math-capture.js` 契约。

## 依赖

关键依赖：Vitest、jsdom。

## 维护规则

- 不依赖真实公式排版尺寸；用显式 rect 和注入截图函数覆盖边界。
- 失败用例必须同时断言 DOM 与 assets 没有被部分修改。
*/

import { describe, it, expect, vi } from 'vitest';
import {
  MathExportError,
  assertNoMathContainers,
  containsMathContainers,
  convertMathContainersToBridgeAssets,
  convertMathContainersToDataUrls,
  findMathRoots,
  isChtmlMathContainer,
  prepareMathContainersForCapture,
} from '../services/math-export.js';
import { captureMathInfo } from '../services/math-capture.js';

const PNG_DATA_URL = 'data:image/png;base64,AAAA';

function pngBlob(bytes = [1, 2, 3]) {
  return new Blob([new Uint8Array(bytes)], { type: 'image/png' });
}

function setRect(element, { width = 120, height = 30, left = 10, top = 20 } = {}) {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: left,
      y: top,
      width,
      height,
      left,
      top,
      right: left + width,
      bottom: top + height,
      toJSON: () => ({}),
    }),
  });
}

function makeRoot(html) {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

function chtml(tex, { display = false, style = '', inner = '<mjx-math></mjx-math>' } = {}) {
  return `<mjx-container jax="CHTML"${display ? ' display="true"' : ''} data-owc-math-tex="${tex}" style="${style}">${inner}</mjx-container>`;
}

function dataUrlOptions(extra = {}) {
  return {
    blobToDataUrl: vi.fn(async () => PNG_DATA_URL),
    captureMath: vi.fn(async () => pngBlob()),
    ...extra,
  };
}

describe('math export service', () => {
  it('identifies CHTML variants, legacy SVG wrappers, and ignores nested containers', () => {
    const root = makeRoot([
      chtml('x'),
      '<mjx-container data-owc-math-tex="y"><mjx-math></mjx-math></mjx-container>',
      '<mjx-container jax="SVG" data-owc-math-tex="z"><svg></svg></mjx-container>',
      '<section data-owc-math="inline"><svg></svg></section>',
      '<mjx-container jax="CHTML"><mjx-container jax="CHTML"><mjx-math></mjx-math></mjx-container></mjx-container>',
      '<mjx-container jax="CHTML"><mjx-math></mjx-math><svg></svg></mjx-container>',
    ].join(''));

    expect(findMathRoots(root).map((item) => item.kind)).toEqual([
      'chtml',
      'chtml',
      'svg',
      'svg',
      'chtml',
      'chtml',
    ]);
  });

  it('distinguishes CHTML containers from legacy SVG containers', () => {
    const root = makeRoot([
      '<mjx-container jax="SVG"><svg></svg></mjx-container>',
      '<mjx-container jax="CHTML"><mjx-math></mjx-math></mjx-container>',
      '<mjx-container><mjx-math></mjx-math></mjx-container>',
    ].join(''));
    const containers = root.querySelectorAll('mjx-container');

    expect(isChtmlMathContainer(containers[0])).toBe(false);
    expect(isChtmlMathContainer(containers[1])).toBe(true);
    expect(isChtmlMathContainer(containers[2])).toBe(true);
  });

  it('ignores math-like markup inside code samples', () => {
    expect(containsMathContainers('<pre><mjx-container></mjx-container></pre>')).toBe(false);
    expect(containsMathContainers('<code><span data-owc-math="inline"></span></code>')).toBe(false);
    expect(containsMathContainers('<pre>x</pre><mjx-container></mjx-container>')).toBe(true);
  });

  it('records display mode and pre-normalization vertical alignment idempotently', () => {
    const root = makeRoot([
      `<p>${chtml('inline', { style: 'vertical-align:-0.25ex;' })}</p>`,
      chtml('block', { display: true }),
    ].join(''));

    prepareMathContainersForCapture(root);
    prepareMathContainersForCapture(root);

    const [inline, block] = root.querySelectorAll('mjx-container');
    expect(inline.getAttribute('data-owc-math-display')).toBe('inline');
    expect(inline.getAttribute('data-owc-math-valign')).toBe('-0.25ex');
    expect(block.getAttribute('data-owc-math-display')).toBe('block');
    expect(block.hasAttribute('data-owc-math-valign')).toBe(false);
  });

  it('converts inline CHTML to a PNG image with logical dimensions and baseline', async () => {
    const root = makeRoot(`<p>前${chtml('E=mc^2', { style: 'vertical-align:-0.2ex;' })}后</p>`);
    const container = root.querySelector('mjx-container');
    setRect(container);
    const options = dataUrlOptions();

    const result = await convertMathContainersToDataUrls(root, options);

    const image = root.querySelector('img[data-owc-math-image="1"]');
    expect(result).toEqual({ converted: 1 });
    expect(root.querySelector('mjx-container')).toBeNull();
    expect(image?.getAttribute('src')).toBe(PNG_DATA_URL);
    expect(image?.getAttribute('width')).toBe('120');
    expect(image?.getAttribute('height')).toBe('30');
    expect(image?.getAttribute('alt')).toBe('E=mc^2');
    expect(image?.getAttribute('role')).toBe('img');
    expect(image?.getAttribute('data-owc-math-tex')).toBeNull();
    expect(image instanceof HTMLImageElement && image.style.verticalAlign).toBe('-0.2ex');
    expect(options.captureMath).toHaveBeenCalledTimes(1);
  });

  it('captures with 2px padding but keeps logical width and height unpadded', async () => {
    const root = makeRoot(`<p>${chtml('x')}</p>`);
    setRect(root.querySelector('mjx-container'));
    let capturedSize = null;
    const captureMath = vi.fn(async (wrapper) => {
      capturedSize = {
        width: wrapper.style.width,
        height: wrapper.style.height,
        padding: wrapper.style.padding,
      };
      return pngBlob();
    });

    await convertMathContainersToDataUrls(root, {
      captureMath,
      blobToDataUrl: async () => PNG_DATA_URL,
    });

    expect(capturedSize).toEqual({
      width: '124px',
      height: '34px',
      padding: '2px',
    });
    expect(root.querySelector('img')?.getAttribute('width')).toBe('120');
    expect(root.querySelector('img')?.getAttribute('height')).toBe('30');
  });

  it('waits for late font metrics before sizing the capture wrapper', async () => {
    const root = makeRoot(`<p>${chtml('x^2', { style: 'vertical-align:-0.25ex;' })}</p>`);
    const container = root.querySelector('mjx-container');
    const math = container.querySelector('mjx-math');
    setRect(container, { width: 80, height: 20, left: 10, top: 20 });
    setRect(math, { width: 70, height: 16, left: 15, top: 22 });
    let resolveFonts = (_value) => {};
    const ready = new Promise((resolve) => { resolveFonts = resolve; });
    const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready },
    });
    let capturedSize = null;
    const captureMath = vi.fn(async (wrapper) => {
      capturedSize = {
        width: wrapper.style.width,
        height: wrapper.style.height,
        padding: wrapper.style.padding,
      };
      return pngBlob();
    });

    try {
      const capture = captureMathInfo({ element: container, kind: 'chtml' }, {
        captureMath,
        fontTimeoutMs: 1000,
      });
      setRect(container, { width: 120, height: 30, left: 10, top: 20 });
      setRect(math, { width: 135, height: 50, left: 0, top: 15 });
      resolveFonts();

      const result = await capture;
      expect(capturedSize).toEqual({
        width: '139px',
        height: '54px',
        padding: '2px',
      });
      expect(result).toMatchObject({ width: 135, height: 50 });
      expect(container.getAttribute('style')).toContain('vertical-align');
    } finally {
      if (originalFonts) {
        Object.defineProperty(document, 'fonts', originalFonts);
      } else {
        Reflect.deleteProperty(document, 'fonts');
      }
    }
  });

  it('keeps a hundred distinct formula captures bounded and in document order', async () => {
    const root = makeRoot(Array.from({ length: 100 }, (_, index) => (
      `<p>${chtml(`x_${index}`)}</p>`
    )).join(''));
    root.querySelectorAll('mjx-container').forEach((element) => setRect(element));
    let activeCaptures = 0;
    let maximumConcurrentCaptures = 0;
    const hash = vi.fn((signature) => signature);

    await convertMathContainersToDataUrls(root, {
      captureMath: async () => {
        activeCaptures += 1;
        maximumConcurrentCaptures = Math.max(maximumConcurrentCaptures, activeCaptures);
        await Promise.resolve();
        activeCaptures -= 1;
        return pngBlob();
      },
      blobToDataUrl: async () => PNG_DATA_URL,
      hash,
    });

    const images = Array.from(root.querySelectorAll('img[data-owc-math-image="1"]'));
    expect(maximumConcurrentCaptures).toBeLessThanOrEqual(3);
    expect(hash).toHaveBeenCalledTimes(100);
    expect(images).toHaveLength(100);
    expect(images.map((image) => image.getAttribute('alt'))).toEqual(
      Array.from({ length: 100 }, (_, index) => `x_${index}`),
    );
  });

  it('replaces a block formula paragraph with a centered section', async () => {
    const root = makeRoot(`<p>${chtml('a+b', { display: true })}</p>`);
    setRect(root.querySelector('mjx-container'), { width: 300, height: 80 });

    await convertMathContainersToDataUrls(root, dataUrlOptions());

    const section = root.querySelector('section');
    const image = section?.querySelector('img');
    expect(root.querySelector('p')).toBeNull();
    expect(section?.style.display).toBe('block');
    expect(image?.getAttribute('width')).toBe('300');
    expect(image?.getAttribute('height')).toBe('80');
  });

  it('rasterizes legacy SVG wrappers through the SVG adapter', async () => {
    const root = makeRoot('<section data-owc-math="inline"><svg viewBox="0 0 10 10"></svg></section>');
    const rasterizeSvg = vi.fn(async () => ({
      blob: pngBlob(),
      width: 88,
      height: 22,
    }));

    await convertMathContainersToDataUrls(root, {
      rasterizeSvg,
      blobToDataUrl: async () => PNG_DATA_URL,
    });

    expect(rasterizeSvg).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[data-owc-math]')).toBeNull();
    expect(root.querySelector('img')?.getAttribute('width')).toBe('88');
    expect(root.querySelector('img')?.getAttribute('height')).toBe('22');
  });

  it('blocks merror formulas without mutating the DOM', async () => {
    const root = makeRoot(`<p>${chtml('broken', { inner: '<mjx-merror></mjx-merror>' })}</p>`);
    setRect(root.querySelector('mjx-container'));
    const options = dataUrlOptions();

    await expect(convertMathContainersToDataUrls(root, options)).rejects.toMatchObject({
      name: 'MathExportError',
      code: 'math_render_error',
    });
    expect(root.querySelectorAll('mjx-container')).toHaveLength(1);
    expect(root.querySelector('img')).toBeNull();
    expect(options.captureMath).not.toHaveBeenCalled();
  });

  it('blocks empty layout size without mutating the DOM', async () => {
    const root = makeRoot(`<p>${chtml('empty')}</p>`);
    setRect(root.querySelector('mjx-container'), { width: 0, height: 0 });
    await expect(convertMathContainersToDataUrls(root, dataUrlOptions())).rejects.toMatchObject({
      code: 'math_capture_empty',
    });
    expect(root.querySelectorAll('mjx-container')).toHaveLength(1);
    expect(root.querySelector('img')).toBeNull();
  });

  it('keeps the DOM transactional when one of several formulas fails', async () => {
    const root = makeRoot([
      `<p>${chtml('good-a')}</p>`,
      `<p>${chtml('bad', { inner: '<mjx-merror></mjx-merror>' })}</p>`,
      `<p>${chtml('good-b')}</p>`,
    ].join(''));
    root.querySelectorAll('mjx-container').forEach((element) => setRect(element));
    await expect(convertMathContainersToDataUrls(root, dataUrlOptions())).rejects.toBeInstanceOf(MathExportError);

    expect(root.querySelectorAll('mjx-container')).toHaveLength(3);
    expect(root.querySelector('img')).toBeNull();
  });

  it('deduplicates identical formulas and reuses the session data URL cache across conversions', async () => {
    const first = makeRoot(`<p>${chtml('x')}</p><p>${chtml('x')}</p>`);
    first.querySelectorAll('mjx-container').forEach((element) => setRect(element));
    const dataUrlCache = new Map();
    const firstCapture = vi.fn(async () => pngBlob());
    const hash = vi.fn((value) => value);

    await convertMathContainersToDataUrls(first, {
      captureMath: firstCapture,
      blobToDataUrl: async () => PNG_DATA_URL,
      dataUrlCache,
      cacheContext: 'theme-a',
      hash,
    });

    expect(firstCapture).toHaveBeenCalledTimes(1);
    expect(hash).toHaveBeenCalledTimes(2);
    expect(first.querySelectorAll('img')).toHaveLength(2);
    expect(dataUrlCache.size).toBe(1);

    const second = makeRoot(`<p>${chtml('x')}</p>`);
    setRect(second.querySelector('mjx-container'));
    const secondCapture = vi.fn(async () => pngBlob());
    await convertMathContainersToDataUrls(second, {
      captureMath: secondCapture,
      blobToDataUrl: async () => PNG_DATA_URL,
      dataUrlCache,
      cacheContext: 'theme-a',
      hash,
    });

    expect(secondCapture).not.toHaveBeenCalled();
    expect(second.querySelector('img')?.getAttribute('src')).toBe(PNG_DATA_URL);
  });

  it('does not reuse a cached image when only the post-200-character TeX tail differs', async () => {
    const prefix = 'x'.repeat(200);
    const root = makeRoot([
      `<p>${chtml(prefix, { inner: '<mjx-math><mjx-mi>tail-a</mjx-mi></mjx-math>' })}</p>`,
      `<p>${chtml(prefix, { inner: '<mjx-math><mjx-mi>tail-b</mjx-mi></mjx-math>' })}</p>`,
    ].join(''));
    root.querySelectorAll('mjx-container').forEach((element) => setRect(element));
    const captureMath = vi.fn(async () => pngBlob());

    await convertMathContainersToDataUrls(root, {
      captureMath,
      blobToDataUrl: async () => PNG_DATA_URL,
      dataUrlCache: new Map(),
    });

    const images = Array.from(root.querySelectorAll('img'));
    expect(captureMath).toHaveBeenCalledTimes(2);
    expect(images).toHaveLength(2);
    expect(images[0].getAttribute('data-owc-math-fingerprint'))
      .not.toBe(images[1].getAttribute('data-owc-math-fingerprint'));
  });

  it('produces Bridge assets with an isolated math namespace and no inline base64', async () => {
    const root = makeRoot([
      `<p>${chtml('x')}</p>`,
      `<p>${chtml('x')}</p>`,
      `<p>${chtml('y')}</p>`,
    ].join(''));
    root.querySelectorAll('mjx-container').forEach((element) => setRect(element, { width: 40, height: 20 }));
    const existingAsset = {
      id: 'image-1',
      filename: 'photo.png',
      mimeType: 'image/png',
      size: 2,
      base64: 'AA==',
      source: { kind: 'local-image' },
    };
    const originalAssets = [existingAsset];

    const result = await convertMathContainersToBridgeAssets(root, {
      assets: originalAssets,
      captureMath: async () => pngBlob([1, 2, 3]),
      blobToBase64: async () => 'AQID',
    });

    expect(originalAssets).toEqual([existingAsset]);
    expect(result.mathAssets).toHaveLength(2);
    expect(result.assets).toHaveLength(3);
    expect(result.assets).toMatchObject([{ id: 'image-1' }, { id: 'math-1' }, { id: 'math-2' }]);
    expect(result.assets[1]).toHaveProperty('source', expect.objectContaining({
      kind: 'math-formula',
      mathTex: 'x',
      mathDisplay: 'inline',
      notePath: '',
    }));
    const images = Array.from(root.querySelectorAll('img'));
    expect(images.map((image) => image.getAttribute('src'))).toEqual([
      'asset://math-1',
      'asset://math-1',
      'asset://math-2',
    ]);
    expect(root.innerHTML).not.toContain('data:image');
    expect(root.innerHTML).not.toContain('mjx-container');
  });

  it('provides block TeX but retains PNG fallback for clipped or comment-sensitive metadata', async () => {
    const root = makeRoot([chtml('a &lt; b', { display: true }), chtml('x'.repeat(200)), chtml('x% y')].join(''));
    root.querySelectorAll('mjx-container').forEach((element) => setRect(element, { width: 40, height: 20 }));
    const { mathAssets } = await convertMathContainersToBridgeAssets(root, {
      captureMath: async () => pngBlob([1, 2, 3]),
      blobToBase64: async () => 'AQID',
    });
    expect(mathAssets[0]).toMatchObject({ source: { mathTex: 'a < b', mathDisplay: 'block' } });
    expect(mathAssets).toHaveLength(3);
    for (const asset of mathAssets.slice(1)) {
      expect(asset).toMatchObject({ source: { kind: 'math-formula' }, base64: 'AQID' });
      expect(asset).not.toHaveProperty('source.mathTex');
    }
  });

  it('passes untruncated and multiline percent TeX from data-owc-math-tex-raw while keeping PNG fallback', async () => {
    const longTex = 'x'.repeat(240);
    const multilinePercentTex = 'a + b % comment\n+ c';
    const root = makeRoot([
      `<mjx-container jax="CHTML" display="true" data-owc-math-tex="${'x'.repeat(200)}" data-owc-math-tex-raw="${longTex}"><mjx-math></mjx-math></mjx-container>`,
      `<mjx-container jax="CHTML" display="true" data-owc-math-tex="a + b % comment + c" data-owc-math-tex-raw="a + b % comment&#10;+ c"><mjx-math></mjx-math></mjx-container>`,
    ].join(''));
    root.querySelectorAll('mjx-container').forEach((element) => setRect(element, { width: 40, height: 20 }));
    const { mathAssets } = await convertMathContainersToBridgeAssets(root, {
      captureMath: async () => pngBlob([1, 2, 3]),
      blobToBase64: async () => 'AQID',
    });
    expect(mathAssets).toHaveLength(2);
    expect(mathAssets[0]).toMatchObject({
      base64: 'AQID',
      source: { kind: 'math-formula', mathTex: longTex, mathDisplay: 'block' },
    });
    expect(mathAssets[1]).toMatchObject({
      base64: 'AQID',
      source: { kind: 'math-formula', mathTex: multilinePercentTex, mathDisplay: 'block' },
    });
  });

  it('fails Bridge conversion before adding over-budget assets', async () => {
    const root = makeRoot(`<p>${chtml('x')}</p>`);
    setRect(root.querySelector('mjx-container'));
    const assets = [{
      id: 'image-1',
      filename: 'photo.png',
      mimeType: 'image/png',
      size: 8,
      base64: 'AA==',
      source: { kind: 'local-image' },
    }];

    await expect(convertMathContainersToBridgeAssets(root, {
      assets,
      maxImageSizeBytes: 2,
      captureMath: async () => pngBlob([1, 2, 3]),
      blobToBase64: async () => 'AQID',
    })).rejects.toMatchObject({
      code: 'math_asset_too_large',
    });

    expect(root.querySelectorAll('mjx-container')).toHaveLength(1);
    expect(root.querySelector('img')).toBeNull();
    expect(assets).toHaveLength(1);
  });

  it('rejects residual CHTML and old math wrappers', () => {
    expect(() => assertNoMathContainers('<mjx-container></mjx-container>')).toThrowError(MathExportError);
    expect(() => assertNoMathContainers('<section data-owc-math="inline"></section>')).toThrowError(MathExportError);
    expect(() => assertNoMathContainers('<img data-owc-math-image="1">')).not.toThrow();
  });
});
