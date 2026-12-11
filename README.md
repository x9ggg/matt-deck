# Matt Deck

[![CI](https://github.com/x9ggg/matt-deck/actions/workflows/ci.yml/badge.svg)](https://github.com/x9ggg/matt-deck/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/x9ggg/matt-deck)](https://github.com/x9ggg/matt-deck/releases/latest)

用 Matt skills 推进项目时，放在 Claude Code 或 Codex 桌面应用对话旁边的任务 Pane。

## 前置条件

- Node 22.18+（23.x 需 23.6+）。Deck 服务直接用 Node 运行 TypeScript 源码，运行期零第三方依赖。
- 使用 **GitHub Issues** 作为 Task Source 时需已安装并登录 `gh`（`gh auth status`），且仓库具有 GitHub remote；使用 **Local Markdown** 作为 Task Source 时无需 `gh` 或网络连接。

## 在 Claude Code 中安装与配置

```sh
claude plugin install matt-deck --marketplace x9ggg/matt-deck
```

安装后重启 Claude Code，在项目目录运行 `/matt-deck:configure`：

1. 自动从 `docs/agents/issue-tracker.md`（如有）预填 Task Source（GitHub Issues 或 Local Markdown，默认目录 `.scratch`），并列出本机可用的 Matt skills 供选定 Skill Source，写出 `.matt-deck/config.json`。
2. 按需在 `.claude/settings.local.json` 写入 `mcp__plugin_matt-deck_deck` 权限规则，避免权限钩子阻塞 Pane 读取。
3. 新开一个 Session，Pane 自动出现。

## 在 Codex 桌面应用中使用

### 一键托管安装（推荐）

```sh
curl -fsSL https://raw.githubusercontent.com/x9ggg/matt-deck/main/scripts/install-codex.sh | sh
```

脚本校验最新 GitHub Release 的 `SHA256SUMS` 与归档条目后部署到 `~/.matt-deck/plugin`，并执行 `node ~/.matt-deck/plugin/cli/codex.ts install` 注册 MCP 服务、配置技能 `$matt-deck-configure` 与 `UserPromptSubmit` 钩子。也支持从本地源码检出运行 `node matt-deck/plugin/cli/codex.ts install`。

装完后执行两步：

1. 在终端运行一次 `codex`，在 `Hooks need review` 中信任 Deck 的 `UserPromptSubmit` 钩子（用于发送 `$implement` 时自动登记 Occupancy）。
2. 重启 Codex 桌面应用，在已发送首条消息的 Session 中按 `⌘T` 或点标签栏“＋”选择 **Matt Deck**。未配置项目可点“配置这个项目”或发送 `$matt-deck-configure`。

### 升级、状态排查与卸载

```sh
# 托管安装原地升级（零宿主配置写入，无需重新信任钩子，升完重启桌面应用）
node ~/.matt-deck/plugin/cli/codex.ts update

# 只读检查安装模式、注册路径、技能与钩子状态
node ~/.matt-deck/plugin/cli/codex.ts status

# 撤销 Codex 宿主注册、配置技能与钩子（保留 ~/.matt-deck/deck.sqlite 与托管副本）
node ~/.matt-deck/plugin/cli/codex.ts uninstall
```

## 使用本地 Markdown 作为 Task Source

`.matt-deck/config.json` 配置示例：

```json
{
  "taskSource": { "type": "local-markdown", "path": ".scratch" },
  "skillSource": { "type": "directory", "path": "~/.claude/skills" }
}
```

- 兼容 Matt skills 本地布局：`<root>/<feature>/spec.md`（Spec）、`<root>/<feature>/map.md`（Map）、`<root>/<feature>/issues/<NN>-<slug>.md` 及根目录独立任务 `<root>/issues/<NN>-<slug>.md`。
- Task Status 仅由文件顶部显式 `Status:`（`done`、`closed`、`resolved`、`wontfix`）决定；Pane 严格只读任务文件。
- 不同 git worktree 各自拥有独立任务目录时状态隔离；将任务根目录设为指向同一实体目录的符号链接即可跨 worktree 与双宿主共享 Occupancy。

## 命令行只读排查

```sh
node ~/.matt-deck/plugin/cli/main.ts
```

在项目目录或其子目录运行，输出只读 JSON（`workspace`、`configured`、`config`、`stateFile`、`tasks`、`occupancies`），不创建或修改本机状态库。退出码：`0` 成功，`1` 未配置或读取失败，`2` 参数错误。
