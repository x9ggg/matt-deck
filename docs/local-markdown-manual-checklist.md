# 本地 Markdown 双宿主手动验收清单（#165 / #173）

在真实 Claude Code 终端与真实 Codex 桌面应用（`ChatGPT.app`）中，对照规格 `#165`（里程碑三：本地 Markdown 作为 Task Source）与 [ADR-0007](adr/0007-local-markdown-task-source.md) 完成端到端手动验收，并供 `#173` 逐项记录实测结果。

- **范围**：覆盖首次配置与预填、`ENOENT` 空目录与本地来源错误、空目录到新建任务、多 feature 同号与 Deck 扩展根目录 `issues/`、双容器归属与解析诊断、显式 `Status:` 关闭词与 Pending Closeout、双宿主详情页相对路径展示、Execute Prompt 预填与手敲钩子、执行回报与跨宿主接管/释放、多 worktree 隔离与软链共享、结算安全、GitHub Issues 回归以及换源防串。
- **术语**：遵循 [`GLOSSARY.md`](../GLOSSARY.md)（`Host`、`Session`、`Pane`、`Configured Project`、`Workspace`、`Task Source`、`Skill Source`、`Task`、`Task Key`、`Spec`、`Map`、`Child Task`、`Blocking Edge`、`Map View`、`Task Status`、`Execution Status`、`Occupancy`、`Orphaned`、`Acceptance Evidence`、`Pending Closeout`、`Recommendation Request`、`Task Snapshot`、`Recommendation`、`Execute Prompt`、`Executable`）。
- **前置参考**：双宿主展示规范见 [`docs/pane-layout.md`](pane-layout.md) 与 [`docs/codex-tab-layout.md`](codex-tab-layout.md)；Codex 安装与钩子信任前提见 [`README.md`](../README.md) 与 [`docs/codex-manual-checklist.md`](codex-manual-checklist.md)。

---

## 0. 环境基线与安全准备

> **安全规则（遵循 `AGENTS.md`）**
> 1. 任何手工单独运行 Deck 服务（`plugin/server/main.ts`）、`plugin/cli/end-session.ts`、命令行排查（`plugin/cli/main.ts` 做隔离空态验证时）或 Codex 安装/卸载脚本，均使用临时目录 `HOME=$(mktemp -d) node …`，避免污染本机真实的 `~/.matt-deck`、`~/.codex` 与 `~/.agents`。
> 2. 在真实 Claude Code 与 Codex 桌面应用中验证跨宿主共享时，两者共享当前用户的 `~/.matt-deck/deck.sqlite`；务必只在下文创建的临时测试仓库与测试 worktree 内操作，测试完成后释放测试产生的 Occupancy 并清理临时目录。
> 3. 停止手工启动的进程只按 PID（`kill <pid>`），绝不使用宽泛的 `pkill -f "server/main.ts"`，以免误杀其他会话或测试进程。

### 0.1 记录环境基线

```sh
# 记录双宿主与运行环境版本（只读）
claude --version
defaults read /Applications/ChatGPT.app/Contents/Info.plist CFBundleShortVersionString
defaults read /Applications/ChatGPT.app/Contents/Info.plist CFBundleVersion
codex --version          # 另记 ChatGPT.app 自带 codex-cli 版本（如不同）
node -v
git rev-parse --short HEAD
```

确认两个宿主都已安装并加载当前待验收提交的 Deck：

- Claude Code：插件已指向本次验收的检出或已更新并重启 Claude Code；终端宽度 ≥ 110 列（同时可留一轮缩窄到 < 110 列顺手看输入框上方位置）。
- Codex 桌面应用：`node <检出>/plugin/cli/codex.ts install` 已完成，且已在终端 `codex` 中信任 `UserPromptSubmit` 钩子并重启 `ChatGPT.app`；测试用的 Skill Source 为 Codex 调得到同一份 `ask-matt` 和 `implement` 的那一份（使“执行”“接管”“我现在该做什么”均处于可用状态）。

### 0.2 建立隔离的本地 Markdown 测试项目与双 worktree

以下全部建在 `mktemp -d` 下，**不建在任何现有 git 仓库内部**，且**不配置 GitHub remote**：

```sh
# 1. 创建隔离工作根目录与纯本地 git 仓库（无 GitHub remote）
ACCEPT_ROOT="$(mktemp -d)"
LOCAL_REPO="$ACCEPT_ROOT/local-demo"
mkdir -p "$LOCAL_REPO/docs/agents"
git -C "$LOCAL_REPO" init -b main

cat > "$LOCAL_REPO/docs/agents/issue-tracker.md" <<'EOF'
# Issue tracker: Local Markdown

Tasks live locally under `.scratch/` following Matt skills conventions.
EOF

cat > "$LOCAL_REPO/README.md" <<'EOF'
# Local Demo
EOF

git -C "$LOCAL_REPO" add README.md docs/agents/issue-tracker.md
git -C "$LOCAL_REPO" commit -m "Initial local markdown test repo"

# 2. 准备第二个 git worktree（第 4 节测隔离与软链共享用）
LOCAL_WT="$ACCEPT_ROOT/local-demo-wt"
git -C "$LOCAL_REPO" worktree add -b feat/wt-share "$LOCAL_WT"

# 3. 准备一个供换源与共享测试的独立实体目录
SHARED_DIR="$ACCEPT_ROOT/shared-scratch"
SHARED_DIR_ALT="$ACCEPT_ROOT/shared-scratch-alt"
mkdir -p "$SHARED_DIR" "$SHARED_DIR_ALT"

echo "ACCEPT_ROOT=$ACCEPT_ROOT"
echo "LOCAL_REPO=$LOCAL_REPO"
echo "LOCAL_WT=$LOCAL_WT"
```

