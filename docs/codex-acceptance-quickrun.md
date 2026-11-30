# Codex 桌面应用验收速跑手册（#81 与 #92）

在真实 Codex 桌面应用（`ChatGPT.app`）中，用最少重启次数走完里程碑二验收（`#81`）与标签页可见性核对（`#92`）。

- **与原清单的关系**：完整背景与探针出处见 [`docs/codex-manual-checklist.md`](codex-manual-checklist.md)。本手册保留所有原节号（`1.1`–`11`），完整追溯规格 `#64` 的 40 条用户故事。
- **分级与耗时**：
  - **P0（必跑，无 `sudo` / 无旁白）**：核心宿主行为 + `#92` 全部 4 种隐藏场景与 2 秒轮询 + `#81` 主闭环。主动操作约 **15–20 分钟**，另含 `#92` / `7.1` 计时等待约 13 分钟（已重叠压到最低）。
  - **P1（条件 / `sudo` / VoiceOver / 畸形技能矩阵）**：同样对应原清单的 `**要核对**` 项，直接插在既有重启窗口内（不增加重启）；本机不适用或跳过时，在 `#81` 评论里标 `没做` 并写原因。
- **术语**：沿用 [`GLOSSARY.md`](../GLOSSARY.md)（`Host`、`Session`、`Pane`、`Task`、`Spec`、`Map`、`Child Task`、`Blocking Edge`、`Map View`、`Occupancy`、`Orphaned`、`Acceptance Evidence`、`Pending Closeout`、`Recommendation`、`Execute Prompt`、`Configured Project`、`Skill Source`、`Task Source`、`Workspace`）。

## 重启总览（6 次测试重启 + 1 次还原重启）

| 轮次 | 重启前动作 | 本轮覆盖（P0） | 同窗口顺手做（P1） |
| --- | --- | --- | --- |
| 第 0 轮 | 退应用 + 卸载干净 + `install` | `1.1`、`1.2`、`1.7`、`1.3`（终端信任，不发消息） | `1.3` 原已信任钩子、`1.4` `config.toml` 原有钩子 |
| 重启 1 | 外观设**浅色**后重启 | `1.5`（含 `2.2`、`3.7`）、`5`（浅色与双向切换）、`2.1`/`2.3`/`2.4`、`3.1`–`3.6`/`3.8`、`4`、`6.1`、`9`（详情/键盘/地图/技能） | 准备中目录软链接加载核对、`3.6` 特殊技能与文件链接、`9` 旁白读验收条件 |
| 重启 2 | 外观设**深色** → 退应用 → 挪 `<检出>`（`1.6`）→ 注入 `#probe-log` → 重跑 `install` | `5`（深色冷启动并还原外观）、`1.6`、`1.8`、**`6.2`（`#92` 专项 4 场景 + 2s 轮询）**、`7.1`、`7.2` | — |
| 重启 3 | 保留 `#probe-log` 重开 | `7.3`（Pane 恢复）、`8.1`–`8.5`、`8.6`（路径 A）、`8.7`、`8.9` | `3.9`（`/etc/hosts` 钩子慢）、`8.6`（路径 B）、`8.8`（VoiceOver） |
| 重启 4 | 退应用 → `git checkout plugin/codex/pane.html` | `9`（确认无 `#probe-log`）、`7.3`（钩子恢复与重启后 `$implement`） | `9`（`#147` + `#148` 共 7 个临时技能目录，合为单次重启） |
| 重启 5 | `uninstall` 后重启 | `10`（菜单无 Matt Deck） | — |
| 重启 6 | 重跑 `install` 后重启（不去终端） | `10`（橙色提示重现、验证信任是否留存） | `8.8` 旁白读钩子提示 |
| 还原重启 | 切回日常检出 `install`（或按原状 `uninstall`） | `10` 末尾 + `11` 全量回滚与清理 | — |

## 安全准备与基线记录

> **硬约束**：① 绝不用日常检出（`1.6` 挪目录会断掉其他 worktree 的 gitdir 链接）；② 不要在 `ChatGPT.app` 内的 agent 里跑本手册（退应用会切断自身）；③ 开跑前让其他 Codex Session 停在回合之间。

### 1. 记录版本与建专用目录

```sh
# 记录环境基线（只读）
defaults read /Applications/ChatGPT.app/Contents/Info.plist CFBundleShortVersionString
defaults read /Applications/ChatGPT.app/Contents/Info.plist CFBundleVersion
codex --version          # 另记桌面应用自带 codex-cli 版本
node -v && gh auth status

# 专用检出（替换 <平常的检出> 为本地仓库或 GitHub 仓库地址）
DECK_TEST="$(mktemp -d)/matt-deck"
git clone <平常的检出> "$DECK_TEST"
git -C "$DECK_TEST" rev-parse --short HEAD

# 1.5 用的未配置目录（不可建在任何现有 git 仓库内部）
UNCONFIG_DIR="$(mktemp -d)"
git -C "$UNCONFIG_DIR" init
git -C "$UNCONFIG_DIR" remote add origin <测试仓库的 GitHub 地址>
```

### 2. 备份还原依据并清场

