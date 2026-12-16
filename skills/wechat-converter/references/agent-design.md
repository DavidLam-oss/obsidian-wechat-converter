# Issue 71：本机 Agent 与微信草稿接口的选择

调研日期：2026-12-16。范围为 [Issue #71](https://github.com/DavidLam-oss/obsidian-wechat-converter/issues/71) 的 Agent 操作入口：指定单篇笔记，在一个已授权公众号新建草稿。未提供通用 MCP 服务、自动群发或公开发布接口。

## NoteToMP 实际做法

核对本机 `note-to-mp` 2.4.4 的 `manifest.json` 和 `main.js`：`pub` 通过 `addCommand` 注册，读取当前 Markdown 文件并打开 `NotePubModal`；`batch-pub` 从当前参数笔记读取「发布列表」「合并发布」「公众号」，最多取 8 篇。相关位置是该版本 `main.js` 第 128095、131024、131040 行。未在该版本看到独立 MCP 服务注册。

[NoteToMP 说明](https://github.com/sunbooshi/note-to-mp#agent-支持) 链接到独立的 [note-pub-skill](https://github.com/sunbooshi/note-pub-skill/blob/HEAD/SKILL.md)。它先 `obsidian open`，再用 `obsidian command id=note-to-mp:pub` 或 `note-to-mp:batch-pub` 触发普通命令。CLI 成功只说明命令已触发。我们保留“独立 Skill + 官方 CLI”的结构，但不依赖当前标签页或额外参数笔记，以免切换焦点后误传另一篇文章。

## 官方依据与实现选择

| 依据 | 本插件的选择 |
| --- | --- |
| [Plugin.registerCliHandler](https://docs.obsidian.md/Reference/TypeScript+API/Plugin/registerCliHandler) 与 [官方类型声明](https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts) | API 自 1.12.2 提供，命令 ID 必须全局唯一。使用 `wechat-converter:status`、`:prepare`、`:draft` 三个子命令；异步处理器返回 JSON 字符串。桌面端按方法是否存在注册，旧版和移动端仍可用原 UI。 |
| [Obsidian CLI](https://help.obsidian.md/cli) | 官方建议桌面安装包 1.12.7+ 并手动注册 CLI。`vault=` 放在命令前，`path=` 精确定位笔记，`confirm` 是布尔标志。应用 API 版本与桌面安装包要求是两件事。 |
| [插件开发指南](https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines) | 优先使用 Vault API，按 `normalizePath` 核对路径，不接受库外路径；不用 `eval`，不在 Vault 内生成临时参数笔记。 |
| [开发者政策：披露](https://docs.obsidian.md/Community+directory/Developer+policies#Disclosures) | 在 README 说明所需账号、微信网络请求、远程素材和代理。Agent 接口不新增监听端口或外部托管服务。 |

## 操作边界和异常恢复

`services/agent-cli.js` 是命令入口；`views/settings/wechat-tab.js` 提供默认关闭的授权，绑定默认账号和 AppID。调用者不能通过命令指定其他账号。授权适用于能调用本机 CLI 的程序，不是某个 Agent 独享的身份验证。`confirm` 只能表达调用方的确认意图，不能证明是真人操作；Skill 需先向用户明确确认。

预检只保留一个 5 分钟有效的内存计划，包含笔记路径、原文和账号信息。写入重新校验笔记与授权，使用原生渲染和与弹窗相同的微信草稿服务，但禁用目录清理。预检不锁定附件、远程资源或主题；不要将其视为视觉验收。

上传素材与创建草稿不是原子操作。创建前先保存待核对标记，微信返回有效草稿标识后再保存本地关联并清除标记。草稿已保存但本地关联保存失败时，必须单独报告，不能重复创建。标记用于防止不明结果下盲目重试，不是跨设备去重保证。具体错误处理见 [Skill](../SKILL.md)。

## 真机验收清单（尚未完成）

1. 使用测试仓库和测试公众号，确认默认未授权；开启后检查 `status`。切换默认账号后再确认授权失效。
2. 对有封面、含空格路径的笔记运行 `prepare`，切换活动标签页，确认预检目标不随焦点变化。修改正文后，旧编号应无法写入。
3. 用户明确同意后创建一篇测试草稿。在公众号后台核对标题、封面、图文和公式；确认没有公开发布，资源目录未清理。再次预检同一笔记应被本地关联阻止。
4. 在模拟环境覆盖超时、无草稿标识、保存关联失败和重新加载后的待核对状态。不要在生产公众号上以重复投递方式测试。