> 另备一个**已有的 GitHub Issues Configured Project**（记为 `$GH_REPO`），用于第 5 节回归核对。
> 下文 `<检出>` 指本次验收使用的 `matt-deck` 仓库路径。

---

## 1. 首次配置、`ENOENT` 空目录与本地来源错误

### 1.1 配置技能预填、冲突确认与路径校验（Claude Code + Codex）

- **做（Claude Code）**：
  1. 在 `$LOCAL_REPO`（无 GitHub remote、尚无 `.scratch`、尚无 `.matt-deck/config.json`）打开 Claude Code，运行 `/matt-deck:configure`。
  2. 观察配置技能的预填说明，选定 Skill Source，按需允许 `mcp__plugin_matt-deck_deck` 权限规则，写出 `.matt-deck/config.json`。
  3. 再临时测试一次**路径冲突与非法路径**（或重跑 `/matt-deck:configure`）：把 `docs/agents/issue-tracker.md` 改为同时提及 `.scratch/` 和 `docs/tasks/`，重跑 `/matt-deck:configure` 选修改，观察冲突列出情况；另试输入一个非法路径（如 `../outside` 或 `/tmp/tasks`），随后改回 `.scratch` 并恢复 `docs/agents/issue-tracker.md`。
- **做（Codex）**：
  1. 把 `$LOCAL_REPO/.matt-deck/config.json` 先移走（或另建一个同样的临时仓库），在 `ChatGPT.app` 中打开 `$LOCAL_REPO` 新建 Session，发一条普通消息后打开 Matt Deck 标签页，确认显示“此项目未配置。”。
  2. 点“配置这个项目”，发送预填的 `$matt-deck-configure`，完成首次配置（不涉及 Claude Code 权限规则），配置完成后在 Pane 点“刷新”。
- **应看到**：
  - 两个宿主均自动从 `docs/agents/issue-tracker.md` 识别 `# Issue tracker: Local Markdown` 并预填 `{ "type": "local-markdown", "path": ".scratch" }`；同时告知 `.scratch` 当前为 `missing`（尚未创建，属正常状态）。
  - 存在多目录冲突或与已有 `.matt-deck/config.json` 不一致时，配置技能**不静默覆盖**，逐项展示候选路径、依据与目录状态供用户确认；非法路径被 `deck_write_config` 拒绝并原样告知错误。
  - 生成的 `.matt-deck/config.json` 只含规范化的 `taskSource`（`{ "type": "local-markdown", "path": ".scratch" }`）与 `skillSource`，不带摸底附带字段（无 `doc`/`tracker`/`directoryState`/`conflict`）。

### 1.2 `ENOENT` 空目录打开 Pane 与无 `gh` 离线可用

- **做**：
  1. 确认 `$LOCAL_REPO/.scratch` 尚不存在（`test ! -e "$LOCAL_REPO/.scratch"`）。
  2. 在 Claude Code 新开 Session 打开 Pane；在 Codex 桌面应用同一项目打开 Matt Deck 标签页并刷新。
  3. 在隔离临时 `HOME` 下运行命令行只读排查，并顺带验证**无 `gh` 环境变量**下仍成功：

  ```sh
  ISOLATED_HOME="$(mktemp -d)"
  NODE_BIN="$(command -v node)"
  (cd "$LOCAL_REPO" && HOME="$ISOLATED_HOME" PATH=/usr/bin:/bin "$NODE_BIN" <检出>/plugin/cli/main.ts)
  echo "exit=$?"
  ls -la "$ISOLATED_HOME/.matt-deck" 2>&1 || true
  rm -rf "$ISOLATED_HOME"
  ```

- **应看到**：
  - Claude Code Pane 正常打开，不报错，显示 `Task Source 里还没有 Task。` / `在 Session 里用 Matt skills 建立。`。
  - Codex Pane 正常打开，不报错，空态显示 `Task Source 里还没有 Task。` 与 `在 Session 里用 Matt skills 建立，或把任务文件放到 .scratch。`。
  - 命令行退出码为 `0`，输出 `ok: true`、`tasks.containers: []`、`tasks.groups` 四组全空、`occupancies: []`，且**没有创建** `$ISOLATED_HOME/.matt-deck/deck.sqlite`。

### 1.3 本地来源错误（断链 / 非目录 / 无权限）

在 `$LOCAL_REPO` 内依次制造三种目录故障，每次在 Claude Code 按 `r`、Codex 点“刷新”，并在临时 `HOME` 跑 `cli/main.ts` 后清理复原：

