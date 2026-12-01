---
name: configure
description: 首次配置 Matt Deck：为当前项目选定 Task Source 和 Skill Source，写入 `.matt-deck/config.json`，使其成为 Configured Project。
disable-model-invocation: true
---

# 配置 Matt Deck

为当前项目写出 Deck 的项目配置。Claude Code 和 Codex 读的是同一份，在哪个宿主里配置都一样。本技能在 Claude Code 里是 `/matt-deck:configure`，在 Codex 里是 `$matt-deck-configure`。

所有读写都经 Deck 服务（Claude Code 里是 MCP 服务 `deck`，Codex 里是 `matt_deck`）的工具完成：`deck_setup_survey` 摸底，`deck_write_config` 写出配置文件；以 Claude Code 为宿主时还有 `deck_allow_service`，写入允许 Deck 服务的权限规则。一次只问一个问题，把推荐答案放在最前面。

## 1. 摸底

调用 `deck_setup_survey`。它返回：

- `host`：Deck 服务所在的宿主，`claude-code` 或 `codex`。
- `existing`：现有配置。`{ configured: false }`；`{ configured: true, config }`；或配置文件存在但格式不对时的 `{ configured: true, problem }`。`host` 为 `codex` 且有 `config` 时还有 `hostCallsAskMatt` 和 `hostCallsImplement`：Codex 用 `$ask-matt` 调到的是不是现有 Skill Source 里的 `ask-matt`，用 `$implement` 调到的是不是其中的 `implement`。
- `taskSource`：从仓库的 Matt issue tracker 文档（`docs/agents/issue-tracker.md`）预填的 Task Source，没有文档时为 `null`。
  - `tracker`：文档标题里写的任务来源，标题里读不出时为 `null`。
  - `type`：对应的 Task Source 类型（`github-issues` 或 `local-markdown`），没有可预填的类型时为 `null`。
  - `type` 为 `local-markdown` 时：
    - `path`：文档唯一明确指向合法自定义相对目录时为该归一化目录，未指定目录时为默认 `.scratch`；文档出现多目录或非法路径时为 `null`。
    - `pathSource`：`'doc'`（来自文档）、`'default'`（默认 `.scratch`），或为 `null`（存在多目录或非法路径冲突）。
    - `pathEvidence`：`pathSource` 为 `'doc'` 时，文档里指向该目录的依据摘录。
    - `directoryState`：`path` 非空时该目录在当前 Workspace 的状态：`ready`（可用目录或指向目录的符号链接）、`missing`（尚未创建，属正常状态）、`broken-symlink`（断链）、`not-directory`（被文件占用）、`unreadable`（无权限）或 `failed`（读取失败）。
  - `conflict`：仅在需要向用户确认时出现：
    - `kind: 'multiple-doc-paths'`：文档出现多个目录（含 `candidates` 列表，每项带 `path`、`evidence`、`directoryState`；如有非法路径另带 `invalidPaths`；已有配置时另带 `existing`）。
    - `kind: 'invalid-doc-path'`：文档只指向了非法路径（含 `invalidPaths`、`defaultPath`、`defaultDirectoryState`；已有配置时另带 `existing`）。
    - `kind: 'existing-config'`：文档预填（`doc`）与 `.matt-deck/config.json` 里的现有配置（`existing`）在 Task Source 类型或本地目录上不一致。
- `localMarkdown`：默认本地 Markdown 目录 `.scratch` 的状态（`defaultPath`、`defaultDirectoryState`）；已有配置为 `local-markdown` 时，还含 `existingPath` 和 `existingDirectoryState`。
- `skillSources`：本机找到的 Matt skills，每份一项，可直接放进配置（`hostCallsAskMatt`、`hostCallsImplement` 不会写进去）。`host` 为 `codex` 时还包括 Codex 自己的技能目录：用户目录下的 `~/.codex/skills`，和项目里的 `.agents/skills`、`.codex/skills`，项目里这两项的路径相对项目根目录写，随仓库走。`host` 为 `codex` 时每项还有 `hostCallsAskMatt` 和 `hostCallsImplement`：Codex 用 `$ask-matt` 调到的是不是这份里的 `ask-matt`，用 `$implement` 调到的是不是这份里的 `implement`。两项都调得到的排在最前，其次是只调得到 `ask-matt` 的，再次是其余的，同一档里照找到的先后。
- `isServiceAllowed`：只在 `host` 为 `claude-code` 时有。本项目的 `.claude/settings.local.json` 里是否已有允许 Deck 服务工具的权限规则。

