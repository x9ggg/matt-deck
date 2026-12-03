---
status: accepted
---

# Codex 侧采用 GitHub Release 零依赖发布归档与本机托管目录分发

Deck 在 Codex 桌面应用侧不再只依赖用户手动 `git clone` 仓库并自行维护本地检出，而是通过 GitHub Release 分发零依赖运行时归档（`matt-deck-plugin-v<version>.tar.gz` 与 `SHA256SUMS`），经 POSIX 一键安装脚本 `scripts/install-codex.sh` 部署到用户级固定托管目录 `~/.matt-deck/plugin`，并由 `plugin/cli/codex.ts` 新增严格只读的 `status` 与仅替换托管目录的原子 `update` 子命令；同时继续将手动 `git clone` 本地检出（`node matt-deck/plugin/cli/codex.ts install`）保留为一等开发与离线路径。

## Considered Options

- **以 npm 全局包分发（`npm i -g`）**：被否决。需要额外维护包注册表命名与发布凭据；并且使用 `nvm`、`fnm` 等 Node 版本管理器切换版本时，全局安装路径会随之漂移，导致写入 `~/.codex/config.toml` 的入口路径失效。
- **复用 Claude Code 插件缓存目录**：被否决。Claude Code 缓存路径内嵌版本号段，升级后路径会变化，无法作为 Codex 长期固定的入口；同时会把未安装 Claude Code、仅使用 Codex 桌面应用的用户排除在外。
- **通过 `npx` 临时拉起**：被否决。`npx` 的缓存目录不稳定，不适合作为 `~/.codex/config.toml` 中供宿主每次按需启动 Deck 服务的固定 `command`/`args` 目标。
- **令 `uninstall` 默认删除 `~/.matt-deck/plugin`（或在 v0.4.0 提供 `--purge`）**：被否决（v0.4.0 不纳入）。默认保留托管目录可使 `uninstall` 保持单一职责——仅撤销 Codex 宿主集成，绝不触碰 `~/.matt-deck/deck.sqlite`；同时让经 `node ~/.matt-deck/plugin/cli/codex.ts uninstall` 卸载的用户仍保留本地 `install` 入口，并避免递归自删遇到父级符号链接或手动检出共享同一 `plugin.json` 等高风险边界。`uninstall` 改为打印保留的托管目录路径，并明确提醒用户可单独删除 `~/.matt-deck/plugin` 而保留 `~/.matt-deck/deck.sqlite`（未来若新增 `--purge`，须先满足非符号链接校验、托管归属标记与清单完整校验、与当前手动检出真实路径隔离以及绝不触碰 `deck.sqlite` 等前置条件）。
- **在 `update` 中自动迁移手动 `git clone` 注册或顺带重写宿主配置**：被否决。`update` 静默改写 `~/.codex/config.toml` 可能劫持开发者在全部项目中正在使用的本地仓库检出；同时写入宿主配置会削弱 `update` 对 `~/.codex/hooks.json` 零写入的硬保证，增加破坏 Codex 钩子信任记录的风险。
- **对 `mkdir` 目录锁采用基于 PID/超时的自动破锁，或另建独立 SQLite 锁库**：被否决。基于 PID 或超时自动拆除 `mkdir` 锁存在 TOCTOU 竞态：两个并发更新进程可能同时观察到已退出 PID，导致彼此误删对方刚建立的活锁。独立 SQLite 锁库则会给 POSIX `sh` 一侧引入跨壳层复杂度，且会在 Node 22 下触发 `node:sqlite` 实验性警告。改用不自动回收的 POSIX `mkdir` 互斥目录锁 `~/.matt-deck/.plugin.lock`，由 `sh` 与 Node 两侧以相同原子原语共享。
- **为 `status` 采用四态退出码方案（`0/1/2/3`）**：被否决。为与 `plugin/cli/main.ts`、`plugin/cli/end-session.ts` 及 `plugin/cli/codex.ts` 既有的 `0/1/2` 退出码约定保持一致，继续采用三态退出码，并在输出中携带稳定的机器可读英文原因码，以区分 `unregistered`（未注册）与配置损坏、路径漂移或切换残留。

## Consequences