```sh
ISOLATED_HOME="$(mktemp -d)"

# A. 断链（broken-symlink）
ln -s "$ACCEPT_ROOT/does-not-exist" "$LOCAL_REPO/.scratch"
(cd "$LOCAL_REPO" && HOME="$ISOLATED_HOME" node <检出>/plugin/cli/main.ts) ; echo "exit=$?"
# -> 核对双宿主后删除：rm "$LOCAL_REPO/.scratch"

# B. 非目录（not-directory）
printf 'not a dir\n' > "$LOCAL_REPO/.scratch"
(cd "$LOCAL_REPO" && HOME="$ISOLATED_HOME" node <检出>/plugin/cli/main.ts) ; echo "exit=$?"
# -> 核对双宿主后删除：rm "$LOCAL_REPO/.scratch"

# C. 无权限（unreadable；以非 root 用户运行时测）
mkdir "$LOCAL_REPO/.scratch" && chmod 000 "$LOCAL_REPO/.scratch"
(cd "$LOCAL_REPO" && HOME="$ISOLATED_HOME" node <检出>/plugin/cli/main.ts) ; echo "exit=$?"
# -> 核对双宿主后立即恢复并删除：chmod 755 "$LOCAL_REPO/.scratch" && rmdir "$LOCAL_REPO/.scratch"

rm -rf "$ISOLATED_HOME"
```

- **应看到**：
  - `cli/main.ts` 退出码均为 `1`，`ok: false`，`failure.kind` 分别为 `broken-symlink`、`not-directory`、`unreadable`。
  - Claude Code 新鲜度变红写 `读取失败`，红框显示 `✕ 读取 Task 失败` 与对应中文提示：
    - `broken-symlink`：`本地 Markdown 任务目录 .scratch 是失效的符号链接。修复后按 r 重试。`
    - `not-directory`：`本地 Markdown 任务路径 .scratch 不是目录。检查配置后按 r 重试。`
    - `unreadable`：`本地 Markdown 任务目录 .scratch 无读取权限。检查权限后按 r 重试。`
  - Codex 新鲜度变红写 `读取失败`，红框显示 `读取 Task 失败` 与对应中文提示：
    - `broken-symlink`：`本地 Markdown 任务目录 .scratch 是断开的符号链接。修复链接或重跑配置后点“刷新”重试。`
    - `not-directory`：`本地 Markdown 任务路径 .scratch 不是目录。检查路径或重跑配置后点“刷新”重试。`
    - `unreadable`：`没有权限读取本地 Markdown 任务目录 .scratch。检查目录权限后点“刷新”重试。`
  - 复原后刷新，红框消失恢复正常。

---

## 2. 新建任务、多 feature 同号、双容器归属、解析诊断与 Pending Closeout

### 2.1 空 Spec 与空 Map（0/0 不误触发 Pending Closeout）

```sh
mkdir -p "$LOCAL_REPO/.scratch/auth/issues"
cat > "$LOCAL_REPO/.scratch/auth/spec.md" <<'EOF'
# 用户认证规格

为本地项目提供基础登录与会话刷新能力。
EOF

cat > "$LOCAL_REPO/.scratch/auth/map.md" <<'EOF'
# 认证调研 Map

调研令牌续期与多端注销边界。
EOF
```

- **做**：在 Claude Code 按 `r`，在 Codex 点“刷新”，并分别切到“任务”和“地图”标签页。
- **应看到**：
  - 双宿主均展示 `Spec auth/spec` 与 `Map auth/map` 两个容器，进度均为 `0/0`。
  - 空 Spec `auth/spec` **不**处于 Pending Closeout（无 ◈ / 无“待收尾核对” / 无“收尾核对”按钮）。
  - 在 Claude Code 的“地图”标签页进入 `auth/spec` 见 `还没有 Child Task。`；双宿主均可切换查看 `auth/spec` 与 `auth/map`。

### 2.2 多 feature 同号隔离、根目录 `issues/`、无容器目录与改 slug 保身份

```sh
mkdir -p "$LOCAL_REPO/.scratch/billing/issues" \
         "$LOCAL_REPO/.scratch/issues" \
         "$LOCAL_REPO/.scratch/misc/issues"

cat > "$LOCAL_REPO/.scratch/auth/issues/01-login.md" <<'EOF'
# 登录表单

Status: open
Labels: ready-for-agent

## What to build
实现基础登录表单与校验。

## Acceptance criteria
- [ ] 支持邮箱和密码提交
- [ ] 错误提示清晰可见
EOF

cat > "$LOCAL_REPO/.scratch/billing/issues/01-invoice.md" <<'EOF'
# 账单导出

Status: open
Labels: ready-for-human

## Acceptance criteria
- [ ] 导出 CSV 账单
EOF

cat > "$LOCAL_REPO/.scratch/issues/01-triage.md" <<'EOF'
# 根目录独立分诊任务

Labels: needs-triage

记录一条不归属任何 feature 容器的独立 Task。
EOF

cat > "$LOCAL_REPO/.scratch/misc/issues/01-cleanup.md" <<'EOF'
# 无容器目录的独立任务

Status: open
EOF
```

