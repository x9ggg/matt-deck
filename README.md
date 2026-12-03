# Matt Deck

[![CI](https://github.com/x9ggg/matt-deck/actions/workflows/ci.yml/badge.svg)](https://github.com/x9ggg/matt-deck/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/x9ggg/matt-deck)](https://github.com/x9ggg/matt-deck/releases/latest)

用 Matt skills 推进项目时，放在 Claude Code 或 Codex 桌面应用对话旁边的任务 Pane。

## 安装

```sh
claude plugin install matt-deck --marketplace x9ggg/matt-deck
```

这一行把本仓库加为插件源（marketplace 名为 `matt-deck`），再从中装上 Deck。装完重启 Claude Code 即可，不需要 `npm install` 或构建。

已经在 Claude Code 里的话，也可以分两步：

```
/plugin marketplace add x9ggg/matt-deck
/plugin install matt-deck@matt-deck
```

### 前置条件

- Node 22.18 或更高（23.x 需 23.6 或更高）。Deck 服务直接用 Node 运行 TypeScript 源码。本地开发与测试还需仓库根目录的开发依赖（`jsdom` 要求 Node 22.x 为 22.22.2+、24.x 为 24.15+ 或 26+；CI 覆盖 Node 22 / 24 / 26）。
- **使用 GitHub Issues 作为 Task Source 时**：`gh` 已安装并已登录（`gh auth status`），且 Workspace 具备指向 GitHub 的 git remote。使用本地 Markdown 作为 Task Source 时，运行期不需要 `gh`、GitHub remote 或网络连接。
- 首次通过 `claude plugin` 拉取插件源、从 GitHub 克隆本仓库，或使用 Codex 一键安装脚本与 `codex.ts update` 时，本机需能访问 GitHub（安装完成后，本地 Markdown 项目可完全离线使用）：
  - Codex 一键安装脚本（`scripts/install-codex.sh`）依赖系统自带的 `curl`、`tar`、`awk` 与 `shasum`（或 `sha256sum`），通过 `curl` 下载并**自动遵循** `HTTPS_PROXY`、`ALL_PROXY` 等代理环境变量。
  - `codex.ts update` 使用 Node 内置 `fetch`（需系统有 `tar`），在代理环境下需在 Node 22.21+ / 24.5+ / 26+ 设置 `NODE_USE_ENV_PROXY=1` 才会读取 `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY`，且不支持 `ALL_PROXY`（如 SOCKS5）；使用 `ALL_PROXY` 时可直接重跑一键安装脚本完成升级。

## 首次配置一个项目

Pane 只在 Configured Project 里出现，也就是仓库根目录有 `.matt-deck/config.json` 的项目。在项目里打开 Claude Code，运行：

```
/matt-deck:configure
```

配置技能会先调用 `deck_setup_survey` 摸底：

- 从仓库的 `docs/agents/issue-tracker.md` 预填 Task Source：标题为 `# Issue tracker: GitHub` 时预填 GitHub Issues；标题为 `# Issue tracker: Local Markdown` 时预填本地 Markdown，并自动采用文档唯一明确指向的合法相对目录（未指定时默认 `.scratch`）。若文档出现多个目录、非法路径，或文档与现有 `.matt-deck/config.json` 冲突，配置技能不会静默覆盖，而是把冲突详情与目录状态一并列出由你确认。
- 没有 `docs/agents/issue-tracker.md` 或标题未写明来源时，由你在 **GitHub Issues** 与 **Local Markdown** 之间选择（若项目已有 `.scratch` 目录且尚无配置，会优先推荐本地 Markdown）；Deck 目前只支持这两种 Task Source。
- 本地 Markdown 的任务目录尚未创建（`missing`）属正常状态，可直接完成配置，Pane 打开后显示空列表，建出任务文件后自动出现；若目录处于断链、非目录或无权限状态，配置技能会明确提示后再由你确认。
- 在本机找出 Matt skills 供你选作 Skill Source，最后经 `deck_write_config` 写出只含 `taskSource` 和 `skillSource` 的 `.matt-deck/config.json`。把它提交进仓库，配置就随仓库走。

最后它会问你，要不要在本项目的 `.claude/settings.local.json` 里加一条权限规则 `mcp__plugin_matt-deck_deck`，允许 Deck 服务的工具不再逐次询问。Pane 的每次读取都是对这些工具的调用；没有这条规则时，Session 里等人批准的权限钩子（例如 cmux 注入的）会让 Pane 每次读取都等上一两分钟。

之后新开一个 Session，Pane 会自动出现。

Skill Source 是目录时，Pane 的“技能”列出目录里的全部技能，包括不属于 Matt skills 的；只想看 Matt skills，就把 Skill Source 选成 Matt skills 的插件。这要先装上 Matt skills 的插件，它才会出现在配置技能的候选里；已经配置过的项目重跑 `/matt-deck:configure`，在配置技能问是否修改时选择修改。

## 使用本地 Markdown 作为 Task Source

Deck 原生支持本地 Markdown 作为第二种 Task Source（架构决策见 [ADR-0004](docs/adr/0004-one-task-source-per-project.md) 与 [ADR-0007](docs/adr/0007-local-markdown-task-source.md)），直接兼容未改动的 Matt skills 本地模板，无需 `gh`、无需 GitHub remote，可完全离线使用。

### 配置形状与路径边界

`.matt-deck/config.json` 中的 `taskSource` 写作：

```json
{
  "taskSource": {
    "type": "local-markdown",
    "path": ".scratch"
  },
  "skillSource": {
    "type": "directory",
    "path": "~/.claude/skills"
  }
}
```

- `path` 是相对 Workspace 根目录的 POSIX 路径（默认 `.scratch`，写入与读取时会自动去掉末尾 `/`）。
- Deck 拒绝空字符串、首尾空白、控制字符、反斜杠（`\`）、Windows 盘符前缀、绝对路径（`/…`）、家目录简写（`~`）、空段（`//`），以及 `.` 或 `..` 路径段。
- 允许配置的根目录本身是符号链接（见下面“多 worktree 隔离与软链共享”）；根目录之下只枚举约定层级的普通目录和普通文件，跳过子级符号链接并给出解析诊断。

### 目录结构、Task Key 与 Deck 扩展约定

| 路径位置 | 来源约定 | 种类（`kind`） | 稳定 Task Key | 说明 |
| --- | --- | --- | --- | --- |
| `<root>/<feature>/spec.md` | Matt skills（`to-spec` / `to-tickets`） | `spec` | `<feature>/spec` | Spec 容器，即使尚无 Child Task（`0/0`）也展示且不触发 Pending Closeout |
| `<root>/<feature>/map.md` | Matt skills（`wayfinder`） | `map` | `<feature>/map` | Map 容器 |
| `<root>/<feature>/issues/<NN>-<slug>.md` | Matt skills（`to-tickets` / `wayfinder`） | `task` | `<feature>/<NN>` | 支持 `<NN>.md`；有容器时归属同目录容器，无 `spec.md`/`map.md` 时作为独立 Task |
| `<root>/issues/<NN>-<slug>.md` | **Deck 扩展约定** | `task` | `issues/<NN>` | 根目录独立 Task（默认无上级容器，除非显式声明 `Parent:`；用于分诊落地的单张 Task） |

- **Task Key 稳定性**：`<NN>` 按数值归一化为至少两位数字（如 `1`、`01` 都归一为 `01`，`100` 保持 `100`），展示时直接写 `<feature>/01`、`auth/spec`、`issues/01`（不加 `#`）。修改标题或文件名 slug 后缀（例如 `01-login.md` 改为 `01-oauth.md`）不改变 Task Key，原有 Occupancy 与执行回报保持关联；修改 `<feature>` 目录名或编号视为新 Task，同一作用域内的编号不可复用。
- **同号碰撞保护**：同一作用域出现多个归一到同一编号的文件（例如 `01-a.md` 与 `01-b.md`，或 `1-a.md` 与 `01-b.md`）时，Deck 会记录 `duplicate-task-number` 诊断并列出冲突路径，同时从可执行列表剔除该键、拒绝对其登记 Occupancy 或回报，并抑制对应 Spec 的 Pending Closeout。

### 显式 `Status:` 关闭词与解析约定

- **显式关闭状态**：Deck **只**根据文件顶部的 `Status:` 字段（支持 `Status:`、`**Status:**`、`**Status**:`、带前导 `- ` / `* ` 的元数据行，以及 YAML frontmatter 的 `status:`）判定 Task Status 是否关闭。关闭词不区分大小写，允许附带半角或全角括号备注（如 `done (merged)`、`wontfix（超出范围）`）：
  - `resolved`、`wontfix`（Matt skills 模板写法）
  - `done`、`closed`（**Deck 约定**，补足 Matt skills 模板中未定义的普通 Task 关闭词）
  - 其余取值或省略 `Status:` 均视为开着。**把验收勾选项全部勾成 `- [x]` 或写下 `## Answer` 绝不会自动关闭 Task**。
- **分区与围栏隔离**：代码围栏（```` ``` ```` / `~~~`）、引文（`>`）、`## Answer` 与 `## Comments`（及其子标题）不会污染顶部元数据、阻塞关系或验收条件，且 `## Answer` 与 `## Comments` 不并入详情页的“描述”。
- **Wayfinder 与 Triage 标签**：
  - `Type: <type>`（如 `research`、`prototype`、`grilling`、`task`）映射为可见标签 `wayfinder:<type>`。
  - `Status: claimed`（可带括号备注）投影为可见标签 `claimed`；它只表示 Task Source 里的事实，**不伪造 Occupancy，Deck 也绝不反写任何 Markdown 文件**。
  - 读取仓库 `docs/agents/triage-labels.md` 中的五角色标签映射（未配置时默认 `needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`）；无 Occupancy 且带分诊等待标签的打开 Task 进入“阻塞”。
- **双容器归属**：同一个 `<feature>` 目录下同时存在 `spec.md` 与 `map.md` 时，两个容器都会展示；子项按以下优先级归属：
  1. 显式声明 `Parent:` / `Part of:` / `## Parent`（`Parent: None` 表示独立 Task）；
  2. 带有 `Type:`（或 `wayfinder:*` 标签）归属 `<feature>/map`；
  3. 具备普通实现结构（`## Acceptance criteria`、验收勾选项、`## What to build` 等实现小节，或 triage 标签，且不含孤立的 `## Answer` / `Status: claimed`）归属 `<feature>/spec`；
  4. 仍无法判定（或显式 `Parent:` 无效/多个/指向自身/命中碰撞键）时，产生 `ambiguous-parent` 诊断、将 `parent` 留空，并**抑制 `<feature>/spec` 的 Pending Closeout**。
- **Blocking Edge**：读取 frontmatter、顶部元数据或 `## Blocked by` 小节，识别 `None` / `None (can start immediately)` / `N/A` / `-` / `—` / `无` 为无阻塞；支持跨作用域 Task Key（`billing/01`）、归一化相对路径（`./01-login.md`、`../other/issues/01-api.md`、`.scratch/...`）、同作用域文件名干（`01-login`）、同作用域编号（`01`、`#01`、`01 (标题)`、`01: 标题`）、同作用域容器简写（`spec` / `map`）以及同作用域唯一标题兜底。解锁统一以阻塞者关闭为准；引用缺失、重名、指向自身或命中碰撞键时给出诊断，并将该打开的 Task 留在“阻塞”分组、禁止进入“可执行”。
- **更新时间与关闭时间**：`updatedAt` 优先取显式合法的 ISO-8601 `Updated:` / `updated_at`，否则取文件 `mtime`；`closedAt` **仅**在已关闭且有显式合法 `Closed:` / `closed_at` 时有值，否则为 `null`（绝不拿 `mtime` 充当关闭时间）。

### 执行提示词、手敲钩子与详情路径

- **Execute Prompt**：Deck 预填给 `implement` 技能的是该 Task 的 Workspace 相对路径（路径含空白、引号、反斜杠或全角标点时自动用双引号包裹并转义），契合 Matt skills 直接读文件的约定；提示词里要求回报给 `deck_report` 的参数则是稳定的 Task Key（如 `task "auth/01"`）。Pending Closeout 的收尾核对提示词同样会附上 Spec 的 Workspace 相对路径。
- **双宿主手敲钩子**：在 Claude Code 手敲 `/implement` 或在 Codex 手敲 `$implement` 时，Deck 仅识别**当前已索引的 Workspace 相对路径**（含 `./` 前缀与带空格的引号路径）或**完整作用域 Task Key**（如 `auth/01`、`issues/01`），**绝不猜测裸编号（`01`、`#01`）**，也不会把已改名或过期的旧路径静默绑定到别的 Task。
- **详情页位置展示**：本地 Task 详情在 Claude Code 与 Codex 两个宿主里都隐藏“在 GitHub 打开”，改为展示 Workspace 相对路径纯文本（Codex 中可直接划选复制）。

### 多 worktree 隔离、软链共享与结算安全

- **身份与隔离**：本地 Markdown 的本机状态命名空间取 `local:<realpath(任务根目录)>`。不同 git worktree 各自拥有独立的 `.scratch/` 目录时，真实路径不同，Occupancy 与执行回报彼此隔离，不会因为另一 worktree 分支上尚未同步未提交文件而互相干扰。
- **软链跨 worktree 共享**：如果你希望多个 worktree（以及在其中打开的 Claude Code 与 Codex Session）共用同一份本地任务与 Occupancy，可以把各 worktree 配置的任务根目录本身设为指向同一实体目录的符号链接：

  ```sh
  ln -s /path/to/shared-scratch .scratch
  ```

  只要解析后的真实路径相同，两个宿主和多个 worktree 就共享 Occupancy 与执行回报（本机状态存在 `~/.matt-deck/deck.sqlite` 的新增文本键表 `task_occupancies` / `task_reports` 中，与既有 GitHub Issues 整数表互不干扰）。
- **空目录与结算安全**：任务根目录尚未创建（`ENOENT`）时，Deck 返回空列表、不编造身份、不触发结算，也拒绝写入 Occupancy 或执行回报；目录遇到断链、无权限或被普通文件占用时，双宿主与命令行都会报告可区分的错误原因。本地来源只在**明确读到 Task 处于关闭状态**时自动释放 Occupancy；切分支或编辑器原子保存导致文件短暂缺席时保留 Occupancy，需要时可手动释放或接管。
- **换源防串**：修改 `.matt-deck/config.json` 切换来源或改指任务根目录符号链接时，Deck 的缓存、在途读取、Occupancy 校验与 `deck_report` 均绑定当前来源身份，避免旧源的迟到响应或跨源回报污染新源。

### 离线可用与已知限制

- 运行期完全离线可用，不需要安装或登录 `gh`，也不需要 git 仓库配置 GitHub remote。
- 不支持 GitHub Issues 与本地 Markdown 之间的双向同步（ADR-0004）；每个 Configured Project 只有一个 Task Source。
- Pane 严格只读 Task Source：不在 Pane 里创建、编辑、移动或关闭本地 Markdown 文件，也不反写 `Status: claimed`。
- 不提供 `file://` 链接打开本地文件，也不启动本地 HTTP 文件预览服务。
- 双宿主端到端实测步骤与核对标准见 [本地 Markdown 双宿主手动验收清单](docs/local-markdown-manual-checklist.md)。

## 在 Codex 桌面应用里使用

Codex 桌面应用（`ChatGPT.app`）里，Pane 在 Codex 的标签页里打开，读的是和 Claude Code 同一个 Task Source（GitHub Issues 或本地 Markdown）、同一份项目配置和同一份本机状态。前置条件和上面相同：必需 Node；使用 GitHub Issues 时需已登录的 `gh`，使用本地 Markdown 时无需 `gh`。

### 安装

安装每个用户做一次。推荐使用免 `git clone` 的一键安装（架构决策见 [ADR-0008](docs/adr/0008-codex-managed-plugin-distribution.md)）：

```sh
curl -fsSL https://raw.githubusercontent.com/x9ggg/matt-deck/main/scripts/install-codex.sh | sh
```

脚本分两步执行，不需要克隆仓库、`npm install` 或构建：

1. **下载校验并原子部署托管副本**：请求 `/releases/latest` 的重定向解析最新 Release 标签（不触碰 GitHub REST API 速率限制），从固定标签地址下载 `matt-deck-plugin-v<version>.tar.gz` 与 `SHA256SUMS`，核验整包 SHA-256、归档条目完整性（仅允许 `matt-deck-plugin/` 下的普通文件与目录，拒绝符号链接、硬链接、路径穿越、`node_modules` 与测试文件）及 `plugin.json`、`server/main.ts`、`codex/pane.html` 三处版本号一致，再在目录锁 `~/.matt-deck/.plugin.lock` 保护下原子部署到 `~/.matt-deck/plugin`（写入托管归属标记 `.matt-deck-managed`，支持失败回滚与跨入口崩溃恢复）。`~/.matt-deck/plugin` 仅存放只读托管副本，与本机状态 `~/.matt-deck/deck.sqlite` 彻底分离（请勿在 `~/.matt-deck/plugin` 内保存私人文件，升级会整树替换该目录）。
2. **接入 Codex 宿主**：释放目录锁后运行 `node ~/.matt-deck/plugin/cli/codex.ts install`。若步骤 1/2 已部署成功但步骤 2/2 失败（例如 `~/.codex/config.toml` 不可写或存在手写注册写法），脚本会分步报告结果，修复原因后直接重跑 `node ~/.matt-deck/plugin/cli/codex.ts install` 即可。

脚本通过 `curl` 请求，自动遵循 `HTTPS_PROXY` / `ALL_PROXY`；可用 `MATT_DECK_VERSION` 显式钉选版本（支持 `v<semver>` 或 `<semver>`），也可用 `MATT_DECK_RELEASE_BASE_URL` 覆盖发布源基址（默认 `https://github.com/x9ggg/matt-deck`，除本机回环测试外拒绝非 HTTPS）：

```sh
curl -fsSL https://raw.githubusercontent.com/x9ggg/matt-deck/main/scripts/install-codex.sh | MATT_DECK_VERSION=v0.4.0 sh
```

`codex.ts install` 最多改四个用户全局的文件（Deck 的钩子已经在 `hooks.json` 里时不改它），另在改 `hooks.json` 之前写一份它的备份（见下面第四项），每改一个都在输出里说一句；真把钩子写进 `hooks.json` 时，还会忘掉本机状态里记下的钩子调用（见下面“钩子未生效的提示”）：

- `~/.codex/config.toml`：追加 `[mcp_servers.matt_deck]`，把 Deck 服务注册进 Codex，原有内容保留。注册写的是运行 install 的那个 `node` 的绝对路径，和当前这一份插件里 `server/main.ts` 的路径（托管安装为 `~/.matt-deck/plugin/server/main.ts`，源码检出为 `<检出>/plugin/server/main.ts`）。`node` 写哪个路径，看 `PATH`：
  - 写的是 `PATH` 里第一个绝对路径的、解开链接后就是这个 `node` 的条目，通常是指向它的链接，例如 Homebrew 的 `bin` 目录里的那个。
  - 真实路径所在的目录排在链接前面时，第一个这样的条目就是真实路径，写的是真实路径。
  - `PATH` 里没有哪个绝对路径的条目解开链接后是它时，也写真实路径，即 `process.execPath`。
  - fnm 这类版本管理器给每个 shell 一个 `PATH` 目录、经一个目录链接指到版本目录时，写的是经过这个目录链接的路径。

  install 的输出里“注册里的 node 是 …”那一句写明是哪个路径，和 `config.toml` 里的 `command` 一字不差。
- `~/.agents/skills/matt-deck-configure/SKILL.md`：生成配置技能 `matt-deck-configure`，内容只有一句，让 agent 照当前这一份插件里的配置技能（`skills/configure/SKILL.md`）做。这个位置已有一份不是 Deck 生成的同名技能时，install 什么都不改，以退出码 1 结束。它带一行 Deck 的标记，Deck 认出它是自己生成的，Skill Source 里有它时也不把它当成 Skill Source 的技能：Pane 的技能列表里没有它，`deck_skills` 不列，`deck_skill` 说没有这个技能，两个宿主都一样（#87）。
- `~/.agents/skills/matt-deck-configure/agents/openai.yaml`：写上 `policy.allow_implicit_invocation: false`，Codex 只在你发 `$matt-deck-configure` 时用配置技能，不自己挑它来用；Codex 不认技能文件里的 `disable-model-invocation`。这里已有一份不是 Deck 写的（没有 Deck 那行注释）时，install 不改它，照常装好别的，在输出里说一句；这时 Codex 照那份文件决定什么时候用这个技能。早先装过、这里还没有这份文件的，重跑一次 install 就补上。
- `~/.codex/hooks.json`：在 `UserPromptSubmit` 上加 Deck 的钩子，排在原有的钩子后面。改之前把原文件备份成 `~/.codex/hooks.json.before-matt-deck`，权限不比原文件宽；原来没有这个文件就不备份。

注册是用户全局的，Matt Deck 的入口出现在这个用户的所有项目里；在未配置的项目里打开，Pane 只提示此项目未配置。项目自己的 `.codex/config.toml` 不能用来注册，见 [ADR-0006](docs/adr/0006-codex-via-mcp-app-thread-tab.md)。

再运行一次 `install`（托管模式为 `node ~/.matt-deck/plugin/cli/codex.ts install`），注册和配置技能重写一遍，已经在的钩子不动。托管模式的日常升级直接用下面“升级（`update`）”一节，不需要重跑 `install`；下面几种情况仍要重跑 `install`：

- 手动源码检出挪了位置或更新了，或者要在托管副本与手动检出之间切换全局注册。注册和配置技能指向的是运行 install 的那一份，输出里“注册和配置技能指向的是 …”那一句写明是哪一份。
- 注册里的 `node` 路径没了，例如用 nvm 这类版本管理器装的 node 换了版本，或者注册经过的是 fnm 这类每个 shell 一份的目录链接、这个链接被清掉了。这时 Codex 起不来 Deck 服务，Pane 打不开。
- 早先装过、`~/.agents/skills` 里还没有 `matt-deck-configure`（或 `agents/openai.yaml`）的，或一键安装步骤 2/2 失败并修好原因后。

更新 Deck 之后还要重启桌面应用：宿主在一次运行里缓存 Pane 的页面，不重启拿到的仍是旧的。

#### 从源码检出安装（开发或离线环境）

在开发修改或离线环境里，仍可直接从源码检出安装（作为一等路径长期保留，与托管目录 `~/.matt-deck/plugin` 相互独立）：

```sh
git clone https://github.com/x9ggg/matt-deck.git
node matt-deck/plugin/cli/codex.ts install
```

手动检出更新时，在仓库内执行 `git pull` 后重新运行 `node matt-deck/plugin/cli/codex.ts install`，再重启 Codex 桌面应用。

### 信任钩子，再重启

装完还要两步，install 的输出里也会写：

1. 在终端里运行一次 `codex`。启动时出现 Hooks need review，在钩子审查里信任 Deck 的钩子（`UserPromptSubmit` 上调用 `matt_deck` 的 `deck_prompt_submitted` 的那一个）。
2. 退出并重新打开 Codex 桌面应用。

为什么要这两步：

- 钩子要用户信任一次才运行。桌面应用不提示，没信任的钩子只是不跑，要在 Codex 的终端界面里信任。钩子不跑时，发出的 `$implement` 不会登记 Occupancy。Deck 不替你写信任记录。
- 注册之后只新建会话打不开 Pane，要重启桌面应用。

Codex 把信任记在 `~/.codex/config.toml` 的 `hooks.state` 里，按钩子在文件里的位置和内容的哈希记，位置或内容变了就要重新信任。Deck 写进去的钩子内容固定，升级 Deck 也不改它；你在 `hooks.json` 里挪动了钩子（例如在 `UserPromptSubmit` 上 Deck 的那一组前面加了一组），就再信任一次。卸载不删 `hooks.state` 里的记录。在 `ChatGPT.app 26.1120.50957`（自带 `codex-cli 0.171.0-alpha.13.2`）实测，卸载再装后（钩子位置与内容未变时）Codex 仍认原有信任记录，不需再进终端重信（#81）。

### 打开 Pane

新建一个会话并发出第一条消息，然后按 ⌘T 或点右侧标签栏的“＋”开新标签页，在“打开”旁的更多工具菜单里选 Matt Deck。用过一次之后，Matt Deck 出现在新标签页的快捷项里。

在未配置的项目里，Pane 显示“此项目未配置。”，点“配置这个项目”会把 `$matt-deck-configure` 填进输入框，由你发送；配置技能在 Codex 下跳过写权限规则那一步。在 Claude Code 里配置过的项目不用再配，前提是它的 Skill Source 是 Codex 自己找得到的那一份。

Codex 在自己的技能目录（`~/.agents/skills`、`~/.codex/skills`，以及项目里的 `.agents/skills`、`.codex/skills`）里按技能文件 frontmatter 的 `name` 查找技能，并跳过 `~/.codex/config.toml` 里停用的条目。配置技能会为每份 Skill Source 候选标出 Codex 能否调到其中的 `ask-matt` 和 `implement`（两项都能调到的排最前；重跑配置时现有项通常排第一，除非另有更匹配的候选）。Pane 也会核对 Skill Source 里的技能与 Codex 实际会调用的文件是不是同一份：

- **不是同一份**：Pane 停用“执行”和“预填”（`ask-matt` 不是同一份时，“我现在该做什么”也停用），提示在 Codex 里重跑 `$matt-deck-configure`，改选标为调得到的那一份。
- **Codex 目录里不止一份同名技能**：Codex 一份都不调，Pane 同样停用并提示在 Codex 的技能目录里只留一份（重跑配置不能恢复）。
- **不想改项目配置**：重跑配置会改项目的 `.matt-deck/config.json`（Claude Code 一侧读的也是它）。不想改的话，可以在 `~/.agents/skills/<技能名>` 放指向 Skill Source 里对应技能目录的符号链接；不要把链接放在 `SKILL.md` 文件上（Codex 不跟文件链接），也不要把整个 `~/.agents/skills` 做成链接（install 会把生成的 `matt-deck-configure` 写进目标目录）。

完整的技能目录遍历、候选排序、frontmatter `name`/`description` 解析、Codex 不加载的文件条件及 `[[skills.config]]` 停用规则见 [Codex 技能匹配规则](docs/codex-skill-matching.md)（对着 `codex-cli 0.172.0` 实测和源码定，[手动检查清单](docs/codex-manual-checklist.md)中的核心路径与 `#147`/`#148` 样本已在 `ChatGPT.app 26.1120.50957`（自带 `codex-cli 0.171.0-alpha.13.2`）核对一致，见 #81）。

### 钩子未生效的提示

自 install 最近一次把 Deck 的钩子写进 `hooks.json` 以来，本机的 Deck 服务没在任何已配置的项目里收到过钩子的调用时，已配置项目的 Pane 顶部有一条橙色提示“钩子未生效，开始执行不会登记占用。”（在未配置时收到过钩子调用的那个 Session，配置完之后它的 Pane 上没有这条提示，见下面第一条），点“怎么做”是运行 `codex`、信任钩子、重启这三步。下面几种情况里，它和钩子实际能不能跑对不上：

- **首次配置之后别的 Session 里仍在**：未配置的项目里收到的钩子调用不写本机状态，只记在那个 Session 的 Deck 服务里。所以在一个 Session 里配置完，钩子跑着的话，这个 Session 的 Pane 上提示就消失；别的 Session 的 Pane 上，要等任一已配置的项目里发出一条消息，提示才消失。安装后已经在已配置的项目里发过消息的话，提示本来就不在。
- **卸载再装之后又出现**：install 把钩子写回去时提示通常会重新出现（那时本机状态正被写着、install 忘不掉之前收到的调用的话，就不出现），要在任一已配置的项目里发一条消息才消失，哪怕 Codex 的信任记录还认。
- **钩子没跑时提示也可能不在**：你手改了 `hooks.json` 让 Deck 的钩子换了位置，或在桌面应用开着时卸载再装，提示都可能不出现，而钩子可能要重新信任才跑。这两种情况照上面重新信任一次。

### 升级（`update`）

托管安装原地升级到最新 Release：

```sh
node ~/.matt-deck/plugin/cli/codex.ts update
```

也可通过 `--version v<version>`（或环境变量 `MATT_DECK_VERSION`，命令行参数优先）显式钉选目标版本：

```sh
node ~/.matt-deck/plugin/cli/codex.ts update --version v0.4.0
```

- **零宿主写入，无需重新信任钩子**：`update` 只原子替换 `~/.matt-deck/plugin`，绝不写入 `~/.codex/config.toml`、`~/.codex/hooks.json`（及备份）、`~/.agents/skills/matt-deck-configure`（及 `agents/openai.yaml`）或 `~/.matt-deck/deck.sqlite`，也不忘掉已记下的钩子调用。因托管路径固定且 `hooks.json` 逐字节未改动，原有钩子信任保持有效，升级后直接**重启 Codex 桌面应用**即可加载新版 Deck 服务与 Pane 页面。
- **校验、原子切换与回滚**：若当前已是目标版本，输出 `已是最新版本 v<version>，无需更新。` 并以退出码 `0` 结束（零下载、零写入）。需要升级时，先下载目标版本的归档与 `SHA256SUMS`，核验整包 SHA-256、归档条目完整性与三处版本号一致，再在互斥目录锁 `~/.matt-deck/.plugin.lock` 保护下执行两阶段原子切换（`plugin` → `.plugin.prev`，暂存目录 → `plugin`，校验必需入口后清理 `.plugin.prev`）；切换或切后校验失败时自动回滚到原版本，回滚也失败时保留磁盘现场并打印精确路径。若进程在极短切换间隙被强杀导致 `plugin` 暂时缺席，重跑一键安装脚本 `scripts/install-codex.sh` 会自动从有效的 `.plugin.prev` 恢复。
- **联网前前置护栏**（均在发起任何 HTTP 请求前执行，失败时以退出码 `1` 退出且不改动磁盘）：
  - 从手动源码检出调用 `update`：拒绝执行，指引改用 `git pull` + `node <检出>/plugin/cli/codex.ts install`，或运行一键安装脚本切换到托管模式。
  - `~/.codex/config.toml` 缺少 `[mcp_servers.matt_deck]` 注册、配置无效、注册的 `server/main.ts` 指向另一份副本（例如手动检出），或注册的 `node` 路径缺失/不可执行：拒绝执行并说明原因，需先修复并重新运行 `node ~/.matt-deck/plugin/cli/codex.ts install`（当前注册指向手动检出时会明确提醒该命令将把全局注册切离手动检出）。
  - `~/.matt-deck/.plugin.lock` 已存在（永不按 PID 或超时自动破锁）：拒绝执行并打印锁路径，请先确认无并发安装/更新进程再手动删除锁目录后重试。
- **代理与下载源**：默认从 `https://github.com/x9ggg/matt-deck` 下载（可用 `MATT_DECK_RELEASE_BASE_URL` 覆盖，除本机回环测试外拒绝非 HTTPS）。因 `update` 使用 Node 内置 `fetch`，需经 HTTP/HTTPS 代理时请在 Node 22.21+ / 24.5+ / 26+ 设置 `NODE_USE_ENV_PROXY=1`（配合 `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY`）；若需走 `ALL_PROXY`（如 SOCKS5），可直接重跑一键安装脚本完成升级（`hooks.json` 中已有 Deck 钩子时同样不会改写钩子文件）。
- **退出码**：`0`（更新成功或已是最新）、`1`（前置检查、锁冲突、网络、校验或切换失败）、`2`（参数错误）。

### 状态排查（`status`）

```sh
node ~/.matt-deck/plugin/cli/codex.ts status
```

手动源码检出也可运行 `node matt-deck/plugin/cli/codex.ts status`。

- **严格只读**：不创建、不修改、不加锁、不迁移任何文件或目录，不打开 `~/.matt-deck/deck.sqlite`，不执行注册里的 `node`，不启动 Deck 服务，不联网。
- **报告内容**：安装模式（`managed` / `manual` / `unregistered`）、稳定英文原因码、当前 CLI 路径与版本、托管副本 `~/.matt-deck/plugin` 的存在性/归属标记与版本、`~/.codex/config.toml` 中注册的 `node`（存在性与可执行性）与 `server/main.ts`（存在性与可读性）、配置技能 `SKILL.md` 及 `agents/openai.yaml` 的归属标记与指向一致性、`~/.codex/hooks.json` 中 Deck 钩子的存在性，以及 `~/.matt-deck/.plugin.lock` / `~/.matt-deck/.plugin.prev` 切换残留。
- **宿主运行态说明**：`status` 只做静态核查，输出中会明确注明 Codex 钩子信任状态与桌面应用当前实际已加载的版本均属宿主运行态，无法通过静态检查核实。
- **退出码**：`0` 表示处于健康激活的 `managed` 或 `manual` 状态且全部静态检查通过；`1` 表示未注册（含正常执行 `uninstall` 后保留托管副本的状态，原因码 `unregistered`）或存在任意检查失败、目标漂移或切换残留（原因码包括 `config-invalid`、`node-missing`、`plugin-missing`、`registration-drift`、`skill-missing`、`skill-drift`、`hook-missing`、`hooks-invalid`、`swap-incomplete`、`lock-present`）；`2` 表示参数错误。

### 卸载

```sh
node ~/.matt-deck/plugin/cli/codex.ts uninstall
```

从源码检出安装时，也可运行 `node matt-deck/plugin/cli/codex.ts uninstall`。

- **本机状态与托管副本**：`uninstall` 绝不触碰 `~/.matt-deck/deck.sqlite`，并默认**保留**托管副本 `~/.matt-deck/plugin`（输出会打印其路径，方便之后直接重跑 `install`）。如需彻底清理托管副本，可手动单独删除 `~/.matt-deck/plugin`（例如 `rm -rf ~/.matt-deck/plugin`），不会影响 `~/.matt-deck/deck.sqlite`。

- `config.toml`：只移除 `[mcp_servers.matt_deck]` 和它下面的子表，别的内容不动。install 写这张表、隔开它的空行和原文件结尾补的换行时，跟着 Deck 的注册以外的第一个换行用 CRLF 或 LF，CRLF 和 LF 混用的也只看它；文件不存在、为空或 Deck 的注册以外没有换行时用 LF（#113）。Deck 的表在文件末尾时，隔开它的空行一起移除，文件逐字节还原，只是原文件结尾没有换行时，卸载后结尾多一个换行（#66）；表后面还有内容时，这行空行留下，成了和下一张表之间的空行，因为 Deck 分不清后来加的内容自带没带空行。
- 配置技能：只删 Deck 生成的那个 `SKILL.md` 和 Deck 写的 `agents/openai.yaml`，`agents` 目录和技能目录空了才删；不是 Deck 生成或写的，不动。这两个位置有一个是目录的，也不是 Deck 写的：不动它，输出说它是一个目录、没有动它，别的（注册、钩子、Deck 写的另一个文件）照常卸掉（#126）。
- `hooks.json`：安装之后没改过（按解析后的内容比，只改了空白和换行的也算没改过），就逐字节还原成备份并删掉备份。改过，就只摘掉 Deck 的钩子，备份留着，输出写明在哪里。没有备份时（安装前没有这个文件，或者备份后来没了，或者 Deck 的钩子是手写进去的），Deck 证明不了文件是它建的，只摘掉 Deck 的钩子、写回剩下的内容，不删文件：安装前没有 `hooks.json` 的，卸载后留下一个 `{}`（#109）。比较时键的顺序也算在内：只调换了键的顺序也算改过。

卸载之后重启桌面应用，标签页菜单与快捷项里的 Matt Deck 入口随之消失（#81 在 `ChatGPT.app 26.1120.50957` 实测）。安装前没有 `config.toml` 时，卸载后会留下一个空的，`hooks.json` 也一样留下；`~/.agents/skills` 这类安装时新建的上级目录也会留下。

### install 和 uninstall 不动的 config.toml

Deck 不解析 `config.toml`，按行认 `[mcp_servers.matt_deck]` 这种单独一行的表头和它下面的子表（`codex mcp add` 写的也是这种）；多行字符串（`"""` 或 `'''` 括起来的）里的行是文字，跨行的数组和内联表里的行是值的一部分，不管长得像什么，都不当成表头或键（#109、#112）。`config.toml` 里的 `matt_deck` 注册是别的写法时，install 和 uninstall 都以退出码 1 结束，什么都不改，改成这种表头或删掉之后再运行一次。别的写法指：`[mcp_servers]` 下的 `matt_deck = { ... }` 或 `matt_deck.command = ...`、带空格或引号的表头（如 `[ mcp_servers . matt_deck ]`、`[mcp_servers."matt_deck"]`）、顶层的点分键 `mcp_servers.matt_deck.command = ...`、`mcp_servers = { matt_deck = { ... } }`（#85）。照原样追加一张表会让同一个注册声明两次，Codex 整份配置都读不了。

`mcp_servers` 写成内联表（`mcp_servers = { ... }`）、里面没有 `matt_deck` 时，install 同样以退出码 1 结束、什么都不改，因为内联表后面不能再加子表；uninstall 照常说没有注册；只有内联表最外层的键 `matt_deck` 才算注册，更深的表、数组或字符串里的不算；内联表跨了行时，它最外层的键接着在后面的行里认，直到它闭合（#112）。

`config.toml` 里有不合法的 UTF-8 字节时，install 和 uninstall 都以退出码 1 结束、什么都不改：Deck 按文字改写它，这些字节会被换掉（#109）。

`config.toml` 里有数组、内联表或多行字符串到文件末尾都没闭合时，install 和 uninstall 都以退出码 1 结束、什么都不改（`config.toml`、配置技能、`agents/openai.yaml`、`hooks.json` 和它的备份都不动），说 Codex 读不了这份配置，补上之后再运行一次。没闭合的值把后面整份都当成它的一部分，Deck 认不出里面的表头和注册，照常改写会写出 Codex 仍然读不了的配置；所以不管 Deck 的表在没闭合处的前面还是后面、有没有注册，都停下。字符串和注释里的括号、引号不算，没闭合的单行字符串（如 `x = "abc`）、多出来的 `]` 这类别的不合法写法 Deck 不逐一认（#125）。

一份配置有几种停下的理由时，只说第一种，依次是：不合法的 UTF-8 字节、没闭合的值、别的写法的注册、写成内联表的 `mcp_servers`（最后这一种只有 install 停下）。

### install 和 uninstall 不动的钩子文件

Deck 读进 `hooks.json` 之后整份重写，所以它只经手重写之后只差空白的文件。遇到下面这些，install 和 uninstall 都以退出码 1 结束，什么都不改，`hooks.json` 原样留着，改好之后再运行一次：

- 读不懂的：空文件、只有空白、带 BOM、带注释、含不合法的 UTF-8、不是 JSON 对象、`"hooks"` 不是对象（包括 `"hooks": null`）、`UserPromptSubmit` 不是数组。
- 重写会变样的：写法和重写后不一样的数（如超出双精度的、`1.0`、`0.10`、`1e3`、`-0`、`1e400`）、重复的键、重写后会变样的转义（如 `"\u0041"`、`"\u001F"`、`"\/"`；`"\u0001"`、`"\u001f"` 这类重写后照旧的不算）、没有全部按数值升序排在最前面的像序号的键（如 `{"a":1,"1":2}`、`{"2":1,"1":2}`，重写时它们会被挪到最前面、按数值排好；`{"1":2,"a":1}`、`{"1":1,"2":2}` 不算）。

install 要把 Deck 的钩子写进 `hooks.json`（钩子不在里面）、`hooks.json.before-matt-deck` 又已经在时（上一次卸载因为钩子改过而留下的，或者你手动摘掉 Deck 的钩子时留下的），它先被挪到第一个空着的带序号的名字，如 `hooks.json.before-matt-deck.1`，输出会说。之后 Deck 不再碰这些带序号的文件，卸载也不删，要你自己处理。

已经在的 `hooks.json.before-matt-deck` 和现在的 `hooks.json` 逐字节相同时（例如上一次 install 写完备份之后失败了），它就是这一次的备份，不挪也不重写，权限照旧。

### 写不进去时

install 和 uninstall 动手之前，先查一遍这一次要写、要新建或要删的每个位置：已在的文件要能写（是链接的，看它链到的文件），要新建或删掉的文件所在的目录要能写。有一处不行，就以退出码 1 结束，说是哪个位置、什么原因（如 `EACCES`），什么都不改；改好权限之后再运行一次。`hooks.json`、`config.toml` 或配置技能的 `SKILL.md` 是链到不存在的文件的链接时，install 也这样停下，不顺着链接在别处建文件（#109）。

位置的形状不对时，同样以退出码 1 结束、什么都不改，提示说的是形状，不是权限（#126）：

- 要读的 `config.toml`、`hooks.json`、配置技能的 `SKILL.md` 或 `agents/openai.yaml` 是一个目录：说这个位置是一个目录、不是文件，挪走它之后再运行一次。uninstall 遇到 `SKILL.md` 或 `openai.yaml` 是目录时不停下，照上面“卸载”一节跳过它。
- 要新建的文件上面最近的、已经在的那一级不是目录（例如 `…/matt-deck-configure/agents` 是一个文件，或者技能文件夹是一个链到不存在的位置的链接）：说出那一级，和它是一个文件、不是目录，或者是一个链接、链到的位置不存在；挪走它或者换成目录之后再运行一次。不顺着链接在别处建东西。

预检之后仍可能失败（如磁盘满了，或者检查和写入之间权限又变了）：这时退出码是 1、报的是系统错误，前面的步骤可能已经做了。修好原因之后再运行一次 install 能补齐，或者运行 uninstall 撤掉。以 root 运行时权限拦不住写入，预检也就查不出这一类。

### Codex 上的已知限制

- 新会话发出第一条消息之前不能进入项目：宿主可能直接画读取失败，或以未关联项目的占位 Session 打开标签页（此时 Pane 提示发完第一条消息之后点“刷新”，仍未切换时关闭并重新打开标签页）。安装后没有重启桌面应用时也打不开：菜单里没有入口，或者打开后由宿主画读取失败。
- Pane 要手动打开，自动出现的只是标签页菜单里的入口。重启桌面应用后标签页不恢复，要重新从菜单打开。
- 没有 Held Request，不显示会话是否忙碌。“我现在该做什么”和“执行”只把文字填进输入框，由你发送；推荐请求不能取消，Pane 也读不到回答原文，agent 没有调用 `deck_recommend` 时，Pane 等 10 分钟后停止等待。
- agent 调用入口工具时，消息流里会内嵌一个 Pane。它不是受支持的位置。

## 命令行排查

不打开 Claude Code 或 Codex 桌面应用，也可以在要排查的项目目录或其子目录运行：

```sh
# Codex 托管安装
node ~/.matt-deck/plugin/cli/main.ts

# 从源码检出运行
node /path/to/matt-deck/plugin/cli/main.ts
```

从源码检出运行时，把 `/path/to/matt-deck` 换成本仓库检出的实际位置。托管副本与已安装的插件均直接包含 `cli/main.ts`，可直接用 Node 运行，无需安装依赖或构建；Node 的前置条件同上，排查 GitHub Issues 项目时还需已登录的 `gh`，排查本地 Markdown 项目时无需 `gh`。

命令输出格式化 JSON，包含：

- `workspace`、`configured`、`config`：识别到的 Workspace 和项目配置（`config.taskSource` 为 `{ "type": "github-issues" }` 或 `{ "type": "local-markdown", "path": "..." }`）。
- `stateFile`：Deck 实际使用的本机 SQLite 文件绝对路径。尚未产生状态时文件可能不存在，检查不会创建它。
- `tasks.groups`：`ready`（可执行）、`inProgress`（进行中）、`blocked`（阻塞）、`done`（已完成），每项包含稳定 Task Key（`key`、`display`）、`kind` 与带类型位置 `location`（GitHub Web URL 或 Workspace 相对路径）；Spec 和 Map 位于 `tasks.containers`，各自带有 `group`。存在非致命解析问题（如编号碰撞、双容器归属不明、无效阻塞、跳过子级软链等）时，另带 `tasks.diagnostics` 与对应 Task 上的 `diagnostics`。
- `occupancies`：当前有效的 Occupancy，包含 `task`（GitHub Issues 下为正整数，本地 Markdown 下为字符串 Task Key，如 `auth/01`）、完整 `session`、`sessionHost`、`sessionShort` 和 `isOrphaned`，也包含 Spec 和 Map 的占用。

每次运行直接读取 Task Source，分组及 Orphaned 规则与 Pane 共用。检查只读，不登记 Session、更新心跳、释放 Occupancy 或迁移本机状态：

- 本地 Markdown 的任务根目录尚未创建（`ENOENT`）时，输出 `ok: true`、空任务列表和 `occupancies: []`，退出码为 `0`，不创建状态文件。
- 已关闭 Task 的残留占用不展示，也不清理；本地 Markdown 下文件临时缺席但未显式关闭的残留占用仍保留展示。
- 旧版状态库尚未建立的表（包括本地文本键表 `task_occupancies`、`task_reports`）按空数据读取，绝不建表或迁移。

未配置时输出 `not-configured` 说明；Task Source 读取失败时，`failure` 的 `kind`（GitHub 来源为 `gh-missing`、`unauthenticated`、`offline`、`no-repository`、`failed`；本地 Markdown 来源为 `broken-symlink`、`unreadable`、`not-directory`、`failed`）和 `message` 就是 Pane 收到的那一份原因，Pane 再把 `kind` 换成中文提示显示；配置和状态路径仍可查看。配置损坏或本机文件无法读取时，错误输出到 stderr。退出码为 `0`（成功）、`1`（未配置或读取失败）、`2`（参数错误）；`--help` 显示用法。