- **发布归档、版本唯一真相与校验和契约**：
  - `plugin/.claude-plugin/plugin.json`（`version`）、`plugin/server/main.ts`（`serverInfo.version`）、`plugin/codex/pane.html`（`appInfo.version`）与 Git Release 标签 `v<version>` 四处必须完全一致，作为发布流程与安装/更新流程共同遵守的版本一致性门禁。
  - 每个 GitHub Release 附带两个资产：`matt-deck-plugin-v<version>.tar.gz` 与 `SHA256SUMS`。`SHA256SUMS` 采用标准两空格 `shasum -a 256` 格式：`<64-hex>  matt-deck-plugin-v<version>.tar.gz`。
  - 归档具有固定布局：唯一顶层目录 `matt-deck-plugin/`，仅包含 `plugin/` 运行时文件；严禁包含 `node_modules`、`.git`、测试文件或任何本机私有路径，严禁包含符号链接、硬链接或特殊文件类型。归档内必须包含 `package.json`、`.claude-plugin/plugin.json`、`server/main.ts`、`cli/codex.ts`、`cli/main.ts`、`cli/end-session.ts`、`codex/pane.html`、`skills/configure/SKILL.md` 及它们运行期引用的其余 `plugin/` 源码。
- **最新版本解析、固定版本钉选与下载源限制**：
  - 解析 `latest` 时请求 `<releaseBaseUrl>/releases/latest` 的 HTTP 302 重定向目标，从 `/releases/tag/v<version>` 提取目标版本，避免触碰未认证 GitHub REST API 每小时 60 次的速率限制。
  - 校验解析出的 SemVer 标签合法后，将 `matt-deck-plugin-v<version>.tar.gz` 与 `SHA256SUMS` 一并固定从 `<releaseBaseUrl>/releases/download/v<version>/...` 下载，消除下载途中新版本发布造成的归档与校验和 TOCTOU 失配。
  - 支持通过 `--version v<version>`（或环境变量 `MATT_DECK_VERSION`）显式钉选版本，并通过 `MATT_DECK_RELEASE_BASE_URL`（默认 `https://github.com/x9ggg/matt-deck`）覆盖下载基址以支持隔离的本机回环 mock HTTP 测试；除明确指向本机回环主机（`127.0.0.1`、`localhost`、`[::1]`）外，拒绝所有非 HTTPS 基址。
- **解压前与切换前强制校验**：
  - 解压前校验 `SHA256SUMS` 恰好包含一条合法 SHA-256 记录且文件名精确匹配 `matt-deck-plugin-v<version>.tar.gz`，整包 SHA-256 必须完全匹配后才允许解包。
  - 在私有空暂存目录解压前/后检查全部 tar 条目，拒绝绝对路径、含 `..` 的路径穿越、`matt-deck-plugin/` 之外的前缀、任何符号链接/硬链接/特殊文件类型以及 `node_modules`。
  - 切换目录前核验解压出的全部必需入口文件，并确认 `.claude-plugin/plugin.json`（`version`）、`server/main.ts`（`serverInfo.version`）与 `codex/pane.html`（`appInfo.version`）全部等于目标 `<version>`。
  - 安全边界说明：同源 Release 内的 `SHA256SUMS` 用于防范下载损坏与资产错配，不等同于独立发布者密钥签名。