- **做**：双宿主刷新，核对任务分组与 Task Key。
- **应看到**：
  - 四张编号同为 `01` 的文件各自生成唯一 Task Key：`auth/01`、`billing/01`、`issues/01`、`misc/01`，均不带 `#` 且互不冲突。
  - `auth/01` 归属 `auth/spec`（具备 `## What to build` / `## Acceptance criteria` 与 `ready-for-agent`）；`billing/01`、`misc/01` 与 Deck 扩展的根目录 `issues/01` 均为独立 Task（其中 `issues/01` 因 `needs-triage` 位于“阻塞”分组）。
  - *（改 slug 保身份将在 3.2 登记占用后顺带验证，确认改名不丢 Occupancy。）*

### 2.3 双容器归属、`wayfinder` 标签、评论/围栏隔离、阻塞与解析诊断

在同一 `auth/` 目录补充以下文件，一次性核对双容器归属、显式 `Status:`、围栏/`## Answer`/`## Comments` 隔离、无效阻塞与编号碰撞诊断：

````sh
# 1. 带 Type + Status: claimed -> 归 auth/map，投影 wayfinder:research 与 claimed（不伪造 Occupancy）
cat > "$LOCAL_REPO/.scratch/auth/issues/02-token-research.md" <<'EOF'
# 调研刷新令牌策略

Type: research
Status: claimed (local-dev)
Blocked by: 01 (登录表单)

## Question
刷新令牌轮换时如何处理并发请求？

## Answer
建议采用宽限窗口。

## Comments
Status: done
- [x] 评论里的伪勾选项不应进入验收条件
EOF

# 2. 显式 Parent: map -> 归 auth/map；带自定义跨目录阻塞与无效阻塞（触发 missing-blocker 诊断）
cat > "$LOCAL_REPO/.scratch/auth/issues/03-logout-edge.md" <<'EOF'
# 注销边界核对

Parent: map
Blocked by: billing/01, 99

```markdown
Status: done
- [x] 代码围栏里的伪状态与伪勾选项必须忽略
```

> Status: done
> - [x] 引文里的伪状态与伪勾选项必须忽略

## Acceptance criteria
- [x] 已勾选全部验收项但顶部无关闭词，不应自动关闭
EOF

# 3. 归属不明（双容器并存，既无 Parent/Type 又无实现结构/triage 标签 -> ambiguous-parent，抑制 auth/spec Pending Closeout）
cat > "$LOCAL_REPO/.scratch/auth/issues/04-ambiguous.md" <<'EOF'
# 归属不明的笔记

这是一段既没写 Parent、也没写 Type 或验收条件的普通文本。
EOF

# 4. 同目录编号碰撞（05-a.md 与 5-b.md 均归一为 auth/05 -> duplicate-task-number）
cat > "$LOCAL_REPO/.scratch/auth/issues/05-a.md" <<'EOF'
# 碰撞文件 A
EOF
cat > "$LOCAL_REPO/.scratch/auth/issues/5-b.md" <<'EOF'
# 碰撞文件 B
EOF
````

- **做**：双宿主刷新，查看“任务”和“地图”（分别看 `auth/spec` 与 `auth/map`）及 `auth/02`、`auth/03` 详情。
- **应看到**：
  - **归属与标签**：`auth/02` 归属 `auth/map`，展示标签 `wayfinder:research` 与 `claimed`，被 `auth/01` 阻塞，**不**出现在“进行中”（无伪造 Occupancy），磁盘文件未被改写；`auth/02` 虽有 `## Answer` 和 `## Comments` 里的 `Status: done` 与 `- [x]`，仍处于开着状态且“描述”与“验收条件”不含 `## Answer` / `## Comments` 内容。
  - **围栏/引文与显式关闭**：`auth/03` 归属 `auth/map`，代码围栏与引文中的 `Status: done` 和 `- [x]` 未触发关闭或污染验收条件；验收条件全部勾选也仍为开着。
  - **解析诊断展示**：
    - 出现 `duplicate-task-number`（`auth/05` 碰撞并列出 `05-a.md`、`5-b.md`，`auth/05` 不进入任务列表且不可执行）、`ambiguous-parent`（`auth/04` 归属不明）与 `missing-blocker`（`auth/03` 阻塞引用 `99` 无效）。
    - **Claude Code**：停靠“任务”筛选栏上方出现 `warning` 框 `▲ 解析诊断（3）`（显示 `编号碰撞`、`归属不明`、`阻塞引用无效`）；输入框上方第一行末尾见 `▲ 3 诊断`；`auth/03` 详情在 `属于` 与 `描述` 之间见 `解析诊断 1`。
    - **Codex**：“任务”顶部出现橙框 `发现 3 条任务解析诊断`（分类 `.dk-tag` 分别为 `编号碰撞`、`归属不明`、`无效阻塞`），“地图”顶部按当前容器与墙上 Child Task 汇总出现 `发现 2 条任务解析诊断`；`auth/spec` 容器行带 `诊断 2`，`auth/04` 行带 `归属不明`，`auth/03` 行带 `被 billing/01 阻塞` 与 `存在无效阻塞`，详情页有 `诊断 1` 小节（`此 Task 有 1 条解析诊断`）。

### 2.4 抑制与触发 Pending Closeout + 显式关闭词与时间分离

