/*
## 核心功能

组装 wechatsync bridge 请求中的 article payload，区分长文与图文笔记，并统一处理封面缩略图字段。

## 输入

标题、Markdown/HTML、配文、发布格式、X 发布方式、封面、资产列表与可选封面缩略图。

## 输出

bridge 协议使用的 article 对象；不读写设置、不发起网络请求。

## 定位

位于 services/，是桥接服务的纯数据组装 helper，供同步、异步入队与直发共用。

## 依赖

无外部依赖。

## 维护规则

- image_note 只携带 title/desc/publishFormat/cover/assets，不混入长文字段。
- 未声明 publishFormat 的旧调用保持原有 article 形状。
*/

/**
 * @param {{ title?: unknown, markdown?: unknown, content?: unknown, desc?: unknown, publishFormat?: 'article'|'image_note', xPublishMode?: 'auto'|'thread'|'article', cover?: unknown, coverThumbnail?: unknown, assets?: unknown }} options
 * @returns {Record<string, unknown>}
 */
export function buildWechatsyncArticle({
  title,
  markdown,
  content,
  desc,
  publishFormat,
  xPublishMode,
  cover,
  coverThumbnail,
  assets,
}) {
  /** @type {Record<string, unknown>} */
  const article = publishFormat === 'image_note'
    ? { title, desc, publishFormat, cover, assets }
    : { title, markdown, content, cover, assets, ...(publishFormat === 'article' ? { publishFormat } : {}) };
  if (coverThumbnail) article.coverThumbnail = coverThumbnail;
  if (publishFormat !== 'image_note' && xPublishMode !== undefined) article.xPublishMode = xPublishMode;
  return article;
}
