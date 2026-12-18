/*
## 核心功能

覆盖草稿同步中 CHTML 公式捕获、上传、缓存和替换的回归测试。

## 输入

接收 jsdom、mock 的微信上传 API、捕获函数和 CHTML/SVG fixture。

## 输出

输出自动化断言结果，保护草稿同步不会把未转换的 CHTML 写入微信。

## 定位

位于 tests/，是服务层回归测试；不启动真实 Obsidian 或微信 API。

## 依赖

关键依赖：Vitest、`../services/wechat-media.js`。

## 维护规则

- 新增 CHTML 分支、缓存键或替换样式时同步补测试。
- 测试必须断言最终 HTML 不含 `mjx-container`。
*/

import { describe, it, expect, vi } from 'vitest';
import { processMathFormulas } from '../services/wechat-media.js';

const serialPMap = async (items, mapper) => {
  for (const item of items) {
    await mapper(item);
  }
};

const WECHAT_MATH_URL = 'https://mmbiz.qpic.cn/mmbiz_png/math/0';

function createOptions(overrides = {}) {
  const rasterizeMathContainer = vi.fn(async () => ({
    blob: new Blob(['fake-png'], { type: 'image/png' }),
    width: 120,
    height: 30,
  }));
  const uploadImage = vi.fn(async () => ({ url: WECHAT_MATH_URL }));
  const progressCallback = vi.fn();
  const options = {
    api: { uploadImage },
    progressCallback,
    pMap: serialPMap,
    simpleHash: (value) => String(value),
    svgUploadCache: new Map(),
    mathUploadCache: new Map(),
    rasterizeMathContainer,
    cacheNamespace: 'account-a',
    themeContext: 'theme-a',
    width: 800,
    svgToPngBlob: vi.fn(async () => ({
      blob: new Blob(['fake-svg'], { type: 'image/png' }),
      width: '50',
      height: '10',
      style: '',
    })),
    ...overrides,
  };
  return { options, rasterizeMathContainer, uploadImage, progressCallback };
}