- **本机托管目录边界、归属标记与目录锁**：
  - 严格状态边界：`~/.matt-deck/plugin` 仅存放只读托管副本，与本机状态 `~/.matt-deck/deck.sqlite`（及其 `-wal`/`-shm` 伴生文件，见 ADR-0005）彻底分离；用户不得在 `~/.matt-deck/plugin` 内保存私人文件，升级会整树替换该目录。
  - 归属标记与目录布局：归档内唯一顶层目录 `matt-deck-plugin/` 解包后整体作为托管副本根目录 `~/.matt-deck/plugin`（使 `server/main.ts`、`cli/codex.ts`、`.claude-plugin/plugin.json` 直接位于其下）；安装器与更新器在暂存目录内写入并核验归属标记 `.matt-deck-managed`（内容为 `{ "managed": true, "version": "<version>" }`）后再切入，保证托管副本生效瞬间即具备完整归属证明。
  - 同文件系统操作槽位均位于 `~/.matt-deck/` 下：互斥目录锁 `~/.matt-deck/.plugin.lock` 以 POSIX `mkdir` 原子获取（永不按 PID 或超时自动破锁；若已存在，立即以退出码 `1` 失败并打印锁路径，提示用户先确认无并发运行再清理崩溃遗留锁）；私有空暂存目录 `~/.matt-deck/.plugin.staging.<pid>` 在失败路径始终清理；固定备份槽为 `~/.matt-deck/.plugin.prev`。
  - 形状与归属预检：若 `~/.matt-deck`、`~/.matt-deck/plugin` 或 `~/.matt-deck/.plugin.prev` 为符号链接、非目录、不可写，或已存在的 `plugin`/`.plugin.prev` 缺少合法托管归属（有效 `.matt-deck-managed` 且 `.claude-plugin/plugin.json` 中 `name` 为 `"matt-deck"`），立即以退出码 `1` 拒绝且不改动磁盘上的任何文件。
- **两阶段原子切换、回滚与跨入口崩溃恢复状态机**：
  - **首次安装**（`plugin` 与 `.plugin.prev` 均不存在）：`rename(staging, plugin)` → 核验新 `plugin` 入口 → 释放 `.plugin.lock`。
  - **就地升级**（已存在合法托管 `plugin`）：`rename(plugin, .plugin.prev)` → `rename(staging, plugin)` → 核验新 `plugin` 关键入口 → 删除 `.plugin.prev` → 释放 `.plugin.lock`。若第二步 `rename` 失败，立即尝试 `rename(.plugin.prev, plugin)` 回滚；若回滚也失败，保留磁盘现场并打印各相关精确路径，不继续删除。
  - **微秒级切换间隙与外部恢复**：两次 `rename` 之间存在极短窗口，若进程恰好在此处被强杀，`~/.matt-deck/plugin/cli/codex.ts` 会暂时缺席；因此崩溃恢复逻辑既运行于 `codex.ts update` 持锁后的启动阶段，也必须同样内置于托管目录之外的 `scripts/install-codex.sh` 中。
  - **持锁后的崩溃恢复规则**：
    - `plugin` 缺失且 `.plugin.prev` 为合法托管目录：自动执行 `rename(.plugin.prev, plugin)` 恢复后再继续。
    - `plugin` 与 `.plugin.prev` 均为合法托管目录（第二次 `rename` 后、清理 `.plugin.prev` 前中断）：先核验 `plugin` 完整有效，再清理 `.plugin.prev`。
    - 两者任一为符号链接、非目录或缺少合法托管归属（或 `plugin` 校验失败）：立即以退出码 `1` 停止并输出精确路径，不删除任何文件。
- **一键安装脚本两阶段执行与分步报告**：`scripts/install-codex.sh` 先原子部署或更新 `~/.matt-deck/plugin`，再调用 `node "$HOME/.matt-deck/plugin/cli/codex.ts" install` 完成宿主注册与钩子接入。若托管目录部署成功而 `codex.ts install` 返回非零退出码（例如 `~/.codex/config.toml` 不可写或存在手写注册写法），脚本必须分别清晰报告两步结果，并引导用户修复原因后直接重跑 `node "$HOME/.matt-deck/plugin/cli/codex.ts" install`。
- **Codex 钩子信任保护与 `update` 零宿主写入硬边界**：
  - `codex.ts update` 仅替换 `~/.matt-deck/plugin`，绝不写入 `~/.codex/config.toml`、`~/.codex/hooks.json`（及其备份 `~/.codex/hooks.json.before-matt-deck`）、`~/.agents/skills/matt-deck-configure`（及其 `agents/openai.yaml`）或 `~/.matt-deck/deck.sqlite`，也绝不调用 `forgetHookCalls`。
  - 因托管路径固定不变且 `hooks.json` 逐字节未改动，Codex 在 `~/.codex/config.toml` 的 `hooks.state` 中记录的钩子信任保持有效（见 ADR-0006），升级后无需再次在终端重新信任钩子，只需重启 Codex 桌面应用以重新加载 Deck 服务与 Pane 页面。
  - `plugin/skills/configure/SKILL.md` 随托管目录原地更新，`~/.agents/skills/matt-deck-configure/SKILL.md` 外层包装持续指向该固定路径；若未来版本确需修改外层包装模板或 `agents/openai.yaml`，再引导用户重跑新版 `install`。
