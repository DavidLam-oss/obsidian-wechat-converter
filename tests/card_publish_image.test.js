/*
## 核心功能

验证卡片发布图片体积处理：未超限原样返回、超限同尺寸转 JPEG、白底绘制、
质量序列、JPEG 签名校验、最低质量仍超限失败与取消语义。

## 输入

接收真实 Blob 前缀、小目标上限与可注入的解码/Canvas 依赖。

## 输出

输出自动化断言结果，保护 10MB 降级边界与不缩放分辨率的产品约束。

## 定位

位于 tests/，是 services/card-publish-image.js 的单元测试。

## 依赖

关键依赖：Vitest、jsdom 与 services/card-publish-image.js。

## 维护规则

- 质量序列、签名校验或失败文案变化时同步更新断言。
- 不创建 10MB 大文件；通过传入更小的 maxBytes 触发降级路径。
*/

import { describe, expect, it, vi } from 'vitest';
import {
  CARD_PUBLISH_JPEG_QUALITIES,
  CardPublishImageError,
  encodeCardImageAsJpeg,
  optimizeCardPublishImage,
} from '../services/card-publish-image.js';

class ImageBlob extends Blob {
  slice(start, end, type) {
    const part = super.slice(start, end, type);
    return new ImageBlob([part], { type: part.type });
  }

  /** @returns {Promise<ArrayBuffer>} */
  arrayBuffer() {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) resolve(reader.result);
        else reject(new Error('Expected image bytes'));
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
    });
  }
}

function jpegBlob(extra = 2) {
  return new ImageBlob([new Uint8Array([0xff, 0xd8, 0xff, ...Array(extra).fill(0)])], {
    type: 'image/jpeg',
  });
}

function createCanvasHarness() {
  /** @type {Pick<CanvasRenderingContext2D, 'fillStyle' | 'fillRect' | 'drawImage'>} */
  const context = {
    fillStyle: '',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  };
  const canvas = document.createElement('canvas');
  return {
    context,
    canvas,
    createCanvas: vi.fn((_document, width, height) => {
      canvas.width = width;
      canvas.height = height;
      return { canvas, context: /** @type {CanvasRenderingContext2D} */ (context) };
    }),
  };
}

function createDecodeHarness() {
  const dispose = vi.fn();
  const image = document.createElement('img');
  image.id = 'decoded-image';
  return {
    image,
    dispose,
    decodeImage: vi.fn(async () => ({
      image,
      width: 1200,
      height: 1600,
      dispose,
    })),
  };
}