- **做**：
  1. 先把 `auth/01` 顶部改为 `Status: done (verified)`（**不写** `Closed:` 行），保留 `auth/04`（归属不明）和 `auth/05`（碰撞），刷新双宿主。
  2. 核对 `auth/spec` 虽然唯一的 Child Task `auth/01` 已关闭（`1/1`），但因存在 `ambiguous-parent` 与 `duplicate-task-number` 诊断，**被抑制**而不进入 Pending Closeout。
  3. 解决诊断：删掉 `05-a.md`、`5-b.md`，并给 `auth/04` 加上 `Parent: map`（或删掉 `04-ambiguous.md`）；刷新双宿主。
  4. 在双宿主对进入 Pending Closeout 的 `auth/spec` 触发“收尾核对”（Claude Code 按 `k`；Codex 点金色“收尾核对”），**只看预填内容，不发送**，随后清空输入框。
  5. 确认完毕后进入第 3 节（第 3 节开头的命令会把 `auth/01` 重置为 `Status: open` 并创建带空格文件名的 `auth/06`）。
- **应看到**：
  - 步骤 1：`auth/01` 进入“已完成”，且因无显式 `Closed:`，Claude Code 右端写 `已解锁`、Codex 行右端不写关闭时间、详情写 `更新 MM-DD`（不拿文件 `mtime` 当关闭时间）；若测试 `Status: closed`、`resolved`、`wontfix`（含括号备注）均同样判关闭；`auth/02` 解除 `auth/01` 阻塞进入“可执行”。
  - 步骤 2：`auth/spec` 不显示 `◈` / “待收尾核对”。
  - 步骤 3：诊断清空后，`auth/spec` 立即进入 Pending Closeout（Claude Code 见 `◈`、金色进度条、`待收尾核对`、`k: 收尾核对`；Codex 见金色虚线框、`待收尾核对`、金色“收尾核对”按钮）。
  - 步骤 4：双宿主预填的收尾核对提示词均写明 `Spec auth/spec` 及 `（路径：.scratch/auth/spec.md）`。

---

## 3. 详情页相对路径、预填执行、手敲钩子、回报与跨宿主接管/释放

先准备两张可执行的本地 Task（其中一张文件路径含空格）：

```sh
cat > "$LOCAL_REPO/.scratch/auth/issues/01-login.md" <<'EOF'
# 登录表单

Status: open
Labels: ready-for-agent

## What to build
实现基础登录表单与校验。

## Acceptance criteria
- [ ] 支持邮箱和密码提交
- [ ] 错误提示清晰可见
EOF

cat > "$LOCAL_REPO/.scratch/auth/issues/06-session refresh.md" <<'EOF'
# 带空格路径的会话刷新

Status: open
Labels: ready-for-agent

## Acceptance criteria
- [ ] 带空格路径预填与手敲均可正确登记 Occupancy
EOF
```

### 3.1 双宿主详情页相对路径（无“在 GitHub 打开”）

- **做**：在 Claude Code（按回车或 `o`）与 Codex（点行或“详情”）分别打开 `auth/01` 和 `auth/06` 的详情页。
- **应看到**：
  - **Claude Code**：底部显示 `文件路径` 小节与纯文本 `.scratch/auth/issues/01-login.md`（及 `.scratch/auth/issues/06-session refresh.md`），**没有** `在 GitHub 打开` 链接。
  - **Codex**：返回栏**没有**“在 GitHub 打开”按钮；状态元数据行下方显示 `路径` 与可选取等宽文本 `.scratch/auth/issues/01-login.md`（可用鼠标划选复制，不是超链接，不触发 `ui/open-link`）。

### 3.2 Execute Prompt 预填、发送与改 slug 保身份

- **做（Claude Code）**：在“任务”选中 `auth/01` 按 `e`，检查输入框预填文本后发送（确认 `implement` 触发即可停下回合）；刷新核对 Occupancy。然后把 `.scratch/auth/issues/01-login.md` 重命名为 `.scratch/auth/issues/01-oauth-login.md`，再刷新。
- **做（Codex）**：在“任务”对带空格路径的 `auth/06` 点“执行”（同时顺手测一次从“地图”成就墙卡片钻取/执行，核对无 `NaN`），检查输入框预填文本后发送（确认 `implement` 触发即可停下回合），点“刷新”。
- **应看到**：
  - Claude Code 预填首行为 `/implement .scratch/auth/issues/01-login.md`（插件 Skill Source 带插件前缀），下文要求调用 `deck_report` 并写明 `with task "auth/01"`。
  - Codex 预填首行为 `$implement ".scratch/auth/issues/06-session refresh.md"`（含空格路径自动加双引号），下文写明 `with task "auth/06"`。
  - 发送后双宿主均登记为“进行中 · 本 Session”；Codex 抬头 Session 芯片旁显示 `▶ auth/06`，点击它直接打开 `auth/06` 详情（无 `NaN`）。
  - `01-login.md` 改名为 `01-oauth-login.md` 后，`auth/01` 的 Occupancy **保持不丢失**。

### 3.3 双宿主手敲 `/implement` 与 `$implement` 钩子

用空闲的可执行 Task（如 `billing/01`、`misc/01`）在两个宿主的输入框手敲发送（确认触发或观察结果后停回合），每次之后刷新 Pane 核对：