1. **记下原状**：开跑前本机是否原本装有 Deck（决定最终还原是 `install` 还是 `uninstall`）。
2. **抄下钩子顺序**：若 `~/.codex/hooks.json` 的 `UserPromptSubmit` 里已有 Deck 且后面还有别的钩子，抄下原顺序（重装会把后面的钩子前移一位，需在 `1.3` 一并重信，结尾按需改回）。
3. **确认测试项目 `Skill Source`**：看 Configured Project 的 `.matt-deck/config.json`。若 Codex 在 `~/.agents/skills`、`~/.codex/skills`、`.agents/skills`、`.codex/skills` 中找不到同一份 `implement`、`ask-matt` 与 1 个只读技能，二选一并记下以便还原：
   - **路 A**：原样抄下 `skillSource`，第 1 轮做完 `1.5` 后在测试项目跑 `$matt-deck-configure` 换选 Codex 调得到的那一份（结尾改回）。
   - **路 B**：逐个建目录软链接 `~/.agents/skills/<技能名>` 指向 `Skill Source` 中该技能目录（**禁止**把整个 `~/.agents/skills` 做成软链接，也**禁止**链接单个 `SKILL.md` 文件；结尾只删新建链接）。
4. **退出应用并卸载起点**：退出 `ChatGPT.app` 与所有在 Configured Project 运行 Deck 的 Claude Code Session（避免本机状态写锁影响 `1.1` 忘掉钩子记录），运行 `node "$DECK_TEST/plugin/cli/codex.ts" uninstall`，确认 `~/.codex/hooks.json` 已无 `"server": "matt_deck"`。
   - *若此机此前信任过 Deck 钩子*：`uninstall` 不删 `[hooks.state]`，重装回同位可能直接生效；遇到时 `1.2` 按“卸载再装仍认信任”照实记，`1.5` 的“橙色提示不在”标 `没做`（无法区分来源）。
5. **测试夹具**：1 个 Configured Project（可随意操作 Task 的 GitHub 仓库），含：① **准备里的 Spec**（1 个已关闭 Child Task、1 个短描述阻塞者挡着 ≥5 个 Child Task、其中 1 个长描述带已勾验收条件的 Child Task、约 20 个 `Executable` Child Task）；② **1 个 Pending Closeout Spec**；③ 1 个装了 Deck 的 Claude Code（第 3 轮用；若 `Skill Source` 是目录，可按需放 `~/.claude/skills/implement` 链接指向 `implement` 目录，结尾删除）。

---

## 执行路径

> **操作约定**：**打开 Pane** = `⌘T` 或点右侧标签栏“＋” → 更多工具菜单选 `Matt Deck`；发 `Execute Prompt` 或技能调用后**确认触发即停回合**；任何预填被拒均照实记录宿主原因。

### 第 0 轮：安装、未信任提示与终端信任（`1.1`, `1.2`, `1.7`, `1.3`, `1.4`）

- [ ] **`1.1` & `1.7` 安装与 `node` 路径（P0）**：运行 `node "$DECK_TEST/plugin/cli/codex.ts" install`。确认逐行输出 `config.toml`、`~/.agents/skills/matt-deck-configure/SKILL.md`、`agents/openai.yaml`、`hooks.json`（及备份）、两步提示、指向 `$DECK_TEST/plugin`，且“注册里的 node 是 …”与 `config.toml` 中 `command` 一致；记下路径类型（非 Homebrew 链接时，下步一并核对能否拉起服务）。
- [ ] **`1.2` 没信任钩子时（P0）**：先不去终端，打开 `ChatGPT.app`（顺手设为**浅色**），在 Configured Project 新建会话发普通消息、打开 Pane → **核对**抬头与标签页之间有单行橙色提示“钩子未生效，开始执行不会登记占用。”，点“怎么做”展开三步且按钮变“收起”。
- [ ] **`1.3` 终端信任（P0）**：终端进入 Configured Project 目录跑 `codex`，在 `Hooks need review` 信任 Deck 钩子（`UserPromptSubmit` → `matt_deck` / `deck_prompt_submitted`；若有前移钩子一并信任），**不发消息即退出**。记下审查列表与 `[hooks.state]` 新增项。
  - **P1（条件）**：原已有信任钩子时，记是否要求重信（`1.3`）；`config.toml` 本来也写了钩子时，记是否两处加载与警告（`1.4`）。

---

### 重启 1（浅色冷启动）：首次配置、核心视图与预填闭环

确认外观为**浅色** → 退出并重开 `ChatGPT.app`。**先不要在任何 Configured Project 发消息！**

- [ ] **`1.5`（含 `2.2`、`3.7`）未配置与首次配置（P0，最先做）**：
  1. 打开 `$UNCONFIG_DIR`（弹窗点信任），新建会话发普通消息、开 Pane → 确认目录名、`Session <8 位>`、“此项目未配置。”、“配置这个项目”。
  2. 点“配置这个项目”（填入 `$matt-deck-configure`，停用 5 秒写“已填入”）并发送完成配置 → **核对** Codex 认出技能并读 `plugin/skills/configure/SKILL.md`、不提 Claude Code 权限规则、候选分别标 `ask-matt`/`implement` 及影响且两项全调得到的排第一。
  3. 写完配置后**不回复 agent**，直接点“刷新” → **核对**显示准备仓库的 Task 且**橙色提示已不在**；再发一条普通消息并刷新（仍不在）；回原 Configured Project 开 Pane 刷新确认**也无橙色提示**。
  - *（准备选路 A 改测试项目 `Skill Source` 的，此时重跑 `$matt-deck-configure` 改完再继续。）*