Deck 服务连不上时，告诉用户原因并停止。

## 2. 已有配置

`existing.configured` 为 `true` 时，把现有配置（或 `problem`）原样展示给用户，问是否修改。用户不改：`existing` 有 `config` 时跳到第 6 步；只有 `problem` 时停止，配置读不出来，Pane 用不了。用户要改就继续，写入时带 `replace: true`：

- Task Source 照第 3 步重新判定；已有配置与文档冲突时在第 3 步同时展示给用户确认，修改已有配置且选择本地 Markdown 时允许保持现有目录或改为其他相对路径。
- Skill Source 在第 4 步把 `existing.config.skillSource` 列进候选，通常排在最前、作为推荐项；`host` 为 `codex` 时有例外，见第 4 步。`existing` 只有 `problem` 时没有现有值，第 4 步只用 `skillSources`。

## 3. Task Source

Deck 支持两种 Task Source：

- **GitHub Issues**：`{ "type": "github-issues" }`
- **Local Markdown**：`{ "type": "local-markdown", "path": "<相对路径>" }`（默认 `.scratch`；路径必须相对 Workspace 根目录，使用 `/` 分隔，不能留空、不能有首尾空白或控制字符、不能用绝对路径、`~`、反斜杠、`//`、`.` 或 `..`）

按下面的顺序判定，一次只问一个问题，把推荐答案放在最前面：

1. **`taskSource` 带有 `conflict`**：不要静默采用任何一方，把冲突内容原样展示并请用户选择：
   - `conflict.kind` 为 `multiple-doc-paths`：告诉用户 `taskSource.doc`（`# Issue tracker: Local Markdown`）里出现了多个目录；逐项列出 `conflict.candidates`（路径、`evidence`、以及 `directoryState`），如有 `conflict.invalidPaths` 一并说明原因，如有 `conflict.existing` 一并列出。请用户选一个合法目录（或输入自定义相对路径；也可改选 GitHub Issues）。推荐项顺序：优先已在 `conflict.existing` 里的合法路径，其次是第一个 `directoryState` 为 `ready` 的候选，再次是第一个候选。
   - `conflict.kind` 为 `invalid-doc-path`：告诉用户 `taskSource.doc` 写的是 Local Markdown，但文档里指向的路径（列出 `conflict.invalidPaths` 的 `path`、`evidence` 和 `reason`）不是合法的 Workspace 相对路径。给出默认 `.scratch`（附 `defaultDirectoryState`）与 `conflict.existing`（如有），请用户确认采用 `.scratch`、保留现有配置、输入合法自定义相对路径，或改选 GitHub Issues。
   - `conflict.kind` 为 `existing-config`：同时展示文档预填 `conflict.doc`（含 `pathEvidence` 与 `directoryState`，如有）和现有配置 `conflict.existing`（含 `directoryState`，如有），请用户选择采用哪一个（选 Local Markdown 时也允许输入其他自定义相对路径）。
2. **`taskSource.type` 为 `github-issues`**（无 `conflict`）：
   - 首次配置（`existing.configured` 为 `false`）：直接采用 `{ "type": "github-issues" }`，告诉用户这是从 `taskSource.doc` 预填的，不再问。
   - 重跑修改（`existing.configured` 为 `true`）：说明 `taskSource.doc` 预填为 GitHub Issues，把 `{ "type": "github-issues" }` 放第一位作为推荐项，同时允许用户改选 Local Markdown（改选后再请用户确认 `.scratch` 或输入自定义相对路径）。
