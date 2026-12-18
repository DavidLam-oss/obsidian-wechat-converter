/** 桌面和移动端共享的按需加载运行时；插件卸载后这些构造器可以不存在。 */
interface Window {
    __OWC_HOST_MATH_PREVIEW__?: boolean;
    AppleTheme?: typeof import('./themes/apple-theme.js').default;
    AppleStyleConverter?: typeof import('./converter.js');
    ObsidianWechatMath?: typeof import('./services/markdown-it-math.js').markdownItMath;
    markdownit?: (options?: Record<string, boolean | string>) => import('./converter.js').MarkdownItLike;
    hljs?: import('./converter.js').HighlightJsLike;
}