- [ ] **`5` 浅色冷启动与双向切换（P0）**：确认浅色首次打开为浅色；开着 Pane 切深色再切回浅色核对跟随；浅色下核对 Pending Closeout 行/档案卡与成就墙（被阻塞淡字无底色、已解锁沉底金色）与 [`docs/codex-tab-layout.html`](codex-tab-layout.html) 一致。
- [ ] **`2.1` 首条消息前后（P0）**：在 Configured Project 新建会话，**发消息前**开 Pane（**核对**显示“此 Session 还没有关联到项目。”且无空白项目名、占位 Session 或“配置这个项目”，或在旧版宿主下显示“未能显示”）；发一条普通消息后在原 Pane 点“刷新”（**核对**直接切到项目名 + 真实 `Session <8 位>`、四标签页默认“任务”，新标签页快捷项出现 `Matt Deck`）。
- [ ] **`2.3` 隐藏工具（P0）**：问 agent：“列出你能调用的 matt_deck 的工具名，不要调用它们。”
  - **核对**：12 个 `app` 可见工具全部隐藏（`deck_session`、`deck_execute`、`deck_hook`、`deck_configure`、`deck_map`、`deck_occupy`、`deck_release`、`deck_heartbeat`、`deck_end_session`、`deck_ask`、`deck_recommendation`、`deck_prompt_submitted`）；11 个可见（`deck_pane`、`deck_recommend`、`deck_report`、`deck_setup_survey`、`deck_write_config`、`deck_config`、`deck_tasks`、`deck_task`、`deck_skills`、`deck_skill`、`deck_inspect`）。
- [ ] **`2.4` 贴顶（P0）**：在“任务”与长描述 Task 详情向下滚动，确认抬头和标签页贴顶。
- [ ] **`3.1` & `3.2` 推荐与再问一次（P0）**：“下一步”点“我现在该做什么” → 发送 → **核对**作为普通用户消息触发 `ask-matt`、`deck_recommend` 后出现“下一个成就”卡片；点“再问一次”（不发），等待期再点一次 → **核对**新一份追加在旧一份后空一行，删前一份发送。
- [ ] **`3.3` 执行与抬头 `▶`（P0）**：在“任务”行点“执行”（5 秒“已填入”）发送并刷新，另从 Recommendation 卡片点“执行这个 Task”（若指向已占用则取消重问）发送并刷新 → **核对** `implement` 触发（走目录软链接路 B 时一并证实目录链接可加载）、钩子登记为“进行中 · 本 Session”、无空回答注入对话、抬头 Session 后出现 `▶ #<编号>`（可点进详情，多占用显排前面的）。
- [ ] **`3.4` 手敲 `$implement`（P0）**：用 4 个未占用 `Executable` Task 分别手发 `$implement #<编号>`、`$implement <编号>`、`$implement <GitHub issue 链接>`、“一行别的字 + 空一行 + `$implement #<编号>`”并刷新 → **核对**全部登记（且证实 `app` 可见的 `deck_prompt_submitted` 钩子照常可调）。
- [ ] **`3.5` 草稿执行（P0）**：输入框打草稿后点“执行” → **核对**多行 `Execute Prompt` 接在草稿后空一行，发送并刷新确认触发与登记。
- [ ] **`3.6` 技能与停用（P0）**：对 1 个只读技能点“预填”发送（**核对**触发）；在桌面应用设置里**停用**它，抄下 `~/.codex/config.toml` 新增内容，点“刷新” → 再**重新启用**并刷新（**核对**是否为 `[[skills.config]]` + `path`/`name` + `enabled = false`，停用时“预填”禁用并写“Codex 里找不到，不能预填。”，重启用后恢复）。
  - **P1（条件）**：若有文件夹名 ≠ frontmatter `name` 的技能试一次 `$<name>`；若有无 `description` 只读技能核对“预填”停用且手发不触发；若有指向 `SKILL.md` 文件的现成软链接试发 `$<技能名>` 核对是否不触发。
- [ ] **`3.8` 收尾核对（P0）**：对 Pending Closeout Spec 点“收尾核对”发送（**核对** agent 照做）；另在有草稿时点一次看多行追加样式后清空不发。
- [ ] **`4` 忙碌预填（P0）**：让 agent 执行 `sleep 30`，忙碌期间点“执行”，回合结束后发送刷新（**核对**触发登记）；再忙一次点“再问一次”，结束后发送（**核对**触发 `ask-matt`）。
- [ ] **`6.1` 多项目切换（P0）**：两个不同项目 Session 各开 Pane 来回切换，确认各自显示对应项目与 8 位 ID、切回仍是原页面。
- [ ] **`9` 详情、键盘、Map View 与技能原文（P0）**：
  - **详情与链接**：长描述 Task 详情滚到中间 → 点“被阻塞”钻进阻塞者 → 点“返回”（滚动恢复）→ 点“在 GitHub 打开”和正文 https 链接（默认浏览器打开、Pane 不动）；核对已勾实心方框、返回栏与 Markdown（列表/行内代码/链接）。
  - **纯 Tab / 回车**：不碰鼠标，Tab 到“任务”某行 → 经动作按钮到“详情”（显出）→ 回车进入（焦点在“返回”）→ Tab 到“被阻塞”某行回车再钻一层 → 回车退回（落回“被阻塞”该行）→ Shift+Tab 到“返回”回车退列表（落回原行“详情”，再 Tab 落下一控件，`#153`）→ Tab 到某 `Executable` 行“执行”回车（**不发**），5 秒后核对焦点框回“执行”且再 Tab 落同行“详情”（`#118`）→ 清空输入框。
  - **Map View**：选准备里的 Spec，点“还有 N 个被阻塞”展开 → **核对**卡片 ≥152px（~638px 宽时 3 列）、同行等高、长关系行折行写全不截且同行一起变高（`#105`）。
  - **技能原文**：在“技能”往下滚 → 点“原文”（从顶开始）→ 点“返回”（恢复滚动位置）。
  - **P1（VoiceOver）**：开旁白读验收条件并记原话（**核对**读出“已勾”/“未勾”，`#100`），随后关旁白。