3. **`taskSource.type` 为 `local-markdown`**（`path` 非空且无 `conflict`）：
   - 说明预填出处：来自 `taskSource.doc` 的 `# Issue tracker: Local Markdown`；`pathSource` 为 `doc` 时附上 `pathEvidence`，为 `default` 时说明文档未指定自定义目录、默认采用 `.scratch`。
   - 说明 `directoryState`：`missing` 表示目录尚未创建，属正常情况（Pane 会显示空任务列表，建出任务文件后自动出现）；若为 `broken-symlink`、`not-directory`、`unreadable` 或 `failed`，明确提示该目录当前不可用并请用户决定是否仍用此路径、改用其他相对路径，或改选 GitHub Issues。
   - 首次配置（`existing.configured` 为 `false`）且 `directoryState` 为 `ready` 或 `missing`：直接采用 `{ "type": "local-markdown", "path": taskSource.path }`，告诉用户出处与目录状态，不再问。
   - 重跑修改（`existing.configured` 为 `true`）：把 `{ "type": "local-markdown", "path": taskSource.path }` 放第一位作为推荐项，同时允许用户确认沿用、输入新的自定义相对路径或改选 GitHub Issues。
4. **`taskSource.tracker` 有值而 `taskSource.type` 为 `null`**：告诉用户 `taskSource.doc` 里配置的是 `taskSource.tracker`，Deck 目前只支持 GitHub Issues 和 Local Markdown，然后停止，不写配置。
5. **`taskSource` 非 `null` 且 `taskSource.tracker` 为 `null`**，或 **`taskSource` 为 `null`**：
   - 先说明情况：文档 `taskSource.doc` 存在但从标题读不出任务来源，或仓库里没有 Matt 的 issue tracker 文档（`docs/agents/issue-tracker.md`）。
   - 请用户在 **GitHub Issues** 和 **Local Markdown** 之间选择（若项目用的是其他第三方任务来源，说明 Deck 目前只支持这两种后停止，不写配置）：
     - 推荐项放最前：重跑修改且 `existing` 有 `config` 时，现有 Task Source 排最前；否则若 `localMarkdown.defaultDirectoryState` 为 `ready`，说明仓库里已有 `.scratch` 目录并把 Local Markdown 排最前；否则把 GitHub Issues 排最前（`git remote -v` 不指向 GitHub 时一并说明）。
   - 用户选 **Local Markdown** 后，再请用户确认目录路径：
     - 已有本地 Markdown 配置时，把 `localMarkdown.existingPath`（附 `existingDirectoryState`）放最前，其次为 `.scratch`（如不同）；否则把 `.scratch`（附 `localMarkdown.defaultDirectoryState`）放最前，并允许用户输入自定义相对路径。
     - 若选定目录已知为 `broken-symlink`、`not-directory`、`unreadable` 或 `failed`，向用户说明原因并确认后再继续。

## 4. Skill Source

Skill Source 选定后，Deck 展示和 agent 执行都用这一份；要改就重跑配置。

候选是 `skillSources`。修改已有配置时，现有的 `skillSource` 也是候选；它不在 `skillSources` 里时也加进候选：同一份可能以别的名字列在候选里，也可能本机没有它，不要说成是哪一种。现有的排在哪：

- 通常把它排在候选最前，它是推荐项。
- 修改已有配置、`host` 为 `codex` 时，按下面的顺序看，第一条成立的为准：
  1. `existing.hostCallsAskMatt` 和 `existing.hostCallsImplement` 都为 `true`：照常把现有的排在最前，它是推荐项。
  2. `skillSources` 里至少有一项的 `hostCallsAskMatt` 和 `hostCallsImplement` 都为 `true`：候选照 `skillSources` 的先后列，第一项（两项都调得到的）是推荐项。
  3. `existing.hostCallsAskMatt` 为 `false`，`skillSources` 里至少有一项的 `hostCallsAskMatt` 为 `true`：候选照 `skillSources` 的先后列，第一项（调得到 `ask-matt` 的）是推荐项。
  4. 其余情况：照常把现有的排在最前，它是推荐项。

  照 `skillSources` 的先后列时（第 2、3 条），现有的不提到最前：它在 `skillSources` 里（`type` 相同，`path` 或 `name` 也相同）的留在原来的位置，不在的加在候选末尾。不论排在哪，都标明它是“现有的”。