| 写法类型 | Claude Code 手敲示例 | Codex 手敲示例 | 应看到 |
| --- | --- | --- | --- |
| 裸编号（禁止猜号） | `/implement 01`、`/implement #01` | `$implement 01`、`$implement #01` | **均不登记 Occupancy**；Claude Code 弹中文 toast 提示不支持裸编号，Codex 静默不登记 |
| 过期路径（已改名） | `/implement .scratch/auth/issues/01-login.md` | `$implement .scratch/auth/issues/01-login.md` | **均不静默绑定**；Claude Code 弹中文 toast 提示路径未匹配索引并按 `r` 刷新，Codex 现读拒绝不登记 |
| 已索引相对路径（含 `./`） | `/implement ./.scratch/billing/issues/01-invoice.md` | `$implement ./.scratch/misc/issues/01-cleanup.md` | 成功登记对应 Task 为“进行中 · 本 Session” |
| 完整作用域 Task Key | 释放上一行的 `billing/01` 与 `misc/01` 后发 `/implement misc/01` | 释放上一行的 `billing/01` 与 `misc/01` 后发 `$implement billing/01` | 成功登记对应 Task 为“进行中 · 本 Session” |

### 3.4 Recommendation Request 与 `deck_report` 执行回报

- **做（推荐）**：在 Claude Code（切“下一步”按 `n`）和 Codex（切“下一步”点“我现在该做什么”并发送）各发起一次推荐。
- **应看到**：Task Snapshot 列出本地 Task Key（如 `auth/01`、`billing/01`），agent 调用 `deck_recommend` 传入字符串 Task Key 后，双宿主均显示“下一个成就”卡片；推荐可执行的本地 Task 时可点“执行这个 Task”，推荐 Spec/Map 或无效阻塞任务时显示对应不可执行原因（无执行按钮）。
- **做（执行回报）**：让正在执行 `auth/01`（或 `auth/06`）的 agent 调用 `deck_report`（传字符串 `task: "auth/01"`、`result` 与带 `text`/`source` 的 `evidence`），随后在双宿主打开该 Task 的详情页。
- **应看到**：`deck_report` 返回 `ok: true`；双宿主详情页“执行记录”均显示该 Session（含跨宿主名称）、时间、结果摘要与绿色 `✓` Acceptance Evidence 及出处；已关闭或打开的任务均正确标记 `hasEvidence`。

### 3.5 跨宿主可见、接管与手动释放

- **做**：
  1. 确认 Claude Code 占用着 `auth/01`、Codex 占用着 `auth/06`。
  2. 在 Codex 查看 `auth/01`（应写 `进行中 · Claude Code <8 位>`），在 Claude Code 查看 `auth/06`（应写 `Codex <8 位>`）。
  3. 在 Codex 对 `auth/01` 点“接管” → 核对就地出现接管确认（标题 `auth/01 正由 Claude Code <8 位> 执行`）→ 点“接管”确认 → 核对 Occupancy 转移给 Codex 并预填 `auth/01` 的最新路径 `.scratch/auth/issues/01-oauth-login.md`（不发，清空输入框）；在 Claude Code 刷新确认同步为 `Codex <8 位>`。
  4. 在 Claude Code 对 `auth/01` 按 `t` 接管回来（或对任一本 Session 占用按 `x` 释放）；另结束一个占着本地 Task 的 Session 使其变为 `Orphaned`，在另一宿主核对可接管（`t` / “接管”）或直接释放（`x` / “释放”）。
- **应看到**：所有字符串 Task Key 在两端的接管、释放、状态同步与焦点行为均正常，不出现 `NaN` 或键解析错误。

---

## 4. 多 worktree 隔离、软链跨 worktree 共享与结算安全

### 4.1 独立 `.scratch/` 彼此隔离 Occupancy

- **做**：
  1. 确保 `$LOCAL_REPO/.matt-deck/config.json` 已提交或同样存在于 `$LOCAL_WT/.matt-deck/config.json`（若未提交，临时复制 `.matt-deck/config.json` 到 `$LOCAL_WT/.matt-deck/config.json`）。
  2. 在 `$LOCAL_WT` 创建**独立**目录 `$LOCAL_WT/.scratch/auth/issues/01-oauth-login.md`（与 `$LOCAL_REPO/.scratch` 是两个不同实体目录）。
  3. 确保 `$LOCAL_REPO` 的 `auth/01` 当前由本机某个 Session 占用。
  4. 在 `$LOCAL_WT` 打开另一个 Session（Claude Code 或 Codex）打开 Pane，并在 `$LOCAL_WT` 运行 `node <检出>/plugin/cli/main.ts`（注意：此处读真实 `~/.matt-deck` 以验证隔离）。
- **应看到**：
  - `$LOCAL_REPO` 中 `auth/01` 显示“进行中”，而 `$LOCAL_WT` 中同一个 Task Key `auth/01` 显示“可执行”、`occupancies` 中没有 `$LOCAL_REPO` 的占用（两者真实路径不同，状态命名空间 `local:<realpath>` 完全隔离）。

### 4.2 软链指向同一实体目录跨 worktree / 双宿主共享 + 子级软链跳过诊断

