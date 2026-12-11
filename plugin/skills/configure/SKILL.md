---
name: configure
description: 首次配置 Matt Deck：为当前项目选定 Task Source 和 Skill Source，写入 `.matt-deck/config.json`，使其成为 Configured Project。
disable-model-invocation: true
---

# 配置 Matt Deck

经 Deck 服务工具（Claude Code 为 `deck`，Codex 为 `matt_deck`）为当前项目写出 `.matt-deck/config.json`。一次只问一个问题，把推荐项放在最前面。

## 1. 摸底与现有配置

调用 `deck_setup_survey`。服务不可达时告知原因并停止。

若 `existing.configured` 为 `true`，先原样展示 `existing.config`（或 `existing.problem`）并询问是否修改：
- 不修改：有 `config` 时跳到第 4 步；只有 `problem` 时说明配置损坏、Pane 无法使用并停止。
- 修改：继续第 2–3 步，写入时传 `replace: true`。

## 2. 选定 Task Source

直接按 `taskSourceDecision` 分支执行（支持 `{ "type": "github-issues" }` 与 `{ "type": "local-markdown", "path": "<相对路径>" }`，默认 `.scratch`）：

- `auto-adopt`：直接采用 `value`，告知预填自 `doc`（`local-markdown` 一并说明路径来源与 `directoryState`，`missing` 属正常待建状态），不再提问。
- `stop-unsupported`：告知 `doc` 配置的是 `tracker`，Deck 目前只支持 GitHub Issues 和 Local Markdown，停止且不写配置。
- `ask-conflict`：不静默覆盖，按 `conflict.kind`（`multiple-doc-paths`、`invalid-doc-path`、`existing-config`）原样列出候选路径、依据、非法原因与现有配置，把 `recommended` 放最前请用户选定（也可输入其他合法相对路径或改选另一来源）。
- `ask-unusable-directory`：明确提示 `value.path` 当前处于不可用状态 `directoryState`，请用户决定沿用、改为其他相对路径或改选 GitHub Issues。
- `ask-rerun`：把 `recommended` 放最前作为推荐项，允许确认沿用、输入新的相对路径或在 GitHub Issues 与 Local Markdown 之间切换。
- `ask-choose-type`：说明缺少或未能从 `doc` 标题读出任务来源，按 `recommendedType` 把推荐项放最前请用户在 GitHub Issues 和 Local Markdown 之间选择；选 Local Markdown 后以 `recommendedLocalPath`（附 `recommendedLocalDirectoryState`，不可用时先提示确认）为推荐项确认相对路径。

## 3. 选定 Skill Source 与写入

直接按已排好序的 `skillSourceChoices`（首项 `isRecommended: true` 为推荐项，`isExisting: true` 标明“现有的”）展示：

- 为空：请用户提供一个含 `<目录>/ask-matt/SKILL.md` 的技能目录（家目录下写 `~/...`），确认存在后作为 `{ "type": "directory", "path": "<目录>" }`；给不出则停止。
- 非空：只有一项时提议确认，多项时全列供选。`host` 为 `codex` 时逐项标出 `hostCallsAskMatt` 与 `hostCallsImplement`，并说明调不到 `ask-matt` 时“我现在该做什么”不可用、调不到 `implement` 时“执行”和“接管”不可用。

选定后调用 `deck_write_config`（修改已有配置时传 `replace: true`）。若因路径校验报错，原样告知并请用户重输合法相对路径（放弃则停止）；其他报错原样告知并停止。成功后说明配置已写入 `.matt-deck/config.json`。

## 4. 权限规则与打开方式

- `host` 为 `claude-code` 且 `isServiceAllowed` 为 `false` 时，说明将向本机 `.claude/settings.local.json` 写入 `mcp__plugin_matt-deck_deck`（保留原有内容，使本项目内 Deck 服务工具不再逐次询问），征得同意后调用 `deck_allow_service`。
- 最后提示打开方式：`claude-code` 新开一个 Session 自动出现 Pane；`codex` 在 Pane 点“刷新”或从 Session 标签页菜单打开 Matt Deck。