列候选时：

- 候选只有一项：提议它，请用户确认。
- 有多项：全部列出，请用户选一份。
- `host` 为 `codex` 时：
  - 第一项是推荐项。
  - 每项都分别标出 Codex 调不调得到它的 `ask-matt` 和 `implement`：候选看它的 `hostCallsAskMatt` 和 `hostCallsImplement`；修改已有配置时现有的 `skillSource` 看 `existing.hostCallsAskMatt` 和 `existing.hostCallsImplement`，不论它排在哪、在不在 `skillSources` 里。
  - 调不到的照列，由用户选，并告诉用户各自的影响：调不到 `ask-matt` 的，选了它，Codex 的 Pane 里“我现在该做什么”用不了；调不到 `implement` 的，选了它，“执行”和“接管”用不了。别的技能能不能“预填”，Pane 按 Codex 调不调得到那个技能各自判断，不受这两项影响。
- 为空：告诉用户本机没找到 Matt skills（含 `ask-matt` 技能的位置），请用户给出一个技能目录；确认 `<目录>/ask-matt/SKILL.md` 存在后，记为 `{ "type": "directory", "path": "<目录>" }`，用户目录下的路径写成 `~/...`。用户给不出就停止。

## 5. 写入

调用 `deck_write_config`，参数为 `{ "config": { "taskSource": ..., "skillSource": ... } }`：

- `taskSource` 为 `{ "type": "github-issues" }` 或 `{ "type": "local-markdown", "path": "<相对路径>" }`。
- `skillSource` 用选定的那一项。
- Deck 服务只写每个来源的 `type` 和 `path` 或 `name`，摸底附带的字段（如 `doc`、`tracker`、`pathSource`、`pathEvidence`、`directoryState`、`conflict`、`hostCallsAskMatt`、`hostCallsImplement`）不会写进配置；`local-markdown` 的 `path` 末尾斜杠会自动归一化。
- 第 2 步用户同意修改时加 `"replace": true`。

若工具因本地 Markdown 路径校验报错，把错误原文告诉用户并请其重新给出合法的 Workspace 相对路径（用户放弃则停止）；其他报错把原文告诉用户并停止。

写入成功后告诉用户：配置在 `.matt-deck/config.json`，提交进仓库后随仓库走。

## 6. 权限规则

`host` 为 `codex` 时跳过这一步，直接到最后一句：权限规则只对 Claude Code 有意义，Codex 下也没有 `deck_allow_service`。

Pane 的每次读取都是对 Deck 服务工具的一次调用。项目里没有允许这些工具的权限规则时，每次调用都要先经过 Session 的权限钩子；钩子等人批准的环境里（例如 cmux），Pane 会迟迟不出现，每次刷新都要等。

`isServiceAllowed` 为 `true`：规则已经在，不用问。

否则把下面三点告诉用户，问是否写入：

- 写入的位置是本项目的 `.claude/settings.local.json`，只在本机生效，不随仓库走。
- 写入的规则是 `mcp__plugin_matt-deck_deck`，文件里已有的内容保留。
- 之后本项目里 Deck 服务的所有工具都不再逐次询问，agent 调用时也一样。

用户同意就调用 `deck_allow_service`；工具报错时把原文告诉用户。用户不同意就不写，并说明：Pane 读取迟迟不返回时，可以再运行一次本技能补上。

最后告诉用户怎么看到 Pane：`host` 为 `claude-code` 时，新开一个 Session，Pane 会自动出现；`host` 为 `codex` 时，在 Pane 上点“刷新”，或从 Session 的标签页菜单打开 Matt Deck。