describe('Wechat media - CHTML math', () => {
  it('converts a block CHTML formula into a WeChat image without mjx-container residue', async () => {
    const html = [
      '<div>',
      '<mjx-container class="MathJax" jax="CHTML" display="true">',
      '<mjx-math><mjx-mi>x</mjx-mi></mjx-math>',
      '</mjx-container>',
      '</div>',
    ].join('');
    const { options, rasterizeMathContainer, uploadImage } = createOptions();

    const output = await processMathFormulas({ html, ...options });

    expect(rasterizeMathContainer).toHaveBeenCalledTimes(1);
    expect(uploadImage).toHaveBeenCalledTimes(1);
    expect(output).not.toContain('<mjx-container');
    expect(output).toContain(`src="${WECHAT_MATH_URL}"`);
    expect(output).toContain('data-owc-math-image="1"');
    expect(output).toContain('class="math-formula-image"');
    expect(output).toContain('width="120"');
    expect(output).toContain('height="30"');
    expect(output).toContain('<section');
    expect(output).toContain('text-align:center');
  });

  it('keeps inline CHTML vertical alignment and does not wrap it in a block section', async () => {
    const html = [
      '<p>before ',
      '<mjx-container jax="CHTML" data-owc-math-valign="middle">',
      '<mjx-math><mjx-mi>y</mjx-mi></mjx-math>',
      '</mjx-container>',
      ' after</p>',
    ].join('');
    const { options } = createOptions();

    const output = await processMathFormulas({ html, ...options });

    expect(output).not.toContain('<mjx-container');
    expect(output).toContain('data-owc-math-image="1"');
    expect(output).toContain('vertical-align:middle');
    expect(output).not.toContain('<section');
  });

  it('reuses uploads by account and theme, and isolates different namespaces', async () => {
    const html = [
      '<mjx-container jax="CHTML" display="true">',
      '<mjx-math><mjx-mi>z</mjx-mi></mjx-math>',
      '</mjx-container>',
    ].join('');
    const cache = new Map();
    const first = createOptions({ mathUploadCache: cache });

    await processMathFormulas({ html, ...first.options });
    await processMathFormulas({ html, ...first.options });

    expect(first.uploadImage).toHaveBeenCalledTimes(1);
    expect(first.rasterizeMathContainer).toHaveBeenCalledTimes(1);

    const otherAccount = createOptions({
      mathUploadCache: cache,
      cacheNamespace: 'account-b',
    });
    await processMathFormulas({ html, ...otherAccount.options });
    expect(otherAccount.uploadImage).toHaveBeenCalledTimes(1);

    const otherTheme = createOptions({
      mathUploadCache: cache,
      themeContext: 'theme-b',
    });
    await processMathFormulas({ html, ...otherTheme.options });
    expect(otherTheme.uploadImage).toHaveBeenCalledTimes(1);
  });

  it('does not reuse an upload when only the post-200-character TeX tail differs', async () => {
    const prefix = 'x'.repeat(200);
    const html = [
      `<mjx-container jax="CHTML" data-owc-math-tex="${prefix}">`,
      '<mjx-math><mjx-mi>tail-a</mjx-mi></mjx-math>',
      '</mjx-container>',
      `<mjx-container jax="CHTML" data-owc-math-tex="${prefix}">`,
      '<mjx-math><mjx-mi>tail-b</mjx-mi></mjx-math>',
      '</mjx-container>',
    ].join('');
    const { options, uploadImage } = createOptions();

    const output = await processMathFormulas({ html, ...options });
    const fingerprints = Array.from(output.matchAll(/data-owc-math-fingerprint="([^"]+)"/g))
      .map((match) => match[1]);

    expect(uploadImage).toHaveBeenCalledTimes(2);
    expect(fingerprints).toHaveLength(2);
    expect(fingerprints[0]).not.toBe(fingerprints[1]);
  });

  it('combines CHTML and legacy SVG progress and replaces both kinds', async () => {
    const html = [
      '<div>',
      '<mjx-container jax="CHTML"><mjx-math><mjx-mi>a</mjx-mi></mjx-math></mjx-container>',
      '<svg id="legacy" viewBox="0 0 10 10"><path d="M0 0"></path></svg>',
      '</div>',
    ].join('');
    const { options, uploadImage, progressCallback } = createOptions();

    const output = await processMathFormulas({ html, ...options });

    expect(uploadImage).toHaveBeenCalledTimes(2);
    expect(progressCallback).toHaveBeenLastCalledWith(2, 2);
    expect(output).not.toContain('<mjx-container');
    expect(output).not.toContain('<svg');
    expect(output.match(/data-owc-math-image="1"/g)?.length).toBe(1);
    expect(output.match(/class="math-formula-image"/g)?.length).toBe(2);
  });

  it('reports a contextual error instead of silently leaving CHTML behind', async () => {
    const html = [
      '<mjx-container jax="CHTML" display="true">',
      '<mjx-math><mjx-mi>broken</mjx-mi></mjx-math>',
      '</mjx-container>',
    ].join('');
    const { options, rasterizeMathContainer, uploadImage } = createOptions();
    rasterizeMathContainer.mockRejectedValueOnce(new Error('capture boom'));

    await expect(processMathFormulas({ html, ...options }))
      .rejects.toThrow(/公式转换失败.*capture boom/);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('rethrows fatal quota errors unchanged', async () => {
    const html = [
      '<mjx-container jax="CHTML">',
      '<mjx-math><mjx-mi>quota</mjx-mi></mjx-math>',
      '</mjx-container>',
    ].join('');
    const { options, rasterizeMathContainer } = createOptions();
    const fatal = Object.assign(new Error('quota exceeded'), { isFatal: true });
    rasterizeMathContainer.mockRejectedValueOnce(fatal);

    await expect(processMathFormulas({ html, ...options })).rejects.toBe(fatal);
  });
});
