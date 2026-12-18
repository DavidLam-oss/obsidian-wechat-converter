# Issue 71：本机 Agent 与微信草稿接口的选择

调研日期：2026-12-16；实施更新：2026-12-18。Agent 使用桌面 CLI，复用已授权的微信、浏览器和飞书服务；不提供通用 MCP 服务、自动群发或 X 公开发布接口。

## NoteToMP 实际做法

核对本机 `note-to-mp` 2.4.4 的 `manifest.json` 和 `main.js`：`pub` 通过 `addCommand` 注册，读取当前 Markdown 文件并打开 `NotePubModal`；`batch-pub` 从当前参数笔记读取「发布列表」「合并发布」「公众号」，最多取 8 篇。相关位置是该版本 `main.js` 第 128095、131024、131040 行。未在该版本看到独立 MCP 服务注册。

[NoteToMP 说明](https://github.com/sunbooshi/note-to-mp#agent-支持) 链接到独立的 [note-pub-skill](https://github.com/sunbooshi/note-pub-skill/blob/HEAD/SKILL.md)。它先 `obsidian open`，再用 `obsidian command id=note-to-mp:pub` 或 `note-to-mp:batch-pub` 触发普通命令。CLI 成功只说明命令已触发。我们保留“独立 Skill + 官方 CLI”的结构，但不依赖当前标签页或额外参数笔记，以免切换焦点后误传另一篇文章。

## 官方依据与实现选择

| 依据 | 本插件的选择 |
| --- | --- |
| [Plugin.registerCliHandler](https://docs.obsidian.md/Reference/TypeScript+API/Plugin/registerCliHandler) 与 [官方类型声明](https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts) | API 自 1.12.2 提供，命令 ID 必须全局唯一。使用 `status`、`prepare`/`draft`、`platforms`、`plan`/`sync`、`task`；异步处理器返回 JSON 字符串。桌面端按方法是否存在注册，旧版和移动端仍可用原 UI。 |
| [Obsidian CLI](https://help.obsidian.md/cli) | 官方建议桌面安装包 1.12.7+ 并手动注册 CLI。`vault=` 放在命令前，`path=` 精确定位笔记，`confirm` 是布尔标志。应用 API 版本与桌面安装包要求是两件事。 |
| [插件开发指南](https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines) | 优先使用 Vault API，按 `normalizePath` 核对路径，不接受库外路径；不用 `eval`，不在 Vault 内生成临时参数笔记。 |
| [开发者政策：披露](https://docs.obsidian.md/Community+directory/Developer+policies#Disclosures) | 在 README 说明所需账号、微信网络请求、远程素材和代理。Agent 接口不新增监听端口或外部托管服务。 |

## 操作边界和异常恢复

`services/agent-cli.js` 和 `services/agent-publish.js` 是命令入口；`views/settings/agent-access.js` 在「AI/第三方服务 → 本机 CLI 授权」管理微信文章、浏览器、微信图片和飞书授权，默认关闭。微信 API 绑定「微信」页选择的默认公众号及 AppID；浏览器目标在预检时刷新认证，并绑定当前连接和平台账号。调用者不能通过命令选择微信账号。授权适用于能调用本机 CLI 的程序，不是某个 Agent 独享的身份验证。`confirm` 只能表达调用方的确认意图，不能证明是真人操作；Skill 需先向用户明确说明目标后取得同意。

预检只保留一张 5 分钟有效的内存票据，包含路径、原文、目标和授权身份，票据不落盘。文章复用弹窗的素材和策略服务；CLI 配额不足整单拒绝，不降级到单向投递。卡片按选页顺序生成，首图作封面。飞书只新建，不重绑、不转移所有权，不使用远程 Mermaid 渲染。浏览器桥目前提供账号名而非稳定用户 ID；写入前复核连接和账号名，不能区分同名账号。

仅当浏览器插件声明 `xPublishMode` 时开放 X。浏览器端 `prepareXPublishMode` 负责 `auto` 权限判断；长文由 `XArticleAdapter` 保存并读回草稿，Thread 由 `XAdapter` 生成需人工确认的计划，返回 `human_loop`。命令不会点击发送或在权限不明时自行切换方式。

上传素材与创建草稿不是原子操作。第一次写入前先持久化待核对锁；微信/飞书的确定成功回执后再清锁。浏览器 `accepted` 不是完成证明：持久化任务 ID 并阻止重投；`task` 逐平台核验，只有任务和全部平台均成功才自动解锁。失败、部分完成、人工确认或未知结果保留锁，由用户检查后手动解除。不得因 `accepted`、超时或本地保存失败重试。具体错误处理见 [Skill](../SKILL.md)。

## 类型检查与验证

`npm run typecheck` 覆盖项目 JavaScript、测试及声明文件，必须零错误。`scan:guard` 在 ESLint、Obsidian 风险扫描、源码体量检查前执行全量检查；`review:guard` 和 CI 沿用此门禁。Agent 接口用模拟桥和服务测试校验，不访问真实账号。生产账号端到端验收仍需用户单独授权。

## 真机验收清单（尚未完成）

1. 使用测试库和测试账号检查每类授权默认关闭；分别验证授权后成功、撤权和目标切换。
2. 对含封面、相同图片不同位置以及非默认选页的卡片运行 `plan`；修改笔记或切换浏览器连接后，旧票据必须拒绝。
3. 用户明确同意后仅在测试目标创建一次草稿；检查平台顺序、文案、第一图封面和异步任务完成。失败或未知结果不得再发送。
4. 在模拟环境覆盖超时、没有任务号、保存锁失败、重新加载后查询成功/失败、飞书同名文档和历史关联。不要在生产账号上用重复投递测试。
