---
status: accepted
---

# 本地 Markdown 任务来源采用作用域任务键、目录真实路径身份与显式关闭状态

里程碑三为 Deck 引入本地 Markdown 作为第二种 Task Source（见 ADR-0004），直接兼容未改动的 Matt skills 本地模板（`.scratch/<feature>/spec.md`、`map.md`、`issues/<NN>-<slug>.md`，以及 Deck 扩展的根目录独立任务 `<root>/issues/<NN>-<slug>.md`）。Deck 将 Task 的持久标识（Task Key）、展示文字与文件位置分离；以配置任务根目录的真实路径（`realpath`）区分本机状态命名空间；以文件顶部显式 `Status:` 判定关闭状态；并在 SQLite 中为本地文本键增设独立表，保持既有 GitHub Issues 整数表与数字工具契约完全兼容。

## Considered Options

- **要求本地 Markdown 改用全局唯一整数编号**：被否决。Matt skills 的 `to-tickets` 与 `wayfinder` 官方模板在每个 feature 目录内各自从 `01` 起号，且 `spec.md` 与 `map.md` 没有数字编号；强迫用户改写技能模板或手工维护全局编号违背 ADR-0001。
- **扫描文件时按排序动态分配整数编号**：被否决。新增或重命名目录会导致已有 Task 编号漂移，令本机 SQLite 中的 Occupancy 与执行回报串号。
- **把现有 SQLite `occupancies`/`reports` 表的 `task` 列原地迁移为 `TEXT`**：被否决。旧版 Deck 服务进程仍按整数读取并存入 JS `Map`，双宿主并行升级期间会因 `"12"` 与 `12` 失配而看不到同一份 GitHub Occupancy；此外 `inspect` 承诺只读旧库、不建表也不迁移。
- **按 git common-dir 跨 worktree 共享本地 Markdown 状态**：被否决。`.scratch/` 常处于 `.gitignore` 或各分支不同步状态；若未提交文件在另一 worktree 不存在，共用 `identity` 会导致对方刷新时误释放正在进行的 Occupancy。
- **把“所有验收勾选项已勾选”或 `## Answer` 出现视为任务关闭**：被否决。验收勾选项进度不等于任务已关闭，且会破坏 Spec 的 Pending Closeout 语义与人工决断边界。

## Consequences

- **作用域 Task Key 与兼容契约**：GitHub Issues 的 Task Key 为规范数字字符串（如 `"12"`，展示 `#12`），工具与响应继续兼容整数入参/字段；本地 Markdown 的 Task Key 为 `<feature>/spec`、`<feature>/map`、`<feature>/<NN>` 与根目录独立任务 `issues/<NN>`（`<NN>` 按数值归一化，如 `1` 与 `01` 归一为 `01`）。修改标题或文件名 slug 后缀不改变身份；修改 feature 目录名或编号视为新任务，同一作用域编号不可复用。
- **SQLite 增量兼容**：GitHub Issues 继续读写既有整数键表（`occupancies`、`reports`），本地 Markdown 读写新增文本键表，由持久层按来源类型路由；`inspect` 对旧库仍保持严格只读。
- **配置与路径边界**：`.matt-deck/config.json` 写作 `{ "taskSource": { "type": "local-markdown", "path": ".scratch" } }`，`path` 相对 Workspace 根目录，拒绝绝对路径、`~`、`..` 与 `.`。允许配置的根本身是符号链接（供用户主动跨 worktree 共享），但根下只枚举约定层级的普通文件，跳过并诊断子级软链。
- **`identity` 与结算安全**：本机状态命名空间取 `local:<realpath(taskDir)>`；根目录尚未创建（`ENOENT`）时返回空列表、不编造 `identity` 且不触发结算；断链、无权限或普通文件冒充目录时返回可区分的 `TaskSourceError`。本地来源只在明确读到某 Task 处于关闭状态时自动释放其 Occupancy，文件临时缺席（切分支或编辑器原子保存）保留占用并支持手动释放。
- **显式状态、显式容器与双容器归属**：仅以顶部 `Status:`（兼容 `Status:`、`**Status:**` 与 YAML frontmatter `status:`，避开代码围栏、引文、`## Answer` 与 `## Comments`）判定关闭态（`done`、`closed`、`resolved`、`wontfix`，可带括号备注）；`Type:` 映射为 `wayfinder:<type>`，`Status: claimed` 投影为可见标签 `claimed` 且不伪造 Occupancy、不反写文件；解锁统一以阻塞者关闭为准。任务内核显式区分 `kind: 'task' | 'spec' | 'map'`，且 `Pending Closeout` 要求至少有一个 Child Task。同目录并存 `spec.md` 与 `map.md` 时均展示，子项按“显式 `Parent:` → 带 `Type:` 归 Map → 普通工单归 Spec”归属；归属不明或同目录编号碰撞时给出可见诊断、抑制误收尾并禁止执行冲突键。
- **预填、钩子与详情位置**：`Execute Prompt` 传给 `implement` 技能使用 Workspace 相对路径（契合 Matt skills 取票约定），传给 `deck_report` 使用稳定 Task Key；提交钩子识别已索引相对路径或完整 Task Key，绝不猜测裸 `01`/`#01`。Task 详情按来源返回 Web URL 或 Workspace 相对路径；首版不做 `file://` 链接或本地文件服务。
- **时间与换源安全**：`updatedAt` 优先取显式有效时间否则取文件 `mtime`，`closedAt` 仅取显式有效关闭时间否则为 `null`（绝不拿 `mtime` 充当关闭时间）。Deck 服务与 `inspect` 通过统一按配置选源函数解析来源，缓存、在途请求与报告归源均绑定来源身份，防止切换配置或改指软链后迟到响应污染新源。
