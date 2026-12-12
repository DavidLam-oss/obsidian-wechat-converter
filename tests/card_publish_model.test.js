/*
## 核心功能

验证卡片发布纯数据模型：标题/配文派生、Unicode 码点计数、自动填充与超限阻断、
Markdown 转纯文本、页选择规范化与提交前边界校验。

## 输入

接收 Markdown、源路径、frontmatter 与页选择数组。

## 输出

输出自动化断言结果，保护卡片发布规则层不回归。

## 定位

位于 tests/，是 card-publish-model 的单元测试。

## 依赖

关键依赖：Vitest 与 services/card-publish-model.js。

## 维护规则

- 标题/配文优先级、限制值、自动填充和截断语义变化时同步更新断言。
- 测试只使用纯数据，不依赖 Obsidian/DOM/网络。
*/

import { describe, expect, it } from 'vitest';
import {
  CARD_PUBLISH_DEFAULT_CONTENT_LENGTH,
  CARD_PUBLISH_MAX_CONTENT_LENGTH,
  CARD_PUBLISH_MAX_IMAGES,
  CARD_PUBLISH_MAX_TITLE_LENGTH,
  buildCardPublishCoverCropList,
  buildCardPublishCoverInfo,
  buildCardPublishDefaults,
  countCodePoints,
  getCardPublishCoverPageId,
  getCardPublishPageLabel,
  markdownInlineToPlainText,
  normalizeCardPublishCoverCropAnchor,
  normalizeSelectedPageIds,
  truncateAutoContent,
  validateCardPublishInput,
} from '../services/card-publish-model.js';

describe('card-publish-model - defaults', () => {
  it('uses frontmatter title before H1, filename, and fallback', () => {
    const frontmatter = buildCardPublishDefaults({
      markdown: '---\ntitle: Frontmatter 标题\n---\n\n# 正文标题\n\n第一段。',
      sourcePath: 'notes/demo.md',
    });
    expect(frontmatter.title).toBe('Frontmatter 标题');
    expect(frontmatter.titleSource).toBe('frontmatter');

    const heading = buildCardPublishDefaults({
      markdown: '# 正文标题\n\n第一段。',
      sourcePath: 'notes/demo.md',
    });
    expect(heading.title).toBe('正文标题');
    expect(heading.titleSource).toBe('h1');

    const filename = buildCardPublishDefaults({
      markdown: '只有正文。',
      sourcePath: 'notes/demo.md',
    });
    expect(filename.title).toBe('demo');
    expect(filename.titleSource).toBe('filename');

    const fallback = buildCardPublishDefaults({ markdown: '', sourcePath: '' });
    expect(fallback.title).toBe('未命名卡片');
    expect(fallback.titleSource).toBe('fallback');
  });

  it('skips frontmatter, fenced code, HTML comments, and Obsidian comments when extracting H1', () => {
    const result = buildCardPublishDefaults({
      markdown: [
        '---',
        'title: ""',
        '---',
        '',
        '```md',
        '# 代码里的标题',
        '```',
        '',
        '<!-- # HTML 注释标题 -->',
        '',
        '%% # Obsidian 注释标题 %%',
        '',
        '# 真正的标题',
      ].join('\n'),
      sourcePath: 'notes/demo.md',
    });
    expect(result.title).toBe('真正的标题');
    expect(result.titleSource).toBe('h1');
  });

  it('keeps overlong automatic titles intact so validation can block publishing', () => {
    const title = '字'.repeat(25);
    const result = buildCardPublishDefaults({
      markdown: `# ${title}`,
      sourcePath: 'notes/demo.md',
    });
    expect(result.title).toBe(title);
    expect(countCodePoints(result.title)).toBe(25);
    expect(validateCardPublishInput({
      title: result.title,
      content: '配文',
      selectedPageIds: ['page-1'],
      allPageIds: ['page-1'],
    }).ok).toBe(false);
  });

  it('counts emoji by code point rather than UTF-16 units', () => {
    expect(countCodePoints('😀')).toBe(1);
    expect(countCodePoints('字😀')).toBe(2);
  });

  it('derives content from description, excerpt, or first paragraph', () => {
    const description = buildCardPublishDefaults({
      markdown: '---\ndescription: 摘要字段\n---\n\n# 标题\n\n正文第一段。',
      sourcePath: 'notes/demo.md',
    });
    expect(description.content).toBe('摘要字段');
    expect(description.contentSource).toBe('description');

    const excerpt = buildCardPublishDefaults({
      markdown: '---\nexcerpt: 摘录字段\n---\n\n# 标题\n\n正文第一段。',
      sourcePath: 'notes/demo.md',
    });
    expect(excerpt.content).toBe('摘录字段');
    expect(excerpt.contentSource).toBe('excerpt');

    const paragraph = buildCardPublishDefaults({
      markdown: '# 标题\n\n正文 **第一段**。',
      sourcePath: 'notes/demo.md',
    });
    expect(paragraph.content).toBe('正文 第一段。');
    expect(paragraph.contentSource).toBe('paragraph');
  });

  it('truncates automatic content around 300 characters at a sentence boundary', () => {
    const longSentence = `${'甲'.repeat(CARD_PUBLISH_DEFAULT_CONTENT_LENGTH - 2)}。${'乙'.repeat(40)}`;
    const result = buildCardPublishDefaults({
      markdown: `# 标题\n\n${longSentence}`,
      sourcePath: 'notes/demo.md',
    });
    expect(result.contentTruncated).toBe(true);
    expect(countCodePoints(result.content)).toBeLessThanOrEqual(CARD_PUBLISH_DEFAULT_CONTENT_LENGTH);
    expect(result.content.endsWith('。')).toBe(true);

    const hardCut = truncateAutoContent('字'.repeat(400), 300);
    expect(countCodePoints(hardCut.text)).toBe(300);
    expect(hardCut.text.endsWith('…')).toBe(true);
    expect(hardCut.truncated).toBe(true);
  });

  it('converts common inline Markdown to plain text and drops images/code HTML', () => {
    const text = markdownInlineToPlainText(
      '**粗体** [链接](https://example.com) `行内代码` ![[图.png]] <span>HTML</span>',
    );
    expect(text).toBe('粗体 链接 行内代码 HTML');
  });
});