---

### 重启 2（深色冷启动 + 挪检出 + `#92` 探针日志）：`5-深色`, `1.6`, `1.8`, `6.2`, `7.1`, `7.2`

**重启前 4 步（顺序执行）**：

1. 把 `ChatGPT.app` 外观设为**深色**，然后**退出 `ChatGPT.app`**。
2. 挪动专用检出（`1.6`）：

```sh
DECK_MOVED="$(mktemp -d)/matt-deck"
mv "$DECK_TEST" "$DECK_MOVED"
DECK_TEST="$DECK_MOVED"
```

3. **注入 `#92` 探针日志到 `$DECK_TEST/plugin/codex/pane.html`**（不提交；4 处锚点已对 `7f1b9eb` 核对，任意不匹配会报错中止）：

```sh
node --input-type=module - "$DECK_TEST/plugin/codex/pane.html" <<'EOF'
import fs from 'node:fs'

const file = process.argv[2]
let html = fs.readFileSync(file, 'utf8')
const replaceOnce = (target, replacement) => {
  const count = html.split(target).length - 1
  if (count !== 1) throw new Error(`anchor matched ${count} times: ${target.slice(0, 40)}`)
  html = html.replace(target, replacement)
}

// 锚点 1（line 454-455）：.dk-pane 之外、<script> 之前加 #probe-log
replaceOnce(
  '</div>\n<script>\n',
  '</div>\n<pre id="probe-log" style="color:var(--ink);white-space:pre-wrap"></pre>\n<script>\n',
)

// 锚点 2（line 460-461）：async IIFE 开头定义 log 并挂 visibilitychange / focus / blur
replaceOnce(
  ';(async () => {\n  const $ = id => document.getElementById(id)\n',
  `;(async () => {
  const $ = id => document.getElementById(id)
  const describe = node => {
    if (node === null || node === undefined) return 'null'
    const tag = node.tagName ?? node.nodeName ?? String(node)
    if (tag === 'BODY' || tag === 'HTML') return tag
    const text = (node.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 15)
    return text === '' ? tag : \`\${tag} \${text}\`
  }
  const log = event => {
    const line = \`\${new Date().toISOString()} | \${event} | vis=\${document.visibilityState} | focus=\${document.hasFocus()} | active=\${describe(document.activeElement)}\`
    $('probe-log').textContent += \`\${line}\\n\`
    console.log('[deck-probe]', line)
  }
  log(\`init \${document.visibilityState}\`)
  document.addEventListener('visibilitychange', () => log(\`visibilitychange \${document.visibilityState}\`))
  document.addEventListener('focusout', event => {
    log(\`focusout target=\${describe(event.target)} related=\${describe(event.relatedTarget)}\`)
    setTimeout(() => log('focusout 之后'), 0)
  }, true)
  document.addEventListener('focusin', event => log(\`focusin target=\${describe(event.target)}\`), true)
  window.addEventListener('focus', () => log('window focus'))
  window.addEventListener('blur', () => log('window blur'))
`,
)

// 锚点 3（line 497）：callTool 第一行记每次工具调用（含 60s 读取、刷新、2s deck_recommendation）
replaceOnce(
  '  const callTool = async (name, args = {}) => {\n',
  '  const callTool = async (name, args = {}) => {\n    log(`callTool ${name}`)\n',
)

// 锚点 4（line 2725）：readIfShown 第一行记定时读取与 visibilitychange 入口
replaceOnce(
  '  const readIfShown = () => {\n',
  '  const readIfShown = () => {\n    log(`readIfShown refreshDisabled=${$(\'refresh\').disabled}`)\n',
)

fs.writeFileSync(file, html)
console.log('patched:', file)
EOF
git -C "$DECK_TEST" diff --stat plugin/codex/pane.html
```

4. 重跑安装 `node "$DECK_TEST/plugin/cli/codex.ts" install`（确认输出“Deck 的钩子已经在 … 里，没有改动。”），然后**打开 `ChatGPT.app`**。

- [ ] **`5` 深色冷启动（P0）**：首次打开 Pane 确认即为深色，复看深色下 Pending Closeout 与成就墙观感，随后改回原外观设置。
- [ ] **`1.6` 更新免重信（P0）**：不去终端，在 Configured Project 发 `$implement #<编号>`，开 Pane 刷新确认登记；随后终端跑一次 `codex`（不发消息退出）确认不要求重新审查。
- [ ] **`1.8` 配置技能仅显式调用（P0）**：`IMPLICIT_DIR=$(mktemp -d) && git -C "$IMPLICIT_DIR" init`，打开该目录新建会话，先发“帮我给这个项目配置 Matt Deck。”（不带 `$`）→ **核对**不读配置技能即停；同会话发 `$matt-deck-configure` → **核对**开始读配置技能即停；删 `$IMPLICIT_DIR`。

#### `#92` 专项核对块（对应清单 `6.2`，与 `7.1` 重叠计时）

在 Configured Project 新建会话**甲**，发 `$implement #<编号>` 登记 1 个 `Executable` Task，开 Pane 刷新确认“本 Session”，记下抬头 **8 位 ID**，滚到底确认可见 `#probe-log`（看日志只滚动，不点页面内部；顺带记桌面应用能否看到 `console.log`）。

| 场景 | 操作（每次隐藏 **>3 分钟**） | 回到 Pane 后从 `#probe-log` 核对并截屏 |
| --- | --- | --- |
| **1. 切到甲的另一个标签页** | **切走前先在“下一步”点“我现在该做什么”（不发）** → 切走 **>3 分钟** → 切回截屏 → **清空输入框** | ① 有无 `visibilitychange hidden`/`visible`；② 隐藏期有无 `readIfShown`/`callTool deck_map`；③ 回来是否立刻读；④ 有无重载（日志重来）；⑤ **`callTool deck_recommendation` 隐藏期是否仍每 2 秒一次**（`#92`/`#98`） |
| **2. 切到另一个 Session（重叠 `7.1`）** | 甲开着 Pane，切走 **>4 分钟** → **切回前**在项目目录跑 `node "$DECK_TEST/plugin/cli/main.ts"` → 切回甲截屏 | 同上 ①–④，并完成 **`7.1` 前半**：甲的 `isOrphaned` 仍为 `false` |
| **3. 收起标签页那一栏** | 收起标签页栏 **>3 分钟** → 展开截屏 | 同上 ①–④ |
| **4. 最小化窗口** | 最小化 `ChatGPT.app` **>3 分钟** → 还原截屏 | 同上 ①–④ |

> **判读**：`vis=hidden` 且隐藏期 `readIfShown` 不触发 `callTool`、回来立即 `visible` + `callTool` → **符合**；全程 `vis=visible` 且照常 60 秒 `callTool` → 样式隐藏（不符合，需回 `#92` 定方案）；隐藏期 `readIfShown` 与 `deck_recommendation` 全停 → 宿主冻结隐藏页（照实记入 `#92`）。

- [ ] **`7.1` 后半 · 会话卸载（P0）**：**不动甲**；针对桌面应用里结束会话的操作（归档、删除等），各新建临时会话登记 1 个 Task，操作后**立即**与 **4 分钟后**各跑 `node "$DECK_TEST/plugin/cli/main.ts"`，记下哪种操作卸载 Session 以及何时变 `isOrphaned: true`。
- [ ] **`7.2` 退出应用变 Orphaned（P0）**：回甲确认 `cli/main.ts` 为 `false`，甲 Pane 开着时**退出 `ChatGPT.app`**，**10 秒内**跑 `cli/main.ts` → **核对** `isOrphaned` 立即变 `true`。

---

### 重启 3（保留 `#probe-log`）：恢复、跨宿主接管释放与焦点核对（`7.3a`, `8.1`–`8.9`）

直接重开 `ChatGPT.app`（`#probe-log` 仍在）。

- [ ] **`7.3` 第一段 · Pane 恢复（P0）**：回甲**不发消息**先跑 `cli/main.ts`（标签页未自动恢复时应仍是 `true`；自动恢复则照实记）→ 从菜单开 Pane 核对 8 位一致、首次即显示“进行中 · 本 Session”、再跑 `cli/main.ts` 变 `false`。
- [ ] **`8` 前置 · 准备三类占用与会话丙（P0）**：同项目下备好：① 1 个 `Orphaned` Task（前面离开的会话）；② 新建 Codex 会话**乙**登记 1 个 Task；③ 装了 Deck 的 **Claude Code** 执行 1 个 Task（若放了 `~/.claude/skills/implement` 链接，核对是否触发并登记；认不了则相关条标 `没做`）；④ 新建 Codex 会话**丙**发消息并开 Pane（以下都在丙里做）。
- [ ] **`8.1` 按钮（P0）**：在“进行中”行与各自详情返回栏核对：乙 `进行中 · <8 位>`（仅“接管”）、Claude Code `进行中 · Claude Code <8 位>`（仅“接管”）、Orphaned（“接管”+“释放”）；悬停/聚焦行有“详情”，返回栏无“详情”。
- [ ] **`8.2` 就地确认与标题（P0）**：分别从行、详情返回栏、成就墙卡片点“接管”（若推荐碰巧命中已占用 Task 也试“执行这个 Task”，否则标 `没做`）→ **核对**就地替换、不跳页、三种标题正确。
- [ ] **`8.3` 空格取消（P0）**：打开确认后**不动鼠标按空格** → **核对**收起且焦点回“接管”；再鼠标点“取消”并刷新，确认占用不变。
- [ ] **`8.4` 接管确认（P0）**：对乙、Claude Code、Orphaned 各点“接管” → 确认转移中两按钮停用、预填 `Execute Prompt`（行/卡片/详情无“已填入”）、发送刷新变“本 Session”仅剩“释放”，乙与 Claude Code 侧均见转给丙。
- [ ] **`8.5` 释放与抬头 `▶`（P0）**：释放 1 个本 Session 占用与 1 个 Orphaned → **核对**无确认回“可执行”（被阻塞回“阻塞”）、抬头 `▶` 消失或换为剩余占用（若释放失败，照实记红框原因）。
- [ ] **`8.6` 路径 A · `focus()` 不抢输入框（P0）**：光标放输入框 → 丙 Pane 点“接管”开确认 → 马上点回输入框 → 等 **>130 秒**（≥2 次 60s 读取）→ 打字并清空。截屏 `#probe-log` **核对**字进输入框、两次读取行 `focus=false`，记 `focusout`/`relatedTarget`/`activeElement`。
- [ ] **`8.7` 移除/停用按钮 `focusout`（P0）**：① 开确认焦点在“取消”等 60s 读取重画；② 对 Orphaned 点“接管”（停用+移除，清空输入框不发）；③ 开确认焦点在“取消”点回输入框 → 从 `#probe-log` 记三种各自有无 `focusout`、`target`/`relatedTarget` 与 `focus`。
- [ ] **P1（需 `sudo` / VoiceOver · 单次 `/etc/hosts` 窗口，可选）**：
  - **`3.9` 钩子慢（`timeout: 10`）**：`/etc/hosts` 追加 `10.255.255.1 api.github.com` 并运行 `sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder`。测 `gh api user` 失败时长（≤10s 则恢复并跳过）；距上次读取 >15s 发 `$implement #<编号>`，记发送到回合开始耗时、是否报错、回合是否开始及 Pane 10s 后出“没有应答”橙框。
  - **`8.6` 路径 B（转移失败焦点）**：保持阻断，对 Orphaned 开确认点“接管”，转移中点回输入框，等失败及重读完成截屏日志（见文末漂移提示）→ 删 `/etc/hosts` 行并清 DNS 缓存 → **`⌘Tab` 回应用（不点窗口）**看 `window focus`/`focusin` → 空输入框按回车记落点。
  - **`8.8` 读屏（VoiceOver）**：开旁白看接管确认等 2–3 分钟；再阻断 `/etc/hosts` 点“刷新”等 10s 橙框与 `gh` 失败红框再等 2–3 分钟 → 记 `role="status"` 是否重读、红框读出原话不含前缀“读取失败”（`#128`）→ **关旁白、删 `/etc/hosts` 行、清 DNS 缓存并点“刷新”恢复**。
- [ ] **`8.9` 退出 Claude Code Session（P0）**：退出所有在 Configured Project 跑 Deck 的 Claude Code Session，避免第 6 轮 `install` 争本机状态写锁。

---

### 重启 4（还原 `pane.html`）：钩子重启恢复与 P1 技能矩阵（`9-还原`, `7.3b`, P1 `#147`/`#148`）

1. 退出 `ChatGPT.app`（使甲再次 `Orphaned`）。
2. 还原探针改动并确认工作区干净：

```sh
git -C "$DECK_TEST" checkout plugin/codex/pane.html
git -C "$DECK_TEST" status -s
```

3. **P1（可选，合进本次重启）**：若做 `9` 末尾 `#147` + `#148`，在测试 Configured Project 根目录一次建好全部 7 个临时技能目录：

```sh
mkdir -p .agents/skills/{collide,other,d-tilde,n-twice,c-form-feed,t-alone,c-dropped}
printf -- '---\nname: collide\ndescription: Works\n---\n这是 collide\n' > .agents/skills/collide/SKILL.md
printf -- '---\nx: 1\rname: collide\n---\n' > .agents/skills/other/SKILL.md
printf -- '---\nname: d-tilde\ndescription: ~\n---\nd-tilde\n' > .agents/skills/d-tilde/SKILL.md
printf -- '---\nname: n-twice\nname: n-twice\ndescription: Works\n---\nn-twice\n' > .agents/skills/n-twice/SKILL.md
printf -- '---\nname: c-form-feed\nx: a\fb\ndescription: Works\n---\nc-form-feed\n' > .agents/skills/c-form-feed/SKILL.md
printf -- '---\nname: t-alone\n\t\ndescription: Works\n---\nt-alone\n' > .agents/skills/t-alone/SKILL.md
printf -- '---\nname: c-dropped\nx: a: b\v\ndescription: Works\n---\nc-dropped\n' > .agents/skills/c-dropped/SKILL.md
```

4. 重新打开 `ChatGPT.app`：

- [ ] **`9` 第一步（P0）**：打开任意 Pane 滚到底确认已无 `#probe-log`。
- [ ] **`7.3` 后两段（P0）**：回到甲，**不打开 Pane** 发一条普通消息 → 跑 `cli/main.ts` 确认 `isOrphaned` 变 `false`；再在甲发 `$implement #<编号>` 后开 Pane 确认重启后钩子照常登记。
- [ ] **P1 · `#147` / `#148`**：新建会话发 `$collide 说出你读到的技能正文的第一行`（**核对**注入 `collide`、`other` 不算第二份），再逐个发 `$d-tilde`、`$n-twice`、`$c-form-feed`、`$t-alone`、`$c-dropped`（**核对**前四个不加载、`$c-dropped` 注入），测完立即删：`rm -rf .agents/skills/{collide,other,d-tilde,n-twice,c-form-feed,t-alone,c-dropped}`。

---

### 重启 5 & 重启 6：卸载与重装验证（`10`）

- [ ] **重启 5 · 卸载（P0）**：运行 `node "$DECK_TEST/plugin/cli/codex.ts" uninstall`（核对输出与 `hooks.json` 还原）→ 退出重开 `ChatGPT.app` → 标签页菜单不再有 `Matt Deck`。
- [ ] **重启 6 · 重装（P0）**：运行 `node "$DECK_TEST/plugin/cli/codex.ts" install` → 退出重开 `ChatGPT.app`（**不去终端**）→ 回丙**不发消息**开 Pane 核对橙色提示重现（**P1**：顺手测 `8.8` 旁白读钩子提示并关旁白）→ 发 `$implement #<编号>` 点“刷新”，记原信任是否仍认（不认则按需终端 `codex` 重信并重启）。

---

## 回滚与清理清单（`10` 末尾 + `11`）

- [ ] **环境干净**：`/etc/hosts` 已无 `10.255.255.1 api.github.com`（若改过已清 DNS 缓存）；VoiceOver 已关；`git -C "$DECK_TEST" status` 干净。
- [ ] **切回日常检出（还原重启）**：原装有 Deck 则运行 `node <平常的检出>/plugin/cli/codex.ts install`（原未装则 `uninstall`）→ 重启 `ChatGPT.app` → 删除专用检出 `rm -rf "$(dirname "$DECK_TEST")"`。
- [ ] **恢复配置与删软链接**：若改过测试项目 `.matt-deck/config.json`，改回原 `skillSource`；删除准备阶段新建的 `~/.agents/skills/<技能名>` 与 `~/.claude/skills/implement`（**不动**原有链接和 `~/.agents/skills/matt-deck-configure` 实目录）。
- [ ] **恢复 `hooks.json` 顺序（如适用）**：改回抄下的原顺序、终端 `codex` 重信并重启。
- [ ] **删临时未配置目录并核对信任记录（`11` 要核对）**：删除 `$UNCONFIG_DIR`，检查 `~/.codex/config.toml` 是否残留 `[projects."<路径>"]` 信任记录，**照实记下**，确认后可手工删掉。
- [ ] **清理测试会话、Orphaned 与测试仓库**：归档测试会话，等其占用变为 `Orphaned` 后在 Pane 逐个“释放”；查测试项目 `git status`/`git branch` 及测试仓库 issue/分支/PR。

---

## 回报评论模板（直接复制填写）

### 模板 A：`#92` 实测回报评论

````markdown
已在真实 Codex 桌面应用按 `docs/codex-manual-checklist.md` 6.2 完成实测。

- 桌面应用版本：`ChatGPT.app <版本号> (<构建号>)`
- 自带 `codex-cli` 版本：`<版本>`（终端 `codex --version`：`<版本>`）
- Deck 提交号：`<sha>`
- 测试日期：`<YYYY-MM-DD>`

### 四种隐藏场景结果（均隐藏 >3 分钟，以 `#probe-log` 为准）

| 场景 | 隐藏时长 | 有无 `hidden` → `visible` | 隐藏期间有无读取（`readIfShown` / `callTool`） | 回来是否立刻读一次 | 有无重新加载页面 |
| --- | --- | --- | --- | --- | --- |
| 1. 切到同一 Session 别的标签页 | `<X>m` | 是 / 否 | `<简述>` | 是 / 否 | 有 / 无 |
| 2. 切换到另一个 Session | `<X>m` | 是 / 否 | `<简述>` | 是 / 否 | 有 / 无 |
| 3. 收起标签页那一栏 | `<X>m` | 是 / 否 | `<简述>` | 是 / 否 | 有 / 无 |
| 4. 最小化窗口 | `<X>m` | 是 / 否 | `<简述>` | 是 / 否 | 有 / 无 |

### 场景 1 隐藏期间 `deck_recommendation` 间隔（供 #92 / #98）

- 实测间隔：`<每 2 秒一次 / 被限频为每 Xs / 隐藏期完全冻结，切回后恢复>`
- 关键日志摘录：
  ```text
  <贴 3–5 行关键时间戳>
  ```

### 结论

- [ ] 四种情况均符合预期：关闭 `#92`，并把 `CODING_STANDARDS.md` 假宿主 `show()` 的“还没有在桌面应用里核对”改为核对过的版本和日期。
- [ ] 存在不符项：定下新做法 `<做法>`、假宿主 `show()` 改法 `<改法>`，重新分诊为 `ready-for-agent`。
````

### 模板 B：`#81` 里程碑二验收评论

```markdown
已在真实 Codex 桌面应用完成里程碑二验收（对照 `docs/codex-manual-checklist.md` 与 `docs/codex-acceptance-quickrun.md`）。

- 桌面应用版本：`ChatGPT.app <版本号> (<构建号>)`
- 自带 `codex-cli` 版本：`<版本>`（终端 `codex --version`：`<版本>`）
- Deck 提交号：`<sha>`
- 测试日期：`<YYYY-MM-DD>`

### 1. 清单逐条结果

| 节号 | 项目 | 结果（成立 / 不成立 / 没做） | 实测说明 / 原因 |
| --- | --- | --- | --- |
| 准备 | 目录链接 / 文件链接 / Claude Code 链接 / `probe-log` & `hasFocus` | | |
| 1.1 | 安装输出与文件 | | |
| 1.2 | 没信任钩子时的橙色提示 | | |
| 1.3 | 终端信任与 `[hooks.state]`（含原已信任钩子） | | |
| 1.4 | `config.toml` 原有钩子共存 | | |
| 1.5 | 首次配置与提示消失（含 2.2、3.7） | | |
| 1.6 | 更新/挪检出后不用重信 | | |
| 1.7 | 注册里的 `node` 路径拉起服务 | | |
| 1.8 | 配置技能仅显式 `$matt-deck-configure` 触发 | | |
| 2.1 | 首条消息前后打开 Pane 与快捷项 | | |
| 2.2 | 未配置项目入口（见 1.5） | 见 1.5 | |
| 2.3 | 12 个 `app` 工具隐藏 / 11 个可见 | | |
| 2.4 | 抬头和标签页贴顶 | | |
| 3.1 | 我现在该做什么与 Recommendation 卡片 | | |
| 3.2 | 等待期再问一次换行追加 | | |
| 3.3 | 执行、登记、空回答不注入、抬头 `▶` | | |
| 3.4 | 手敲 `$implement` 四种写法 | | |
| 3.5 | 输入框有草稿时执行 | | |
| 3.6 | 技能预填、停用/启用 `[[skills.config]]` 及特殊技能 | | |
| 3.7 | Codex 首次配置（见 1.5） | 见 1.5 | |
| 3.8 | Pending Closeout 收尾核对（含草稿） | | |
| 3.9 | 钩子慢（`timeout: 10`，`/etc/hosts`） | | |
| 4 | 会话忙碌时预填执行与推荐 | | |
| 5 | 浅/深冷启动、双向切换、Pending Closeout 与成就墙 | | |
| 6.1 | 多项目 Session 各自 Pane | | |
| 6.2 | 4 种隐藏与 2s `deck_recommendation`（详见 #92） | | |
| 7.1 | 切走 >4 分钟存活 & 会话卸载时机 | | |
| 7.2 | 退出应用立即 Orphaned | | |
| 7.3 | 重启后 Pane 恢复、钩子恢复与继续登记 | | |
| 8.1 | 跨宿主与 Orphaned 按钮展示 | | |
| 8.2 | 接管确认就地出现与三种标题 | | |
| 8.3 | 焦点在“取消”、空格取消与焦点回“接管” | | |
| 8.4 | 接管后转移、预填、跨宿主同步 | | |
| 8.5 | 释放、无确认与抬头 `▶` 更新 | | |
| 8.6 | 页面 `focus()` 不抢输入框（路径 A / 路径 B） | | |
| 8.7 | 移除/停用按钮时的 `focusout` 日志 | | |
| 8.8 | VoiceOver 读屏（确认、红橙框、钩子提示） | | |
| 8.9 | 结束 Claude Code Session | | |
| 9 | 详情/链接/键盘/成就墙/技能原文 & `#147`/`#148` | | |
| 10 | 卸载入口消失、重装提示重现与信任核对 | | |
| 11 | 收拾与临时目录信任记录残留核对 | | |

### 2. 发现的问题与对应 Task

- [ ] 本次验收未发现新问题。
- [ ] 发现以下问题并已分别建立 Task：
  - `#<编号>`：`<一句话现象与对应节号>`

### 3. 规格 `#64` 用户故事（1–40）着落

| 用户故事 | 覆盖方式（自动测试 + 本次实测节号） | 着落 |
| --- | --- | --- |
| 1–5（安装、披露、保留已有配置、提示步骤、卸载还原） | `tests/codex-install.test.ts` + `1.1`、`1.3`、`1.4`、`10` | 通过 / `#<>` |
| 6–12（入口、未配置提示、一键配置、首次配置、共享配置、项目/Skill Source、钩子提示） | `tests/deck-service.test.ts`、`tests/codex-page.test.ts` + `1.2`、`1.5`、`1.8`、`2.1`、`3.6`、`9`、`10` | 通过 / `#<>` |
| 13–17（任务分组、详情/验收/记录、定时与切回更新、手动刷新、读取失败原因） | `tests/deck-service.test.ts`、`tests/codex-page.test.ts` + `1.5`、`2.1`、`2.4`、`3.3`、`3.9`、`6.2`（`#92`）、`8.8`、`9` | 通过 / `#<>` |
| 18–19（Map View Child Task 与 Blocking Edge、阻塞者） | `tests/deck-service.test.ts`、`tests/codex-page.test.ts` + `5`、`9` | 通过 / `#<>` |
| 20–22（技能列表与原文、`$name` 预填、不同份/找不到/不止一份禁预填） | `tests/deck-service.test.ts`、`tests/codex-page.test.ts` + `准备`、`3.6`、`9`（`#147`/`#148`） | 通过 / `#<>` |
| 23–28（`$ask-matt` 预填、等待提示、Recommendation 卡片、重问、10 分钟停下、从卡片执行） | `tests/deck-service.test.ts`、`tests/codex-page.test.ts` + `3.1`、`3.2`、`3.3`、`4`、`6.2`、`8.2` | 通过 / `#<>` |
| 29–37（预填执行、保草稿、发送才登记、手敲登记、双宿主互见、接管确认、释放、Orphaned、恢复） | `tests/deck-service.test.ts`、`tests/codex-page.test.ts`、Mod 测试 + `3.3`–`3.5`、`4`、`7.1`–`7.3`、`8.1`–`8.7`、`9` | 通过 / `#<>` |
| 38–39（执行结果与 Acceptance Evidence、Pending Closeout 与收尾核对） | `tests/deck-service.test.ts`、`tests/codex-page.test.ts` + `3.3`、`3.8`、`5`、`9` | 通过 / `#<>` |
| 40（Codex agent 复用同一套回报工具） | `tests/deck-service.test.ts` + `2.3`、`3.1`、`3.3` | 通过 / `#<>` |
```

---

## 对照 `7f1b9eb` 的原清单漂移提示

核对 `docs/codex-manual-checklist.md` 与 `7f1b9eb` 代码时的两处细微差异（原清单未做大改）：

1. **`8.6` 转移失败路径的焦点行为**：`plugin/codex/pane.html` 在 `deck_occupy` 满 10 秒未应答且页面失焦（`away === true`）时会清空 `takeover.focus`；因此若 `/etc/hosts` 阻断导致 `gh` 超过 10 秒才失败且此前点回输入框触发了 `window blur`，失败时页面不再对“接管”调 `focus()`（仅在 10 秒内失败或未 `blur` 时会调）。实测按 `#probe-log` 照实记即可。
2. **`准备` 的 Skill Source frontmatter 规则摘要**：原清单列了 `#143`/`#147`/`#148`/`#152` 并指向 `README`，未另展开后续 `#146`/`#151`/`#156` 的 YAML `name` 读法细则，细则以 [`docs/codex-skill-matching.md`](codex-skill-matching.md) 与 [ADR-0006](adr/0006-codex-via-mcp-app-thread-tab.md) 为准。