describe('card-publish-image', () => {
  it('returns an image at or below the limit unchanged', async () => {
    const decodeImage = vi.fn();
    const blob = new ImageBlob(['small'], { type: 'image/png' });

    const result = await optimizeCardPublishImage(blob, {
      maxBytes: blob.size,
      document,
      decodeImage,
    });

    expect(result).toMatchObject({
      blob,
      originalBytes: blob.size,
      finalBytes: blob.size,
      quality: null,
      optimized: false,
    });
    expect(decodeImage).not.toHaveBeenCalled();
  });

  it('always converts with the configured JPEG background and quality list', async () => {
    const original = new ImageBlob([new Uint8Array(12)], { type: 'image/png' });
    const decode = createDecodeHarness();
    const canvasHarness = createCanvasHarness();
    const output = jpegBlob(5);
    const canvasToBlob = vi.fn(async (_canvas, mimeType, quality) => {
      expect(mimeType).toBe('image/jpeg');
      expect(quality).toBe(0.91);
      return output;
    });

    const result = await encodeCardImageAsJpeg(original, {
      maxBytes: 100,
      document,
      backgroundColor: '#101820',
      qualities: [0.91, 0.82],
      decodeImage: decode.decodeImage,
      createCanvas: canvasHarness.createCanvas,
      canvasToBlob,
    });

    expect(canvasHarness.context.fillStyle).toBe('#101820');
    expect(canvasHarness.context.fillRect).toHaveBeenCalledWith(0, 0, 1200, 1600);
    expect(result).toMatchObject({
      blob: output,
      finalBytes: output.size,
      width: 1200,
      height: 1600,
      quality: 0.91,
      mimeType: 'image/jpeg',
      optimized: true,
    });
    expect(canvasToBlob).toHaveBeenCalledTimes(1);
  });

  it('converts to same-size JPEG with white background and picks the first fitting quality', async () => {
    const original = new ImageBlob([new Uint8Array(20)], { type: 'image/png' });
    const decode = createDecodeHarness();
    const canvasHarness = createCanvasHarness();
    const outputs = new Map([
      [CARD_PUBLISH_JPEG_QUALITIES[0], jpegBlob(12)],
      [CARD_PUBLISH_JPEG_QUALITIES[1], jpegBlob(6)],
    ]);
    const canvasToBlob = vi.fn(async (_canvas, mimeType, quality) => {
      expect(mimeType).toBe('image/jpeg');
      return outputs.get(quality);
    });

    const result = await optimizeCardPublishImage(original, {
      maxBytes: 10,
      document,
      decodeImage: decode.decodeImage,
      createCanvas: canvasHarness.createCanvas,
      canvasToBlob,
    });

    expect(canvasHarness.canvas).toMatchObject({ width: 1200, height: 1600 });
    expect(canvasHarness.context.fillStyle).toBe('#ffffff');
    expect(canvasHarness.context.fillRect).toHaveBeenCalledWith(0, 0, 1200, 1600);
    expect(canvasHarness.context.drawImage).toHaveBeenCalledWith(
      decode.image,
      0,
      0,
      1200,
      1600,
    );
    expect(result).toMatchObject({
      originalBytes: original.size,
      finalBytes: outputs.get(CARD_PUBLISH_JPEG_QUALITIES[1]).size,
      width: 1200,
      height: 1600,
      quality: CARD_PUBLISH_JPEG_QUALITIES[1],
      mimeType: 'image/jpeg',
      optimized: true,
    });
    expect(decode.dispose).toHaveBeenCalledTimes(1);
    expect(canvasToBlob).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid JPEG signatures', async () => {
    const original = new ImageBlob([new Uint8Array(20)], { type: 'image/png' });
    const decode = createDecodeHarness();
    const canvasHarness = createCanvasHarness();
    const invalid = new ImageBlob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], {
      type: 'image/jpeg',
    });

    await expect(optimizeCardPublishImage(original, {
      maxBytes: 10,
      document,
      decodeImage: decode.decodeImage,
      createCanvas: canvasHarness.createCanvas,
      canvasToBlob: vi.fn(async () => invalid),
    })).rejects.toMatchObject({
      name: 'CardPublishImageError',
      code: 'invalid-jpeg-signature',
    });
    expect(decode.dispose).toHaveBeenCalledTimes(1);
  });

  it('fails after the lowest quality still exceeds the hard limit', async () => {
    const original = new ImageBlob([new Uint8Array(20)], { type: 'image/png' });
    const decode = createDecodeHarness();
    const canvasHarness = createCanvasHarness();
    const tooLarge = jpegBlob(40);

    await expect(optimizeCardPublishImage(original, {
      maxBytes: 10,
      document,
      decodeImage: decode.decodeImage,
      createCanvas: canvasHarness.createCanvas,
      canvasToBlob: vi.fn(async () => tooLarge),
    })).rejects.toMatchObject({
      name: 'CardPublishImageError',
      code: 'image-too-large-after-compression',
      finalBytes: tooLarge.size,
      maxBytes: 10,
    });
    expect(decode.dispose).toHaveBeenCalledTimes(1);
  });

  it('rejects non-JPEG MIME output even when the bytes look valid', async () => {
    const original = new ImageBlob([new Uint8Array(20)], { type: 'image/png' });
    const decode = createDecodeHarness();
    const canvasHarness = createCanvasHarness();
    const output = new ImageBlob([new Uint8Array([0xff, 0xd8, 0xff, 0])], {
      type: 'image/png',
    });

    await expect(optimizeCardPublishImage(original, {
      maxBytes: 10,
      document,
      decodeImage: decode.decodeImage,
      createCanvas: canvasHarness.createCanvas,
      canvasToBlob: vi.fn(async () => output),
    })).rejects.toMatchObject({
      code: 'invalid-jpeg-mime',
    });
  });

  it('stops before decoding when the signal is already aborted', async () => {
    const original = new ImageBlob([new Uint8Array(20)], { type: 'image/png' });
    const decodeImage = vi.fn();
    const controller = new AbortController();
    controller.abort();

    await expect(optimizeCardPublishImage(original, {
      maxBytes: 10,
      document,
      signal: controller.signal,
      decodeImage,
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(decodeImage).not.toHaveBeenCalled();
  });

  it('exposes a typed error for invalid inputs', async () => {
    await expect(optimizeCardPublishImage(null, { document })).rejects.toBeInstanceOf(
      CardPublishImageError,
    );
  });
});
