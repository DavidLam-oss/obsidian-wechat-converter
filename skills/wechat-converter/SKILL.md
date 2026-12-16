---
name: wechat-converter
description: 通过桌面 Obsidian CLI 检查 Wechat Converter 授权、预检指定笔记，并经用户确认后在默认微信公众号新建一篇草稿。用于用户要求将 Vault 内 Markdown 笔记同步到微信草稿箱；不适用于覆盖、公开发布、群发或多平台分发。
---

# 从 Obsidian 笔记新建微信草稿

这是本机 CLI 工作流，不是 MCP 服务。仅操作用户指定的现有 Markdown 笔记。插件会处理排版和上传，无需读取笔记全文、插件私有设置或公众号密钥。不要自行开启授权、变更默认账号、修改笔记或清理草稿关联。

## 先预检

1. 确认目标仓库名或 ID，以及库内完整路径（含 `.md`）。有歧义就询问用户。路径使用 `/`，不接受绝对路径、隐藏目录、配置目录、`.` 或 `..` 路径段。使用独立参数传值，避免把路径拼进可执行脚本。
2. 先运行 `status`。仅当 `ok` 和 `enabled` 均为 `true`，且 `busy` 和 `needsVerification` 均为 `false` 时继续。命令不可用时，提示用户检查新版桌面安装包、CLI 注册、目标仓库与插件是否已启用，不改用脚本注入或其他发布渠道。
3. 运行 `prepare`，仅在 `ok: true` 且 `status: "prepared"` 时继续。检查返回的 `path` 与请求完全一致。预检不上传，不代表封面、素材、网络或微信授权已验证成功。

```sh
obsidian vault="写作库" wechat-converter:status
obsidian vault="写作库" wechat-converter:prepare path="文章/示例.md"
```

## 确认后写入一次

向用户说明仓库、笔记路径以及 `prepare` 返回的 `account`，明确询问是否允许上传素材并新建草稿。用户只要求检查或预检时，到此停止。不要展示或持久化 `ticket`。每次重新预检都会替换上次编号，重新加载插件也会使它失效。

得到本次明确确认后，在 `expiresInSeconds` 内（当前 300 秒）使用相同仓库、相同路径和最新编号执行一次。`confirm` 是无值标志。不要并发写入或自动重试。

```sh
obsidian vault="写作库" wechat-converter:draft path="文章/示例.md" ticket="本次返回的编号" confirm
```

## 按 JSON 回执报告

- 仅 `ok: true` 且 `status: "draft_saved"` 可报告“微信已保存草稿，未公开发布”。`needsReview: true` 提醒核对素材、占位图和排版。`associationSaved: false` 表示本地关联未确认写入，不能因此再次创建草稿。
- `NEEDS_VERIFICATION`、`needsVerification: true`、写入超时、断线、无有效 JSON：停止，请用户人工核对公众号草稿箱。若插件仍提示待核对，核对后由用户在「微信」页关闭再开启「允许本机 CLI 新建微信草稿」解除阻止。此动作不删除微信草稿，也不能判定上次是否成功。
- `BUSY`：已有任务进行中，停止并等待。`NOT_AUTHORIZED`：请用户检查插件微信设置、默认账号和本机授权。`DRAFT_EXISTS`：已有本地关联，改由用户在插件界面核对或更新。
- `INVALID_NOTE`、`EMPTY_NOTE`：请用户检查路径和正文。`COVER_REQUIRED`：需可用的 `cover` 或正文首图；显式指定但失效的封面需要修正。`RENDER_UNAVAILABLE`：请用户检查插件预览能否正常渲染。
- `PREPARE_AGAIN`、`CONFIRM_REQUIRED`：不得绕过确认；重新预检并再次征得同意。`PREPARATION_FAILED` 或其他异常：停止，说明阶段和错误码，素材可能已上传，不能推断已保存草稿。

有关权限边界、NoteToMP 对比和官方依据，见 [接口设计](references/agent-design.md)。
