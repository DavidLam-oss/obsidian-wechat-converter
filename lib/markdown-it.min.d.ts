/**
 * markdown-it 由 scripts/generate-embedded-deps.mjs 生成并被 .gitignore 忽略。
 * 只声明依赖加载器与卡片运行时实际使用的构造器/实例表面，避免在干净 checkout 下退化为 any。
 */
export interface MarkdownItToken {
  type: string;
  tag?: string;
  content?: string;
  info?: string;
  hidden?: boolean;
  map?: [number, number] | null;
  level?: number;
  children?: MarkdownItToken[] | null;
  attrGet?: (name: string) => string | null;
}

export interface MarkdownItInstance {
  parse(source: string, environment?: Record<string, unknown>): MarkdownItToken[];
  parseInline(source: string, environment?: Record<string, unknown>): MarkdownItToken[];
}

export interface MarkdownItOptions {
  html?: boolean;
  breaks?: boolean;
  linkify?: boolean;
}

declare const MarkdownIt: {
  new (options?: MarkdownItOptions): MarkdownItInstance;
};

export default MarkdownIt;