- **`update` 联网前前置护栏**（均在发起任何 HTTP 请求之前执行，即使目标版本与当前版本一致也不例外）：
  - 从手动 `git clone` 检出调用（`realpath(PLUGIN) !== realpath(~/.matt-deck/plugin)`）：联网前以退出码 `1` 退出，指引改用 `git pull` + `node .../cli/codex.ts install`，或运行一键安装脚本切换到托管模式。
  - 从托管副本调用，但 `~/.codex/config.toml` 缺少 `[mcp_servers.matt_deck]` 注册、不可读或含手写注册/未闭合结构、注册的 `server/main.ts` 指向另一份路径（例如手动检出），或注册的 `command`（`node`）缺失或不可执行：联网前以退出码 `1` 退出，报告具体原因并给出精确修复命令 `node "$HOME/.matt-deck/plugin/cli/codex.ts" install`（当当前全局注册指向手动检出时，必须显式提醒重跑该命令会将全局注册切离手动检出）。
  - 前置护栏全部通过并确定目标版本后，若当前版本已等于目标版本：输出 `已是最新版本 v<version>` 并以退出码 `0` 结束，零归档下载、零磁盘写入。
- **`uninstall` 契约**：维持既有撤销行为（移除 `~/.codex/config.toml` 中的 `[mcp_servers.matt_deck]` 注册、移除 Deck 生成的 `matt-deck-configure` 技能与 `agents/openai.yaml`、按逐字节还原或摘除语义移除 `~/.codex/hooks.json` 中的 Deck 钩子），绝不触碰 `~/.matt-deck/deck.sqlite`，默认保留 `~/.matt-deck/plugin` 并在输出中打印其路径与“可单独手动删除 `~/.matt-deck/plugin` 而不影响 `~/.matt-deck/deck.sqlite`”的明确提示。
- **`status` 严格只读契约、退出码与稳定原因码**：
  - 严格只读：不创建、不修改、不加锁、不迁移任何文件或目录，不打开 `~/.matt-deck/deck.sqlite`，不执行注册里的 `node`，不启动 Deck 服务，不联网。
  - 输出面向人的中文诊断（并附稳定英文原因码供测试与排障）：安装模式（`managed` / `manual` / `unregistered`）、当前 CLI 路径与版本、托管目录 `~/.matt-deck/plugin` 的存在性/归属标记/版本、`~/.codex/config.toml` 中 `[mcp_servers.matt_deck]` 的 `command`（`node` 存在性与可执行性）及 `args`（`server/main.ts` 存在性与可读性）、`~/.agents/skills/matt-deck-configure` 技能与 `agents/openai.yaml` 的归属标记及指向目标一致性、`~/.codex/hooks.json` 中 Deck 钩子的存在性（明确注明 Codex 钩子信任状态与桌面应用当前已加载版本均属宿主运行态，无法通过静态检查核实），以及 `~/.matt-deck/.plugin.lock` 与 `~/.matt-deck/.plugin.prev` 是否存在切换残留。
  - 退出码约定：`0` 表示处于健康激活的 `managed` 或 `manual` 安装态且静态检查全部通过；`1` 表示未注册（含正常执行 `uninstall` 后保留托管副本的情形，报 `unregistered`）或存在任意静态检查失败、配置/目标漂移或切换残留，稳定原因码包括 `unregistered`、`config-invalid`、`node-missing`、`plugin-missing`、`registration-drift`、`skill-missing`、`skill-drift`、`hook-missing`、`hooks-invalid`、`swap-incomplete`、`lock-present`；`2` 表示参数错误。
- **手动检出并存与无常驻原则延续**：手动 `git clone` 本地检出（`node matt-deck/plugin/cli/codex.ts install`）作为开发与离线环境的一等路径长期保留，与托管分发模式互不覆盖；整个分发、诊断与更新链路延续 ADR-0005，不引入后台常驻进程或静默自动更新器。