- **做**：
  1. 先在 Pane 中释放第 3 节留在 `$LOCAL_REPO/.scratch` 上的测试 Occupancy（避免删除目录后在 `~/.matt-deck/deck.sqlite` 留下旧临时路径记录），然后把 `$LOCAL_REPO/.scratch` 的内容复制到 `$SHARED_DIR`，再把两个 worktree 的 `.scratch` 替换为指向 `$SHARED_DIR` 的符号链接：

  ```sh
  cp -R "$LOCAL_REPO/.scratch/." "$SHARED_DIR/" && \
  rm -rf "$LOCAL_REPO/.scratch" "$LOCAL_WT/.scratch" && \
  ln -s "$SHARED_DIR" "$LOCAL_REPO/.scratch" && \
  ln -s "$SHARED_DIR" "$LOCAL_WT/.scratch"
  ```

  2. 在 Claude Code（工作区 `$LOCAL_REPO`）登记 `auth/01` 的 Occupancy，在 Codex（工作区 `$LOCAL_WT`）打开 Pane 刷新查看。
  3. 在 `$SHARED_DIR/auth/issues/` 下额外放一个子级符号链接测试边界：

  ```sh
  ln -s "$SHARED_DIR/auth/issues/01-oauth-login.md" "$SHARED_DIR/auth/issues/09-link.md"
  ```

  刷新双宿主后删除该子级软链（`rm "$SHARED_DIR/auth/issues/09-link.md"`）。
- **应看到**：
  - 两个 worktree 和两个宿主看到的 `auth/01` 共用同一份 Occupancy 与执行回报（因 `realpath` 同为 `$SHARED_DIR`），且可跨 worktree 互看、接管与释放。
  - 子级符号链接 `09-link.md` 不会被当成 Task 读入，双宿主均展示 `symlink-skipped` 诊断（Claude Code：`已跳过符号链接`；Codex：`跳过符号链接`）。

### 4.3 结算安全（临时移走文件不误释放，改 `Status: done` 后自动释放）

- **做**：
  1. 确保 `auth/01` 当前处于某 Session 的 Occupancy 下（在“进行中”）。
  2. 临时移走该文件（模拟切分支或编辑器原子保存窗口）：

  ```sh
  mv "$SHARED_DIR/auth/issues/01-oauth-login.md" "$ACCEPT_ROOT/01-oauth-login.md.bak"
  ```

  3. 在 Claude Code 按 `r`、Codex 点“刷新”，并运行 `(cd "$LOCAL_REPO" && node <检出>/plugin/cli/main.ts)` 查看 `occupancies`。
  4. 先把仍为 `Status: open` 的文件移回，在双宿主刷新确认 `auth/01` 回到“进行中”且 Occupancy 完好：

  ```sh
  mv "$ACCEPT_ROOT/01-oauth-login.md.bak" "$SHARED_DIR/auth/issues/01-oauth-login.md"
  ```

  5. 再把 `01-oauth-login.md` 顶部改为 `Status: done`，在双宿主刷新并运行 `cli/main.ts`。

- **应看到**：
  - 步骤 3 移走文件并刷新后，`cli/main.ts` 的 `occupancies` 中 **`auth/01` 的 Occupancy 仍然保留**，未被误释放（且始终支持手动释放）。
  - 步骤 4 移回打开态文件并刷新后，`auth/01` 仍保持原有 Occupancy 在“进行中”。
  - 步骤 5 改为 `Status: done` 并刷新后，`auth/01` 进入“已完成”，其 Occupancy **自动释放**（`cli/main.ts` 的 `occupancies` 不再含 `auth/01`），且 Claude Code 弹出 `◆ 成就已解锁  auth/01 登录表单  ·  <已关> / <总数>` toast。

---

## 5. GitHub Issues 回归与换源防串

### 5.1 已有 GitHub Issues 项目回归

- **做**：在已有 GitHub Issues Configured Project（`$GH_REPO`）中分别打开 Claude Code Pane 与 Codex 标签页 Pane，并运行 `(cd "$GH_REPO" && node <检出>/plugin/cli/main.ts)`。
- **应看到**：
  - 任务分组、`#<数字>` 展示、Map View、既有 Occupancy 与执行回报均正常无破坏。
  - Task 详情仍正常显示“在 GitHub 打开”（且不出现本地“文件路径”/“路径”行）；`cli/main.ts` 中 `occupancies[].task` 仍为正整数。
  - 预填执行、手敲 `/implement #<数字>` 与 `$implement #<数字>`、推荐、接管与释放照常工作。

### 5.2 切换配置与改指软链防串源

- **做（改指软链）**：
  1. 在 `$SHARED_DIR_ALT` 放入一组完全不同的本地任务（例如 `alt/spec.md`、`alt/issues/01-other.md`）。
  2. 在 `$LOCAL_REPO` 的 Claude Code 与 Codex 均开着 Pane 时，把软链原子改指到 `$SHARED_DIR_ALT`：

  ```sh
  ln -sfn "$SHARED_DIR_ALT" "$LOCAL_REPO/.scratch"
  ```

  3. 在双宿主刷新，并确认原 `$SHARED_DIR` 里的任务与 Occupancy 不再出现、`$SHARED_DIR_ALT` 的任务与 Occupancy 独立呈现（不命中 15 秒旧缓存）。
