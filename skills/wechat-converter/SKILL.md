---
name: wechat-converter
description: 通过桌面 Obsidian CLI 检查 Wechat Converter 授权、预检指定笔记，并经用户确认后新建微信草稿、浏览器平台草稿、小红书图文卡片或飞书文档。
---

# 从 Obsidian 笔记安全投递

这是本机 CLI 工作流，不是 MCP 服务。仅操作用户指定的现有 Markdown 笔记。插件会处理排版和上传，无需读取笔记全文、插件私有设置或账号密钥。不要自行开启授权、变更账号、修改笔记或清理草稿关联。各渠道权限在「AI/第三方服务 → 本机 CLI 授权」分别开启，默认关闭；能调用本机 Obsidian CLI 的程序都能使用已开启权限。

## 先预检

1. 确认目标仓库名或 ID，以及库内完整路径（含 `.md`）。有歧义就询问用户。路径使用 `/`，不接受绝对路径、隐藏目录、配置目录、`.` 或 `..` 路径段。使用独立参数传值，避免把路径拼进可执行脚本。
2. 先运行 `status`。有 `pendingTaskId` 时先查询任务；`needsVerification: true` 时停止写入并让用户核查。`enabled` 表示默认公众号授权；微信卡片/贴图还需要 `imagesEnabled`，飞书要求 `feishuEnabled`，多平台文章及小红书卡片要求 `browserEnabled`。
3. 微信文章用 `prepare`，其余渠道用 `plan`。每次只选一条预检命令。预检不上传，但可能渲染卡片、读远程素材和刷新登录状态。只接受 `ok: true`、`status: "prepared"` 且路径和目标完全匹配的结果。
4. 浏览器文章只选择 `platforms` 返回的目标，平台 ID 用英文逗号分隔，配额不足不裁剪。X 默认 `xMode=auto`，有权限时准备长文草稿，否则准备 Thread；不能判断时停止。用户也可明确指定 `article` 或 `thread`。不代用户点击发布。

```sh
obsidian vault="写作库" wechat-converter:status
obsidian vault="写作库" wechat-converter:prepare path="文章/示例.md"
obsidian vault="写作库" wechat-converter:platforms
obsidian vault="写作库" wechat-converter:plan path="文章/示例.md" kind=article platforms=zhihu,x xMode=auto
obsidian vault="写作库" wechat-converter:plan path="文章/示例.md" kind=xiaohongshu pages=1,2,3
obsidian vault="写作库" wechat-converter:plan path="文章/示例.md" kind=wechat-cards pages=1,2
obsidian vault="写作库" wechat-converter:plan path="文章/示例.md" kind=wechat-sticker pages=2,1
obsidian vault="写作库" wechat-converter:plan path="文章/示例.md" kind=feishu
```

## 确认后写入一次

向用户说明仓库、路径、平台/账号和素材数量，明确询问是否允许这一次上传和新建草稿/飞书文档。用户只要求检查或预检时，到此停止。不要展示或持久化 `ticket`。每次重新预检都会替换上次编号，重新加载插件也会使它失效。

得到本次明确确认后，在 `expiresInSeconds` 内（当前 300 秒）使用相同仓库、相同路径和最新编号执行一次。`prepare` 仅接 `draft`；`plan` 仅接 `sync`。二选一，`confirm` 是无值标志。不要并发写入或自动重试。

```sh
obsidian vault="写作库" wechat-converter:draft path="文章/示例.md" ticket="本次返回的编号" confirm
obsidian vault="写作库" wechat-converter:sync path="文章/示例.md" ticket="本次返回的编号" confirm
```

## 按 JSON 回执报告

- 仅 `status: "draft_saved"`、`"document_created"` 可分别报告微信草稿、飞书新文档已保存。浏览器 `accepted` 只代表接单，不能称草稿已保存；查询 `wechat-converter:task id="任务编号"`，仅任务和所有平台均成功时才报告草稿已保存。
- `PENDING_TASK` 时用 `obsidian vault="写作库" wechat-converter:task id="上次 syncId"` 查询原任务。仍在排队或处理中时只报告进度。不重复提交。`human_loop` 表示仍需本人操作，并非已发布。只有完整核验成功时自动解锁。
- `needsReview: true` 时提醒用户复核素材；`associationSaved: false` 表示微信本地关联保存失败，不能因此重发。
- `NEEDS_VERIFICATION`、`needsVerification: true`、写入超时、断线、无有效 JSON：停止，核对对应任务、公众号草稿箱或飞书文件夹。不要重发。
- `BUSY`：已有任务进行中，停止并等待。`NOT_AUTHORIZED`：请用户检查「AI/第三方服务」中的本机授权，微信草稿还需检查「微信」页的默认公众号。`DRAFT_EXISTS`：已有本地关联，改由用户在插件界面核对或更新。
- `INVALID_NOTE`、`EMPTY_NOTE`：请用户检查路径和正文。`COVER_REQUIRED`：需可用的 `cover` 或正文首图；显式指定但失效的封面需要修正。`RENDER_UNAVAILABLE`：请用户检查插件预览能否正常渲染。
- `PREPARE_AGAIN`、`CONFIRM_REQUIRED`：不得绕过确认；重新预检并再次征得同意。`PREPARATION_FAILED` 或其他异常：停止，说明阶段和错误码，素材可能已上传，不能推断已保存草稿。

卡片/贴图序号从 1 开始，省略时全选。按指定顺序保留不同页，即使画面相同；小红书首张作封面。飞书只新建，不覆盖、重绑或转移文档。用户人工核对后可在「AI/第三方服务 → 本机 CLI 授权」解除阻止；微信文章需关闭再开启草稿授权。有关权限边界和官方依据，见 [接口设计](references/agent-design.md)。
