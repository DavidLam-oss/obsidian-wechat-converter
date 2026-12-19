# #94：微信公式复制与草稿导出分流调研

2026-12-19 · 对照版本 2.13.1 → 2.13.2，工作分支 `dadcd89`。仅调研，未改产品，也未在真实微信账号写入。

**决策建议：先验证微信能否完整保留旧版 SVG 样本，再决定是否引入渲染器。** 公众号复制与草稿 API 分开决策。预览保持宿主 CHTML，直传继续上传 PNG；修好 PNG 必要，因为直传和不支持 SVG 的环境仍然依赖它。不要直接回滚整套 MathJax，也不要把 PNG 套在 SVG 里冒充矢量公式。

## 1. 旧版与宿主边界

- [2.13.1 渲染器](https://github.com/DavidLam-oss/obsidian-wechat-converter/blob/2.13.1/lib/math-entry.js#L282) 用 SVG、`fontCache: 'none'`；`converter.js:1283` 改写外壳，并非原样保留 MathJax 基线：行内改用 middle 与平移，块级限制宽度。`views/converter/clipboard.js:575` 保留内联 SVG，`services/svg-rasterizer.js:318` 只匹配 SVG 数据地址的 img。`services/wechat-sync.js:463` 则通过 `services/wechat-media.js:409` 转 PNG 上传。旧版 PNG 也可能有暗色问题，不能把旧版复制效果推及直传。
- [2.13.2 复制路径](https://github.com/DavidLam-oss/obsidian-wechat-converter/blob/2.13.2/views/converter/clipboard.js#L611) 在自定义 CSS 后新增逐公式 PNG 导出。新增工作能解释耗时与粘贴上传增加，不能仅凭代码确定微信失败原因或速度倍数。
- 本机 Obsidian 1.15.1、安装器 1.13.7。只读 CLI 查询时 MathJax 未加载，未为调研触发初始化。检查活跃版本 ASAR：`app.js` 调用 `tex2chtml`；`lib/mathjax/obsidian-mathjax.js` 为 4.1.3，含 CHTML 输出，未找到 SVG 输出器注册；`lib/mathjax/` 下 24 个 woff2，路径含 svg 的文件为 0。菜单 `toSVG()` 的存在不等于加载了 SVG 输出器。
- [Obsidian SDK](https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts) 公开 `loadMathJax`、`renderMath(source, display)`、`finishRenderMath`，没有指定 SVG 输出的参数。不能假定 `tex2svgPromise` 存在。若未来宿主提供，可先以固定公式试渲染并检查独立路径，不能只看函数名。不要修改共享 MathJax、读取宿主私有字体目录作为产品依赖或运行时下载脚本。

## 2. 拆包是否值得

本机从 2.13.1 的 package-lock 取 `mathjax-full@3.2.1`，用 SHA-512 核对 npm 本地缓存；内存解包，以 esbuild 0.17.3、browser、IIFE、minify、write:false 打包。沿用旧构建 define 和 package.json stub，不含旧版兼容 banner 和后处理。后两组把对应导出赋给 window 防止消除。数字是独立入口，不相加，不是 MathJax 4 的体积。

| 入口 | JS 字节 | gzip 字节 |
|---|---:|---:|
| 2.13.1 `lib/math-entry.js` | 1,703,267 | 587,608 |
| `mathjax-full/js/output/svg.js` 的 SVG | 1,404,404 | 514,146 |
| `mathjax-full/js/output/svg/fonts/tex.js` | 1,078,461 | 449,517 |

只带输出器仍占原入口的 82.5%，而且没有 TeX 输入，不能直接接收 CHTML 或混接 v4 内部对象。单独字形已占原入口约 63%。当前本地 `main.js` 2,252,809 字节，`scripts/file-size-baseline.json` 当前限制 2,255,000 字节。按需执行能推迟启动成本，但代码仍内嵌时并不减少安装体积。独立伴随插件可作为后备实验，但涉及额外安装、版本维护和离线支持，不建议作为默认依赖。

### 同代 MathJax 4 交叉验证

另用 npm 发布包 [@mathjax/src 4.1.3](https://registry.npmjs.org/@mathjax/src/4.1.3)、[NewCM](https://registry.npmjs.org/@mathjax/mathjax-newcm-font/4.1.3)、[TeX](https://registry.npmjs.org/@mathjax/mathjax-tex-font/4.1.3) 内存打包。esbuild 0.17.3，browser/cjs/es2018/utf8/minify，TeX 列替换默认字体别名。与 v3 构建选项不同，不做精确跨代差值比较。单位为字节。

| 独立入口 | 默认 NewCM | TeX 字体 |
|---|---:|---:|
| SVG 字体及传递依赖 | 991,667 | 1,431,537 |
| SVG 输出器含字体 | 1,197,076 | 1,636,931 |
| SVG + MathML 输入及适配器 | 1,245,576 | 1,685,434 |
| SVG + TeX base/ams 输入及适配器 | 1,365,827 | 1,805,691 |

NewCM 输出器 gzip 后 424,403 字节，但并不等于发布的 main.js 增量。表内不含 NewCM 另 40 个动态 SVG 字形文件（约 10.36 MB 源文本），并未验证完整离线运行。即便宿主能给出 MathML，也只比 base/ams 入口少约 120 KB。压缩静态路径数据可以再减体积，但仍需字形指标和排版代码。若实验，须禁用外部加载、验证缺字及 text 回退，核对 Apache-2.0 声明和字体授权。参阅 [MathJax SVG 配置](https://docs.mathjax.org/en/latest/options/output/svg.html)。[KaTeX](https://katex.org/docs/options) 和 [Temml](https://temml.org/) 不直接产出独立路径 SVG，不能单独替换。

### 旧渲染器样本

在旧入口内存副本暴露 `createRenderMath(documentOptions)`，直接调用旧渲染函数，不走 Markdown、剪贴板和微信。按截图重建样本，并非用户原稿。

| 输入 | 原始容器字符数 |
|---|---:|
| `T` / `\nabla T` / `T_{\mathrm{cool}}` | 1,123 / 1,419 / 2,860 |
| `C_t=\frac{1}{\|\nabla T\|}` | 4,390 |
| `f_{\mathrm{SWE}}=\frac{1}{T_{\mathrm{acq}}+T_{\mathrm{cool}}}` | 9,478 |
| 2×2 pmatrix / `\color{red}{x}+y` | 4,205 / 2,507 |

七例均含 viewBox、currentColor，未见 use、href、image、text 或错误标记。100 个不同下标 `T_{0}` 至 `T_{99}` 共 228,106 字节，不是最终粘贴大小。SVG 减少独立图片，不等于 HTML 很小。中文 `\text`、稀有符号和自定义宏需要另测，不应从七例推断全覆盖。

## 3. 微信兼容性证据

- [doocs/md 配置](https://github.com/doocs/md/blob/1f4ecdbb666d62209f219c0006f73fefb4c39d29/packages/core/src/utils/mathjax.ts#L54-L58) 使用 tex-svg 和无共享字体缓存；[剪贴板](https://github.com/doocs/md/blob/1f4ecdbb666d62209f219c0006f73fefb4c39d29/apps/web/src/services/export/clipboard.ts#L120-L123) 有独立处理。[颜色逻辑](https://github.com/doocs/md/blob/1f4ecdbb666d62209f219c0006f73fefb4c39d29/apps/web/src/services/export/wechat-svg.ts#L640-L693) 与[测试](https://github.com/doocs/md/blob/1f4ecdbb666d62209f219c0006f73fefb4c39d29/apps/web/src/services/export/wechat-svg.test.ts#L712-L760) 可借鉴：解除外层固定颜色，默认深色填充与描边用 currentColor，保留作者指定彩色与 none。只针对内部生成的数学 SVG，不处理普通插画或 Mermaid。
- [长公式缩小反馈](https://github.com/doocs/md/issues/1042) 和 [Clipboard API 相关修复](https://github.com/doocs/md/pull/941) 表明复制方式和移动端宽度都影响结果。第三方项目不是微信兼容契约。公开文章访问遇到验证，未据此作出真机结论。
- [微信新增草稿接口](https://developers.weixin.qq.com/doc/service/api/draftbox/draftmanage/api_draft_add.html) 有正文长度、体积及图片地址约束，并未保证内联 SVG 能通过保存与展示。不要把 API 限制直接套到网页粘贴，也不要放开 `services/wechat-sync.js:217` 的草稿 SVG 门禁。
- 本地 jsdom 结构试验：最小 `mjx-container[jax=SVG]` 内含 viewBox、g、currentColor 和 path；调用现有 `fixMathJaxTags` → `cleanHtmlForDraft`，路径和颜色保留，但 `assertNoMathContainers` 因 `data-owc-math` 拒绝。仅对测试样本移除该标记后通过。实现时应验证生成结果后输出干净的 span/section，不可全局删标记或关闭残留检查。此实验不涉及系统剪贴板。

## 4. 验证顺序和退出条件

1. 先用旧版样本制作隔离的 SVG / PNG 对照页，通过和插件相同的 `ClipboardItem(text/html, text/plain)` 路径复制；不要求用户降级插件。先验证小样本，再测 100 个不同公式及重复公式，区分冷、热缓存，记录耗时、HTML 字节、粘贴后图片上传数量及失败数。
2. 经授权用测试号验证：粘贴后、保存重开、手机亮色和暗色分别检查上下标、分式、矩阵、彩色、中文、长公式。记录 SVG 是否被移除或变成图片、基线是否偏移、笔画是否裁切；不群发。任一关键阶段丢公式，不把 SVG 设为默认。当前无真实账号结果。
3. 并行修复 PNG：对比等待字体前后与重新挂载后的边界，检查行盒基线、负偏移、透明底和截边像素；对照截图与粘贴后表现，定位裁切阶段。先测再选暗色策略，不给全部行内公式强加白底。缓存仍按样式、公式、行内/块级隔离。
4. 如果 SVG 在微信通过，再评估小型离线路线。使用 `services/markdown-it-math.js:75` 保留的 TeX 和 display 信息；不可从 CHTML 可见文字反推公式。仅复制路径按公式选用可信输出，拒绝脚本、事件、外链、foreignObject 等；不满足条件回落 PNG，PNG 失败明确报错。保持直传、知乎和其他平台独立。验证包体、离线、移动端及现有 `TEST_MATH.md`，不直接放宽体积基线。