- **做（切换配置 + 跨源回报防护）**：
  1. 在 `$LOCAL_REPO` 修改 `.matt-deck/config.json`（例如重跑配置把 `taskSource.path` 改为自定义目录 `docs/tasks`，或临时切到 `github-issues` 再切回 `local-markdown`），立即刷新 Pane。
  2. 在本地 Markdown 项目的对话里让 agent（或用独立 `HOME=$(mktemp -d)` 的 Deck 服务进程）尝试用不匹配来源格式的键调用 `deck_report`（例如在本地 Markdown 来源下传数字 `task: 1`；或在 GitHub Issues 来源下传 `task: "auth/01"`）。
- **应看到**：
  - 改指软链或修改配置后，刷新立刻反映新来源的任务与状态，不复用旧源缓存，也不发生 Occupancy 跨源误释放。
  - 跨源键调用 `deck_report` 被明确拒绝（`ok: false`，不写入新来源状态表）。

---

## 6. 清理

完成全部实测后按顺序清理，确保不留测试占用或临时目录：

1. 在 `$LOCAL_REPO`（以及切换过的 `$SHARED_DIR` / `$SHARED_DIR_ALT`）的 Pane 中把测试期间仍未释放的 Occupancy 逐个点“释放”（或关闭对应测试 Task 文件后刷新一次自动释放）。
2. 确认没有测试目录残留 `chmod 000` 权限，删除临时目录：

   ```sh
   git -C "$LOCAL_REPO" worktree remove --force "$LOCAL_WT" 2>/dev/null || true
   rm -rf "$ACCEPT_ROOT"
   ```

3. 确认 `$GH_REPO` 工作区干净、`.matt-deck/config.json` 未被改动；在 Codex 中按需清理临时测试会话。

---

## 7. `#173` 验收评论模板（直接复制填写）

```markdown
已在真实 Claude Code 终端与真实 Codex 桌面应用完成里程碑三（#165）端到端验收（对照 `docs/local-markdown-manual-checklist.md`）。

- Claude Code 版本：`<版本>`
- Codex 桌面应用版本：`ChatGPT.app <版本号> (<构建号>)`
- `codex-cli` 版本：`<桌面应用自带版本>`（终端 `codex --version`：`<版本>`）
- Node 版本：`<版本>`
- Deck 提交号：`<sha>`
- 测试日期：`<YYYY-MM-DD>`

### 1. 清单逐项结果

| 节号 | 项目 | Claude Code | Codex | 实测说明 / 原因 |
| --- | --- | --- | --- | --- |
| 1.1 | 配置技能预填、冲突确认与路径校验 | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 1.2 | `ENOENT` 空目录打开与无 `gh` 离线可用 | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 1.3 | 本地来源错误（断链 / 非目录 / 无权限） | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 2.1 | 空 Spec / Map（0/0 不误触发 Pending Closeout） | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 2.2 | 多 feature 同号隔离、根目录 `issues/` 与独立任务 | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 2.3 | 双容器归属、`wayfinder`/`claimed`、围栏隔离与解析诊断 | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 2.4 | 显式 `Status:` 关闭词、时间分离与 Pending Closeout | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 3.1 | 详情页 Workspace 相对路径且无“在 GitHub 打开” | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 3.2 | Execute Prompt 路径/Task Key 与改 slug 保身份 | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 3.3 | 手敲 `/implement` 与 `$implement` 认路径/完整键、拒猜裸号与过期路径 | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 3.4 | Recommendation Request 与 `deck_report` 执行回报 | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 3.5 | 跨宿主可见、接管与手动释放（含 Orphaned） | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 4.1 | 多 worktree 独立 `.scratch/` 隔离 Occupancy | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 4.2 | 软链指向同一实体目录跨 worktree/双宿主共享与子级软链诊断 | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 4.3 | 临时移走文件不误释放、改 `Status: done` 后自动释放 | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 5.1 | 已有 GitHub Issues 项目回归无破坏 | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |
| 5.2 | 切换配置与改指软链防串源（含跨源 `deck_report` 拒绝） | 成立 / 不成立 / 没做 | 成立 / 不成立 / 没做 | |

### 2. `#173` 验收标准核对

- [ ] 隔离本地 Markdown 测试项目（无 GitHub remote）中，双宿主配置技能预填、`ENOENT` 空目录打开、新建 Spec/Map 与多 feature 同号子任务展示、双容器归属与 Pending Closeout 全部通过。
- [ ] 双宿主详情页显示 Workspace 相对路径且无“在 GitHub 打开”、Execute Prompt 传相对路径给 `implement` 并传 Task Key 给 `deck_report`、手敲 `/implement` 与 `$implement` 识别路径与完整键并拒猜裸号、执行回报与接管/释放全部通过。
- [ ] 多 worktree 下独立 `.scratch/` 彼此隔离 Occupancy，软链指向同一实体目录时双宿主共享 Occupancy，临时移走文件不误释放、改 `Status: done` 后自动释放全部通过。
- [ ] 已有 GitHub Issues 项目回归无破坏，切换配置/改指软链后不发生串源。

### 3. 发现的问题与对应 Task

- [ ] 本次验收未发现新问题。
- [ ] 发现以下问题并已分别建立 Task：
  - `#<编号>`：`<一句话现象与对应节号>`
```