describe('card-publish-model - validation', () => {
  const allPageIds = ['cover', 'page-1', 'page-2'];

  it('accepts a 20-character title and rejects 21 by code point', () => {
    expect(CARD_PUBLISH_MAX_TITLE_LENGTH).toBe(20);
    expect(validateCardPublishInput({
      title: '字'.repeat(CARD_PUBLISH_MAX_TITLE_LENGTH),
      content: '配文',
      selectedPageIds: ['page-1'],
      allPageIds,
    }).ok).toBe(true);

    const tooLong = validateCardPublishInput({
      title: '字'.repeat(CARD_PUBLISH_MAX_TITLE_LENGTH + 1),
      content: '配文',
      selectedPageIds: ['page-1'],
      allPageIds,
    });
    expect(tooLong.ok).toBe(false);
    expect(tooLong.errors.title).toContain('20');

    expect(validateCardPublishInput({
      title: '😀'.repeat(CARD_PUBLISH_MAX_TITLE_LENGTH),
      content: '配文',
      selectedPageIds: ['page-1'],
      allPageIds,
    }).ok).toBe(true);
    expect(validateCardPublishInput({
      title: '😀'.repeat(CARD_PUBLISH_MAX_TITLE_LENGTH + 1),
      content: '配文',
      selectedPageIds: ['page-1'],
      allPageIds,
    }).ok).toBe(false);
  });

  it('rejects blank title and content, and accepts 1000 / rejects 1001 characters', () => {
    expect(validateCardPublishInput({
      title: '   ',
      content: '配文',
      selectedPageIds: ['page-1'],
      allPageIds,
    }).errors.title).toBe('标题不能为空');

    expect(validateCardPublishInput({
      title: '标题',
      content: '  ',
      selectedPageIds: ['page-1'],
      allPageIds,
    }).errors.content).toBe('配文不能为空');

    expect(validateCardPublishInput({
      title: '标题',
      content: '文'.repeat(CARD_PUBLISH_MAX_CONTENT_LENGTH),
      selectedPageIds: ['page-1'],
      allPageIds,
    }).ok).toBe(true);

    expect(validateCardPublishInput({
      title: '标题',
      content: '文'.repeat(CARD_PUBLISH_MAX_CONTENT_LENGTH + 1),
      selectedPageIds: ['page-1'],
      allPageIds,
    }).errors.content).toContain('1000');
  });

  it('validates 0 / 1 / 19 / 20 / 21 pages and cover-only', () => {
    const pageIds = Array.from({ length: 50 }, (_, index) => `page-${index + 1}`);
    expect(validateCardPublishInput({
      title: '标题', content: '配文', selectedPageIds: [], allPageIds: pageIds,
    }).errors.pages).toBe('至少选择 1 张图片');

    expect(validateCardPublishInput({
      title: '标题', content: '配文', selectedPageIds: ['cover'], allPageIds: ['cover', ...pageIds],
    }).ok).toBe(true);

    expect(validateCardPublishInput({
      title: '标题', content: '配文', selectedPageIds: pageIds.slice(0, 19), allPageIds: pageIds,
    }).ok).toBe(true);

    expect(validateCardPublishInput({
      title: '标题', content: '配文', selectedPageIds: pageIds.slice(0, 20), allPageIds: pageIds,
    }).ok).toBe(true);

    expect(validateCardPublishInput({
      title: '标题', content: '配文', selectedPageIds: pageIds.slice(0, 21), allPageIds: pageIds,
    }).errors.pages).toContain('20');

    expect(validateCardPublishInput({
      title: '标题',
      content: '配文',
      selectedPageIds: ['cover', ...pageIds.slice(0, 19)],
      allPageIds: ['cover', ...pageIds],
    }).ok).toBe(true);
    expect(CARD_PUBLISH_MAX_IMAGES).toBe(20);
  });

  it('normalizes page order, filters unknown ids, and never silently truncates', () => {
    expect(normalizeSelectedPageIds(
      ['page-3', 'page-1', 'page-9', 'page-3'],
      ['cover', 'page-1', 'page-2', 'page-3'],
    )).toEqual(['page-1', 'page-3']);

    const fiftySelected = normalizeSelectedPageIds(
      Array.from({ length: 50 }, (_, index) => `page-${index + 1}`),
      Array.from({ length: 50 }, (_, index) => `page-${index + 1}`),
    );
    expect(fiftySelected).toHaveLength(50);
    expect(validateCardPublishInput({
      title: '标题',
      content: '配文',
      selectedPageIds: fiftySelected.slice(0, 20),
      allPageIds: fiftySelected,
    }).ok).toBe(true);
  });

  it('uses the first selected page as cover and labels pages consistently', () => {
    expect(getCardPublishCoverPageId(['cover', 'page-1'])).toBe('cover');
    expect(getCardPublishCoverPageId(['page-1', 'page-2'])).toBe('page-1');
    expect(getCardPublishCoverPageId([])).toBe('');
    expect(getCardPublishPageLabel('cover')).toBe('封面页');
    expect(getCardPublishPageLabel('page-3')).toBe('第 3 页');
  });

  it('builds three official cover ratios with center horizontal cropping and vertical anchors', () => {
    const center = buildCardPublishCoverCropList({ width: 1125, height: 1500, anchor: 'center' });
    expect(center).toEqual([
      { ratio: '1_1', x1: '0', y1: '0.125', x2: '1', y2: '0.875' },
      { ratio: '16_9', x1: '0', y1: '0.289063', x2: '1', y2: '0.710938' },
      { ratio: '2.35_1', x1: '0', y1: '0.340426', x2: '1', y2: '0.659574' },
    ]);

    const top = buildCardPublishCoverCropList({ width: 1125, height: 1500, anchor: 'top' });
    expect(top[0]).toMatchObject({ y1: '0', y2: '0.75' });
    expect(top[1]).toMatchObject({ y1: '0', y2: '0.421875' });

    const bottom = buildCardPublishCoverCropList({ width: 1125, height: 1500, anchor: 'bottom' });
    expect(bottom[0]).toMatchObject({ y1: '0.25', y2: '1' });
    expect(bottom[1]).toMatchObject({ y1: '0.578125', y2: '1' });
  });

  it('centers horizontal crops and handles landscape sources', () => {
    const square = buildCardPublishCoverCropList({ width: 2000, height: 1000, anchor: 'center' });
    expect(square[0]).toMatchObject({ x1: '0.25', y1: '0', x2: '0.75', y2: '1' });
    expect(square[1]).toMatchObject({ x1: '0.055556', y1: '0', x2: '0.944444', y2: '1' });
    expect(square[2]).toMatchObject({
      x1: '0',
      y1: '0.074468',
      x2: '1',
      y2: '0.925532',
    });
  });

  it('normalizes cover anchors and omits cover_info for invalid dimensions', () => {
    expect(normalizeCardPublishCoverCropAnchor('top')).toBe('top');
    expect(normalizeCardPublishCoverCropAnchor('bottom')).toBe('bottom');
    expect(normalizeCardPublishCoverCropAnchor('left')).toBe('center');
    expect(normalizeCardPublishCoverCropAnchor('')).toBe('center');
    expect(buildCardPublishCoverCropList({ width: 0, height: 1500 })).toEqual([]);
    expect(buildCardPublishCoverInfo({ width: 1125, height: 1500 })).toEqual({
      crop_percent_list: [
        { ratio: '1_1', x1: '0', y1: '0.125', x2: '1', y2: '0.875' },
        { ratio: '16_9', x1: '0', y1: '0.289063', x2: '1', y2: '0.710938' },
        { ratio: '2.35_1', x1: '0', y1: '0.340426', x2: '1', y2: '0.659574' },
      ],
    });
    expect(buildCardPublishCoverInfo({ width: -1, height: 0 })).toBeNull();
  });
});
