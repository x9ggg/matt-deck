# Codex 桌面应用手动检查清单

Deck 在 Codex 桌面应用上的有些行为，两个测试接缝（Deck 服务的工具接口、假宿主下的页面）都覆盖不到，只能在真实的桌面应用里照着做一遍。清单的范围来自规格 #64 的“Testing Decisions”，以及 #64 下各张 Task 关闭时留下的“只能在真实桌面应用里核对的”。

每一条是“做”和“应看到”（2.2、3.7 除外，它们只指向 1.5 里做过的地方）；一条里有几个“做”的，每个“做”后面都跟着它的“应看到”。一条“应看到”里，从 **要核对** 起到这条的末尾，都是还没有在真实的桌面应用里看到过的结果：照做之后写下实际看到的，不符时开 Task。排在标记前面的（整条没有标记的就是整条），是探针记录（`docs/research/probes`）或某张 Task 的关闭评论里已经看到过的，再走一遍是为了发现宿主升级后的变化，出处写在括号里。Pane 自己画的字（按钮、提示的措辞）以假宿主下的页面测试为准，install 和 uninstall 的输出与写出的文件不经过宿主，以 `tests/codex-install.test.ts` 为准，不标 **要核对**、不写出处（1.1、1.6 和第 10 节里的就是）；清单只在它们和宿主有关时才写出来。收拾和换回原样的步骤（第 5 节最后、第 9 节第一步、8.9、第 10 节最后几步、第 11 节），“应看到”只确认收拾好了，也不标、不写出处，第 11 节里宿主的信任记录除外。

两次探针用的是桌面版 26.1117.41037，自带 `codex-cli 0.171.0-alpha.13`（规格 #64 的 Further Notes）；#68 用的是同一个桌面版（#68 的关闭评论）。每次走清单先记下桌面应用的版本、Deck 检出的提交号，再逐条写结果：成立、不成立（写看到了什么）、没做（写为什么）。`v0.4.0` 托管分发、CI 矩阵与就地升级的独立手动验收清单位于文末第 12 节。

## 准备

- 清单会动到整台机器：install 和 uninstall 改的是用户全局的文件，对这台机器上所有 Codex 项目生效；清单里多次退出、重启桌面应用，每次都会让所有 Codex 会话正在进行的回合断掉；3.9、8.6、8.8 改 `/etc/hosts`（要 `sudo`）时，所有程序到 `api.github.com` 的连接都挂住；8.8 和第 9 节“只用 Tab 和回车”那一步的旁白开着时读的是整个屏幕，也会接走一部分按键。走之前让别的 Codex 会话停在回合之间。照清单走的若是 agent，它不能跑在 Codex 桌面应用里（退出应用就切断了它自己），要跑在终端里，例如 Claude Code；它这时也别用 `gh`、别连 GitHub，直到 `/etc/hosts` 改回；它没有 `sudo` 的话，这三处里改 `/etc/hosts` 的部分记为没做。
- 一份专门为这份清单 `git clone` 的 Deck 检出，下面的 `<检出>` 都指它。别的 Session 不在里面工作（照清单走的 agent 自己的工作目录也不在里面），也不要用平常用的那份检出：1.6 要把它挪走，平常用的那份检出挪走之后，它的各个 worktree 里指回它的 gitdir 链接全断，在里面工作的会话也没了目录；6.2 换上、8.6 和 8.7 也用的页面副本也落在这一份上。Node 和 `gh` 满足 README 的前置条件，`gh` 已登录。
- 先退出桌面应用，到 1.2 再打开。应用开着时卸载再装，重启之前在任何 Configured Project 里发出一条消息，内存里旧的钩子就会照常调用工具、记下时间，1.2 就看不到橙色提示（#110）。
- 开始前 Deck 不在 Codex 里：先看一眼 `~/.codex/hooks.json` 的 `UserPromptSubmit`，Deck 已经在、而且 Deck 那一组后面还有别的钩子的话，把各组原来的顺序抄下来。这时 uninstall 只摘掉 Deck 那一组，1.1 的 install 再把它加到末尾，Deck 之后的钩子各往前挪了一位；Codex 按位置和内容哈希记信任（`codex-hooks` 探针），它们在桌面应用里就不再运行、也不提示，要在 1.3 的钩子审查里一并重新信任，想回到原来的顺序见第 10 节最后。然后运行 `node <检出>/plugin/cli/codex.ts uninstall`，确认 `~/.codex/hooks.json` 里没有 Deck 的钩子（`UserPromptSubmit` 上没有 `"server": "matt_deck"` 的那一条）。钩子已经在的话，1.1 说的是“Deck 的钩子已经在 … 里，没有改动。”、没有“备份在”，install 也不忘掉之前收到的钩子调用，1.2 的橙色提示不一定出现。以前信任过 Deck 的钩子的话，卸载不删 `config.toml` 里 `[hooks.state]` 的记录，重装到同一位置后钩子可能照常运行，1.2 的“没信任钩子时”就做不出来：这时 1.2 看到的是第 10 节要核对的那件事（卸载再装之后信任还认不认），照实记下。钩子照常运行的话，1.2 在 Configured Project 里发的那条消息已经让钩子记下一次调用：1.3 照实记下钩子审查出没出现，1.5 的“橙色提示已经不在”记为没做（原因写上：1.2 那条消息已经让提示消失，分不出是不是本 Session 的服务进程记下的），其余照做。
- 一个 Configured Project，Task Source 是一个可以随便新建 Task 的 GitHub 仓库，里面有：
  - 一个 Spec（下面叫“准备里的 Spec”），它的 Child Task 有：一个已关闭的；一个描述很短的阻塞者，挡着 5 个以上的 Child Task（关系那一行要够长才会折行）；被它挡着的里面有一个描述很长、带已勾验收条件的 Task（下面叫“长描述的 Task”）；另有大约 20 个可执行的 Task。墙上于是有已解锁、被阻塞的卡片，卡片多过一行（卡片按宽度排，每张不窄于 152px，标签页约 638px 宽时一行三张）；后面登记、变成 Orphaned 的都是这个 Spec 的 Child Task，“地图”的墙上看得到它们。
  - 一个 Child Task 已全部关闭的 Spec（Pending Closeout）。
  - Skill Source 是 Codex 自己找得到的那一份 Matt skills：Codex 在它的技能目录（`~/.agents/skills`、`~/.codex/skills`，项目里的 `.agents/skills`、`.codex/skills`）里往下找到、按技能文件 frontmatter 的 `name`（为空才用文件夹名；回车、U+0085、U+2028、U+2029 也算行界，Deck 只在切开之后每一段都是只有空格的空行、注释或顶格的普通 `键: 值` 时才这样认，这时有没有 `description` 也按片段判，否则照原来按换行读，条件见 README，#143、#147）认作这个名字的技能文件只有一个，解开链接后就是 Skill Source 里的那个文件；同一个名字对上不止一份文件的，不算，Pane 说“Codex 里有不止一份……按名字调不到”（#141）。Codex 不加载的技能文件不算找得到：整份文件不是合法 UTF-8（不合法的字节只在正文里也算）、没有 frontmatter（首行和后面某一行去掉首尾空白后是 `---`、中间至少一行）、没有 `description` 或它只有空白（按 Rust 的空白规则）、名字超过 64 个字符的，以及 README 列的另外五种（`description: ~` 这类、`name` 写两次、YAML 不许的控制字符、以 Tab 开头的空白行，#148；写了值的字段后面隔着顶格的 `#` 行又有缩进的文字行，#152）；同名的另一个文件是这样的文件时，它不算第二份（#124、#133）。Codex 的 `~/.codex/config.toml` 里停用了的技能文件也不算找得到，同名的另一个文件被停用时它不算第二份（#144）。frontmatter 不是简单的 `键: 值` 写法时，Deck 认不出有没有 `description`，照常算有（#133）。Deck 的找法见 README 讲“在 Claude Code 里配置过的项目不用再配”的那一段。里面要有 `implement`、`ask-matt` 和一个只读的技能（3.6 用）。不是这样的话，Codex 的 Pane 在“任务”“地图”顶上写“Codex 里找不到 implement，不能预填执行。”（或“Codex 里的 implement 不是同一份，不能预填执行。”“Codex 里有不止一份 implement，按名字调不到，不能预填执行。”），所有“执行”停用，“接管”跟着停用；“我现在该做什么”和技能的“预填”也停用：3.1 到 3.6、第 4 节、6.2、第 7 节、第 8 节都做不了。这是 Skill Source 里的技能 Codex 一个都找不到的情况；只有一部分找得到时，几处各自判断：“执行”和“接管”看 `implement`，“我现在该做什么”看 `ask-matt`，这两处遇到 Skill Source 里有几份同名的，都看 Codex 调得到的那一份（#139）；每个技能的“预填”看它自己，同名的几行各按各的行（#142）。开始前看项目的 `.matt-deck/config.json` 里 `skillSource` 是哪一份；不是这样一份时，把 `skillSource` 那一段原样抄下来（第 10 节最后要改回它），在第 1 节做完之后、第 2 节之前，在这个项目的 Codex 会话里发 `$matt-deck-configure` 重跑配置，在配置技能问是否修改时选修改，Skill Source 选这样一份，候选怎么排见本条最后（1.5 之前在 Configured Project 里发消息，1.5 就分不出提示是不是因为本 Session 的服务进程记下了未配置时的调用才消失的）。重跑改的是项目的 `.matt-deck/config.json`，Claude Code 一侧读的也是它，所以第 10 节最后要改回原来那份。Skill Source 从插件换成目录之后，Claude Code 一侧这个项目的调用写法变成不带插件前缀的 `/<技能名>`，Claude Code 也不读 `~/.agents/skills`：第 8 节要用 Claude Code 占用 Task，前提见下面 Claude Code 那一条。不想改 Skill Source 的话，另一条路是在 `~/.agents/skills` 里给每个要用的技能（`implement`、`ask-matt`、每个要预填的技能）各放一个链接，放在 `~/.agents/skills/<技能名>` 上、指到 Skill Source 里那个技能的目录。不要把链接放在 `~/.agents/skills/<技能名>/SKILL.md` 上指到技能文件：Codex 不跟指到文件的链接，Deck 也不算。不要把整个 `~/.agents/skills` 做成一个链接：那样 1.1 的 install 会把生成的 `matt-deck-configure` 写进链接指向的目录，第 10 节删掉链接之后它留在 Skill Source 里，Codex 里却没有了。这些链接对这台机器上所有 Codex 项目生效，记下放了哪些，第 10 节最后删掉。**要核对**：经指到目录的链接，`codex-cli 0.172.0` 会加载技能，桌面应用里还没有看过；走这条路的话，3.3 的“`implement` 触发”会看出来。指到技能文件的链接，`codex-cli 0.172.0` 不跟（#95 验收时实测：`SKILL.md` 本身是文件链接的技能不列出，发 `$<技能名>` 也不注入），桌面应用里还没有看过：有这样一个现成的链接时，在 3.6 拿它试一次 `$<技能名>`，看是否触发。重跑配置的话：配置技能给每份候选分别标出 Codex 调不调得到它的 `ask-matt` 和 `implement`。现有的那份两项不全调得到、候选里有两项都调得到的，应把两项都调得到的那一份排在第一、当推荐项（#134）；没有两项都调得到的候选时，现有的那份调不到 `ask-matt`、候选里有调得到的，应把调得到的那一份排在第一（#115）；两种情况下现有的那份都标着“现有的”和它两项各自调不调得到。照做时看它是不是这样问。
- 1.6、3.3、3.4、3.5、3.9、第 4 节、第 7 节、第 8 节和第 10 节会登记 Occupancy，登记之后那个 Task 就一直在“进行中”，Session 结束后是 Orphaned，不再回到“可执行”。所以这些步骤每次都用一个还在“可执行”里的 Task，3.4 的四种写法各用一个，第 7 节每个会话各用一个。不够时，在 Pane 上对本 Session 占用的或 Orphaned 的 Task 点“释放”，它回到“可执行”（见 8.5），或者再新建 Task，挂在准备里的 Spec 下面。被阻塞的 Task（包括长描述的 Task）不在“可执行”里，不拿去执行；已关闭的也不动。发送 Execute Prompt 之后 agent 会真的开始做那个 Task，看到技能触发就停下这个回合。
- 一个装了 Deck 的 Claude Code，第 8 节要用它占用一个 Task；第 7 节也可以用它的 Pane 看 Orphaned。Skill Source 是一个目录而不是插件的话（项目原本就以 Codex 找得到的一个目录作 Skill Source，或上面重跑配置换成了它），Claude Code 的 Pane 预填的是 `/implement #<编号>`，Deck 只在 Claude Code 把发出的这条认成 `/implement` 命令时才经 `deck_occupy` 登记（`plugin/hooks/register.tsx` 的 `prompt.submit`）：Claude Code 要能以 `/implement` 调到同一份文件，例如在 `~/.claude/skills/implement` 放一个链接，指到 Skill Source 里那份 `implement` 的目录。这个链接让这台机器上所有项目的 Claude Code 都多出一个 `/implement`，记下放了没有，第 10 节最后删掉。**要核对**：Claude Code 认不认这个链接，发出 `/implement #<编号>` 后技能是否触发、Task 是否登记；认不了的话，第 8 节里用 Claude Code 的那几条（本节开头备被 Claude Code 占用的 Task，8.1、8.2、8.4 里被 Claude Code 占用的那一项）记为没做。
- 一个新建的目录，当作未配置的项目：在里面运行 `git init`，再 `git remote add origin <准备里那个仓库的地址>`，不放 `.matt-deck/config.json`。Task Source 没有字段指定仓库，就是 Workspace 自己的 GitHub 仓库，`gh` 在 Workspace 里运行，从 remote 认出仓库；不是 git 仓库的文件夹，Workspace 就是它自己，`gh` 报 `not a git repository`，配置之后 Pane 显示的是读取失败。也不要建在别的检出里面：Deck 从会话的目录往上找最近的 `.git`，建在某个仓库里的目录算那个仓库的项目，1.5 可能看不到“此项目未配置。”。第一次在桌面应用里打开它，要先在宿主的提示里信任它（#68 第 4 步）。
- 改过 `plugin/codex/pane.html` 之后要重启桌面应用：宿主在一次运行里缓存页面，新开的标签页拿到的还是旧页面（#68）。
- 6.2、8.6 和 8.7 用一份记日志的页面副本：直接改专门检出里的 `plugin/codex/pane.html`，不提交。6.2 开始前换上、重启桌面应用，一直留到第 8 节做完；第 9 节之前运行 `git -C <检出> checkout plugin/codex/pane.html` 换回原来的页面，再重启。不要在第 8 节中间换：重启会让那里备好的乙的 Occupancy 变成 Orphaned。改法照页面现有的结构：在 `<body>` 末尾的 `<script>` 前面加一个 `<pre id="probe-log" style="color:var(--ink);white-space:pre-wrap"></pre>`（它在 `.dk-pane` 外面，不写颜色的话深色下是黑字，不写换行的话长行被截）；在 `<script>` 里那个 async 函数的开头定义一个 `log`，把一行 `new Date().toISOString()`、事件和当时的 `document.activeElement` 写进 `probe-log` 末尾，同时 `console.log` 一份；元素写成标签名加它的文字，文字截到前 15 个字左右，如 `BUTTON 取消`；`BODY`、`HTML` 只写标签名：它们的文字是整页的内容，前 15 个字多半是空白，写出来没有意义（载入时、点“我现在该做什么”之后焦点落回页面时、之后每 2 秒一次的 `deck_recommendation` 都会写这样一行）；`null` 照写。每行同时记下 `document.hasFocus()`（8.6、8.7 用）。在 `callTool` 的第一行 `log(name)`，60 秒一次的读取、“刷新”和 `deck_recommendation` 都经过它；在 `log` 定义之后立刻记一次 `document.visibilityState`，再 `document.addEventListener('visibilitychange', () => log(document.visibilityState))`；再加 `document.addEventListener('focusout', event => { log(...); setTimeout(() => log('focusout 之后'), 0) }, true)`（8.6、8.7 用），第一次记 `event.target` 和 `event.relatedTarget`：派发 `focusout` 时焦点还没落到新元素上，这一行的 `activeElement` 多半是 `BODY` 或 `null`，焦点落到哪里看紧接的“focusout 之后”那一行（8.7 说了什么时候这一行不算数）。再加 `document.addEventListener('focusin', event => log(...), true)`，记 `event.target`；和 `window.addEventListener('focus', () => log('window focus'))`、`window.addEventListener('blur', () => log('window blur'))`（8.6 用：⌘Tab 回到桌面应用时 `focusout` 和 `visibilitychange` 都不一定有，回来时焦点进没进页面看 `window focus` 那一行和随后的 `focusin`）。这几行照样带 `activeElement` 和 `hasFocus`。看日志：在 Pane 里滚到最底下读 `probe-log`，用截屏留下；滚动不点页面，不改焦点。Pane 重画时 `probe-log` 不会被清掉：页面重画的只是 `.dk-pane` 里的几块，`<pre>` 在它外面。**要核对**：宿主会不会重新加载页面：日志从头开始、少了前面的行，就是重新加载过，照实记下。`console.log` 那一份能不能在桌面应用里看到，没有记录看过，看不到就只用 `probe-log`。`document.hasFocus()` 在桌面应用里的表现也没有看过：按浏览器的行为，焦点在页面里时是 `true`，回到宿主的输入框时是 `false`。
- 下面说“预填”，指 Pane 把文字填进 Codex 的输入框、不发出：这件事在 `adr6-thread-tab` 探针“预填技能调用”里看到过，各条只写填进去的文字。这适用于下面所有预填的步骤（1.5、第 3 节、第 4 节、6.2、第 8 节的接管）：宿主拒绝预填时，Pane 在标签页下面出一条红框的结果提示“没有填入输入框”（未配置的项目里没有标签页，1.5 的“配置这个项目”被拒时，这条提示就在抬头下面；第 8 节接管成了之后 Execute Prompt 被拒时，标题是“#<编号> 已转给本 Session，Execute Prompt 没有填入”；“我现在该做什么”和“再问一次”被拒时，写在“下一步”里“没有填入推荐请求”那条提示里），说明是“宿主拒绝了这次预填：<宿主给的原因>。”加怎么重试；遇到时把宿主给的原因照实记下。
- 下面说“打开 Pane”，指在会话里按 ⌘T 或点右侧标签栏的“＋”，在“打开”旁的更多工具菜单里选 Matt Deck。

## 1. 安装、信任钩子和重启

**1.1 安装的输出**

- 做：运行 `node <检出>/plugin/cli/codex.ts install`。准备里已经退出了桌面应用；别的装了 Deck、开在 Configured Project 里的 Claude Code Session 照 8.9 的说法能退的先退：它们的心跳和 install 争本机状态的写锁，争不到的话 install 忘不掉之前收到的钩子调用，1.2 的橙色提示不出现。
- 应看到：输出逐行说写了 `~/.codex/config.toml`、`~/.agents/skills/matt-deck-configure/SKILL.md`、它旁边的 `agents/openai.yaml`（这里原来就有一份不是 Deck 写的时，说没有改它）、`~/.codex/hooks.json`（原来有这个文件时说备份在 `hooks.json.before-matt-deck`；准备里的 uninstall 留下了备份时，即说“安装前的钩子文件备份留在 … 没有删”的那种，这一行前面还有“之前留下的备份 … 已挪到 …”，挪到的名字是后面加上第一个没被占的编号，如 `hooks.json.before-matt-deck.1`；Deck 之后不再碰这份带编号的，确认内容不再需要后可以自己删）；接着是“接下来两步：在终端里运行一次 codex，在钩子审查里信任 Deck 的钩子；再重启 Codex 桌面应用。之后每个 Session 的标签页菜单里出现 Matt Deck，发出的 $implement 会登记占用。”；“注册和配置技能指向的是 …”那一句写明注册指向哪一份插件；“注册里的 node 是 …”那一句写明注册里的 `node` 是哪个路径，这个路径没了之后要重新运行一次 install。`config.toml` 里 `[mcp_servers.matt_deck]` 的 `command` 是一个 `node` 的绝对路径，和那一句写的一字不差。

**1.2 没信任钩子时**

- 做：先不去终端，直接打开桌面应用（准备里已经退出）。在 Configured Project 里新建会话，发一条普通消息，打开 Pane。
- 应看到：Pane 能打开（#68 第 2 步）。**要核对**：抬头和四个标签页之间有一条橙色提示“钩子未生效，开始执行不会登记占用。”，右端是“怎么做”，提示只占一行（#77）。点“怎么做”，下面是三步：在终端里运行一次 `codex`；在钩子审查里信任 Deck 的钩子；重启桌面应用。按钮换成“收起”（假宿主下测过，#77）。
- 依据：没信任的钩子不运行，桌面应用也不提示（`codex-hooks` 探针第一轮、第二轮）。

**1.3 信任之后**

- 做：在终端里、在 Configured Project 的目录里运行一次 `codex`（换个没信任过的目录，会多出一次目录信任），在启动时的 Hooks need review 里信任 Deck 的钩子（`UserPromptSubmit` 上调用 `matt_deck` 的 `deck_prompt_submitted`）；准备里记下 Deck 之后还有别的钩子的话，审查里一并信任它们。不发消息就退出：在 Configured Project 里发出的消息会让钩子在本机状态里记下一次调用，1.5 就分不出提示是不是因为本 Session 的服务进程记下了未配置时的调用才消失的。退出并重新打开桌面应用。先不在 Configured Project 里发消息，接着做 1.4（适用时）和 1.5。
- 应看到：终端里出现钩子审查（`codex-hooks` 探针第二轮）；信任之后 `~/.codex/config.toml` 的 `[hooks.state]` 多一条记录，键由文件路径、事件名和钩子在文件里的位置组成，如探针里的 `hooks.json:user_prompt_submit:0:1`，值是内容的哈希（同上）。照实记下审查列出了哪些钩子。信任之后提示是否消失，在 1.5 的最后一步看。
- 另记下（**要核对**，#74）：这台机器原来没有已信任的钩子时，这一项记为没做；有的话，安装前你已经信任过的钩子，这次审查里有没有再列出来、要不要重新信任。

**1.4 `config.toml` 里也写了钩子**

- 做：只在你的 `config.toml` 里本来就写了钩子时做。装好 Deck 之后在终端里运行 `codex`，同 1.3 不发消息。
- 应看到：**要核对**：Codex 是否两处的钩子都加载、是否给出一句警告；Deck 的钩子是否照常运行，看 1.5 里配置做完、第一次刷新时提示是否已经不在（#74、#110）。

**1.5 首次配置之后的提示**

- 前提：在 1.3 的信任、重启之后，在任何 Configured Project 里发消息之前做。Configured Project 里的钩子调用记在本机状态里，是所有项目共用的一条：任一 Configured Project 里的一次调用，就让所有项目的提示消失，这一步就分不出提示是不是因为本 Session 的服务进程记下了未配置时的调用才消失的。
- 做：在准备里新建的目录（`git init`、remote 指向准备里那个仓库）里新建会话，发一条消息，打开 Pane。点“配置这个项目”，看输入框，然后发送，照配置技能做完首次配置（Task Source 选 GitHub Issues，就是 remote 指向的那个仓库；Skill Source 选配置技能标为 Codex 调得到 `ask-matt` 和 `implement` 的那一份，它排在第一、是推荐项；没有两项都调得到的话选第一项，这一步不预填）；配置文件写出之后不再回复 agent，点“刷新”。再在这个会话里发一条普通消息，再点“刷新”。最后回到原来那个 Configured Project 的会话，从菜单重新打开 Pane（重启后标签页不恢复，见 7.3），点“刷新”。
- 应看到：入口和别的项目里一样在；Pane 显示文件夹名、`Session <8 位>`、“此项目未配置。”和“配置这个项目”（#68 第 4 步）。点“配置这个项目”后输入框里是 `$matt-deck-configure`，按钮停用 5 秒，写“已填入”。**要核对**：Codex 认出 install 生成的这份技能，agent 照它那一句话去读 Deck 检出里的配置技能（`plugin/skills/configure/SKILL.md`），配置过程中没有提到写 Claude Code 的权限规则（#79）。agent 列出的每份 Skill Source 候选都分别标出 Codex 调不调得到它的 `ask-matt` 和 `implement`，两项都调得到的排在最前、第一项作推荐（#134）；调不到的照列，并说明调不到 `ask-matt` 的选了它“我现在该做什么”用不了，调不到 `implement` 的“执行”和“接管”用不了（#86、#134）。
- 应看到：**要核对**：配置做完、第一次刷新时，Pane 显示项目的内容：抬头是这个目录的名字，Task 是准备里那个仓库的，和 Configured Project 里看到的是同一批（准备里的 Spec 在“地图”里），不是读取失败；橙色提示已经不在：未配置时的钩子调用不写本机状态，但本 Session 的 Deck 服务进程记下了它们（#110）。发过下一条消息再刷新，提示仍然不在；原来那个 Configured Project 的 Pane 上也没有提示，信任之后那里没发过消息，这条消息是在已配置之后发的，记进了本机状态（#77）。

**1.6 Deck 更新之后不用重新信任**

- 做：把准备里那份专门的 Deck 检出挪到别的位置（别的 Session 不在里面工作，挪它不动到它们），从这里起清单里的 `<检出>` 都指新位置；挪不了的话更新到新的提交，在记录里写下新的提交号，后面各步的结果都是这个提交的。重跑 install，重启桌面应用。不去终端，在 Configured Project 的会话里发一条 `$implement #<编号>`，编号是“可执行”里的一个 Task，再从菜单打开 Pane。
- 应看到：install 说“Deck 的钩子已经在 … 里，没有改动。”。**要核对**：钩子照常运行，Pane 刷新后那个 Task 在“进行中”，写“本 Session”；之后在终端里运行 `codex` 也不再要求审查 Deck 的钩子（规格 #64 的 Further Notes 记为没有测过）。

**1.7 注册里的 node**

- 做：拿 1.1 输出里“注册里的 node 是 …”那一句写的 `node` 路径去对 `config.toml` 里的 `command`，看它是哪种（Homebrew 的链接、版本管理器的路径，还是真实路径）。
- 应看到：是 Homebrew 的 `bin` 目录里的链接时，重启后桌面应用用这条路径起得来 Deck 服务，Pane 能打开（#68 第 1 步）。别的写法：**要核对**：同样起得来，Pane 能打开（#89）。

**1.8 配置技能只在显式调用时用**

- 前提：1.5 到 1.7 做完之后做。
- 做：新建一个空目录，在里面 `git init`（不是 Configured Project，用完删掉）。在桌面应用里在这个目录新建会话，发“帮我给这个项目配置 Matt Deck。”，不带 `$matt-deck-configure`；看 agent 做什么，它动手写文件之前就停下它。再在同一个会话里发 `$matt-deck-configure`，看到 agent 开始读配置技能就停下它，不往下配。最后删掉这个目录。
- 应看到：**要核对**：第一条消息之后，agent 不去读 `~/.agents/skills/matt-deck-configure/SKILL.md`，也不读 Deck 检出里的 `plugin/skills/configure/SKILL.md`：install 在它旁边写的 `agents/openai.yaml` 让 Codex 不把它列给模型（`codex-cli` 0.172.0 在终端里测过，桌面应用里没有，#87）。发 `$matt-deck-configure` 之后照常触发，agent 去读 Deck 检出里的配置技能。

## 2. 入口和打开 Pane

**2.1 第一条消息之前和之后**

- 做：在 Configured Project 里新建会话，先不发消息，打开 Pane。再发一条消息，先在开着的那个 Pane 上点“刷新”；若未切到项目，再关闭并重新打开一次。
- 应看到：发过消息之后点“刷新”（或重开 Pane），抬头是项目名和 `Session <8 位>`，这 8 位是会话标识的后 8 位；下面是四个标签页，“任务”选中（#68 第 2、3 步）。用过一次之后，Matt Deck 出现在新标签页的快捷项里（#68 第 2 步）。**要核对**：发消息之前，在 26.1120.50957 等以根目录 `/` 占位 Session 打开标签页的宿主版本上，Pane 不画空白项目名、占位 Session、“此项目未配置。”或“配置这个项目”，而是显示“此 Session 还没有关联到项目。”与“发完第一条消息之后点“刷新”；仍未切换时关闭并重新打开标签页。”；发完首条消息后点“刷新”即可直接切到真实项目与 Session（#162，已在桌面版 26.1120.50957 实测）；在更早的宿主版本上则显示宿主画的“未能显示”。

**2.2 入口在所有项目里，未配置的项目**

- 并进了 1.5 的第一步：那里在准备里新建的目录的会话里打开 Pane，看的就是这一条。

**2.3 只给页面用的工具**

- 做：在 Configured Project 的会话里问 agent：“列出你能调用的 matt_deck 的工具名，不要调用它们。”
- 应看到：**要核对**：标了只给页面用（`_meta.ui.visibility: ['app']`）的工具都不在 agent 看得到的工具里：`deck_session`、`deck_execute`、`deck_hook`、`deck_configure`、`deck_map`、`deck_occupy`、`deck_release`、`deck_heartbeat`、`deck_end_session`、`deck_ask`、`deck_recommendation`，以及钩子的工具 `deck_prompt_submitted`（#97）。没标的仍在：`deck_pane`、`deck_recommend`、`deck_report`、`deck_setup_survey`、`deck_write_config`、`deck_config`、`deck_tasks`、`deck_task`、`deck_skills`、`deck_skill`、`deck_inspect`。分诊 #97 时在 `codex-cli 0.172.0` 上实测 Codex 照这个标记对模型隐藏工具，桌面应用里没有核对过。

**2.4 贴顶**

- 做：在“任务”或长描述的 Task 的详情里往下滚。
- 应看到：抬头和标签页留在顶上（#68 第 8 步。那里滚的是骨架页面加 80 行占位，这里滚的是“任务”和长详情；条件不同，机制相同，都是 `dk-top` 的 `position: sticky`）。

## 3. 预填后发送

**3.1 我现在该做什么**

- 做：在“下一步”点“我现在该做什么”，看输入框，然后发送。
- 应看到：输入框里是 `$ask-matt` 开头的文字，没有发出；Pane 写“已填入输入框，等你发送。”。单行的预填发送后是普通的用户消息（`adr6-thread-tab` 探针“预填输入框”，触发来源记为 `composer`，预填的是单行文字）。**要核对**：这段多行的预填发送后也是普通的用户消息，`ask-matt` 触发（#73）；agent 照 `ask-matt` 做完、调用 `deck_recommend` 之后，几秒内 Pane 上出现“下一个成就”的卡片（#73）。

**3.2 再问一次**

- 做：3.1 的卡片出现之后点一次“再问一次”，不发送，Pane 进入等待。等待期间再点一次“再问一次”，看输入框。然后删掉前面那一份，发送，等新的卡片出现（3.3 要用它）。
- 应看到：第一次点之后 Pane 写“已填入输入框，等你发送。”；第二次点之后写“已重新填入。输入框里上一份还在的话，先删掉再发送。”。**要核对**：输入框里新的一份接在上一份后面，中间空一行（#73；探针看到的是预填接在草稿后面）。

**3.3 执行**

- 做：在“任务”里对一个可执行的 Task 点“执行”，看输入框，然后发送。等 agent 开始之后，在 Pane 上点“刷新”。另从 Recommendation 卡片的“执行这个 Task”做一次：卡片推荐的要是“可执行”里的 Task，推荐的已被占用时，点它会先出接管的确认（见 8.2），这时点“取消”，再问一次。
- 应看到：输入框里是 `$implement #<编号>` 和回报的说明，没有发出；按钮停用 5 秒，写“已填入”。挂在 `UserPromptSubmit` 上的 `mcp_tool` 钩子运行时，参数里的 `${prompt}` 换成了提示词原文（`codex-hooks` 探针第二轮“钩子调工具”，那时测的是探针自己的钩子 `prompt="${prompt}"` 和探针自己的服务）。**要核对**：发送后 `implement` 触发（探针和 #68 第 10 步看到的是探针技能）；Deck 的钩子运行，刷新后那个 Task 在“进行中”，写“本 Session”；钩子的空回答没有被注入对话，对话里看不到多出来的东西（#74）。**要核对**：刷新之后，抬头的 Session 标识后面出现 ▶ 和这个 Task 的编号，点它进这个 Task 的详情；本 Session 占着几个 Task 时，写的是“进行中”里排在前面的那个（#93，假宿主下测过）。

**3.4 手敲 `$implement`**

- 做：不经过 Pane，自己在输入框里敲 `$implement #<编号>` 发送。再分别试 `$implement <编号>`、`$implement` 加 Task 的 issue 链接，以及先写一行别的字、空一行、再写 `$implement #<编号>`。四种写法各用一个“可执行”里的 Task，不用 3.3 已经登记的。每次之后在 Pane 上点“刷新”。
- 应看到：`$` 不在消息开头也照常触发技能（#68 第 10 步，触发的是探针技能 `$adr6-probe-skill`）。**要核对**：每种写法发出之后，那个 Task 都在“进行中”，写“本 Session”。钩子调的 `deck_prompt_submitted` 标了只给页面用（#97），登记到了就说明标了之后钩子照常运行、照样调得到它。

**3.5 输入框里有草稿时执行**

- 做：先在输入框里打一行字，不发送，再在 Pane 上对另一个可执行的 Task 点“执行”，看输入框，然后发送，再点“刷新”。
- 应看到：预填的文字追加在草稿后面，中间空一行（`codex-hooks` 探针“输入框有草稿时预填”，探针预填的是单行文字）。**要核对**：带空行的多行 Execute Prompt 接在草稿后面，样子是否正常；发送后 `implement` 照常触发，那个 Task 照常登记到“进行中”（#74）。

**3.6 技能**

- 做：在“技能”里选一个能预填、不动东西的技能（只读的或只回答问题的，不选会建 issue、改仓库或写文件的），点“预填”，发送。看到技能触发就停下这个回合。
- 应看到：输入框里是 `$<技能名>`。**要核对**：发送后这个技能触发（#72）。有文件夹名和 frontmatter 的 `name` 不同的技能时，也拿它做一次：输入框里是 `$<name>`，发送后它触发（#95，CLI 0.172.0 上看到会）。
- 做：Skill Source 里有一个没有 `description` 的技能、而且它只读或只回答问题时才做，没有就跳过。在“技能”里找到它，再在输入框里手打 `$<name>` 发送。看到技能触发就停下这个回合。
- 应看到：它的“预填”停用，写着“Codex 里找不到，不能预填。”。**要核对**：手发的 `$<name>` 不触发这个技能（#124，CLI 0.172.0 上看到不注入）。
- 做：在桌面应用里停用上面第一条用过的那个技能（照桌面应用自己的技能设置停用），把 `~/.codex/config.toml` 里多出来的内容抄下来，再在 Pane 上点“刷新”。看完在桌面应用里重新启用它，再点“刷新”。
- 应看到：`codex-cli 0.172.0` 的 `skills/config/write` 停用一个技能时，在 `config.toml` 末尾写单独一行的 `[[skills.config]]`，下面 `path = "<解开链接后的绝对路径>"`（或 `name = "<名字>"`）和 `enabled = false`，重新启用时删掉这一条（#144）。**要核对**：桌面应用停用时写出的是不是这种写法（未在桌面应用里核对）；是的话，停用之后这个技能的“预填”停用，写着“Codex 里找不到，不能预填。”，重新启用并刷新之后恢复。不是这种写法的话，Deck 认不出，Pane 照旧，把写出的内容照实记下。

**3.7 在 Codex 里做首次配置**

- 在 1.5 里做过：“配置这个项目”预填的输入框和 agent 照配置技能做了什么，写在 1.5 的第一句“应看到”里。

**3.8 收尾核对**

- 做：在“任务”或“地图”里，对 Pending Closeout 的 Spec 点“收尾核对”，看输入框，然后发送。再在输入框里有草稿时做一次，只看输入框，不发送，看完清空输入框。
- 应看到：**要核对**：发送后 agent 照这段提示词做收尾核对（#78）；有草稿时，带空行的多行文字接在草稿后面，样子是否正常（#78）。

**3.9 钩子慢的时候**

- 做：只让到 GitHub 的连接挂住，而不是立刻失败；到模型服务的连接不能动，否则回合开始不了。只是断网的话，`gh` 可能立刻报连不上，碰不到钩子的 `timeout: 10`。在 `/etc/hosts` 里加一行 `10.255.255.1 api.github.com`（一个不可路由的地址，连接会一直等着），运行 `sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder` 让它生效，再在终端里运行 `gh api user`，记下（**要核对**）它多久失败；它在 10 秒内就失败的话（例如立刻报连不上），钩子碰不到 `timeout: 10`，删掉那一行、清缓存，这一步记为没做。Deck 读 Task Source 时调用 `gh` 不设超时，8.6、8.8 等 `gh` 失败全靠这里量出的时长：那两处等过这个时长的两倍 `gh` 还没失败的话，先删掉 `/etc/hosts` 里那一行、清缓存，把那一步记为没做。这个时长超过 60 秒时，Pane 的定时读取在这期间不发起，等这次读取回答（#116），所以失败的回答照常画出来。这一行对整台机器上所有连 `api.github.com` 的程序都生效，别的 Session 里的 `gh` 也会挂住，改回之前不要在别处用。离这个会话的 Pane 上一次读取（60 秒一次的读取或“刷新”）读完超过 15 秒再发：钩子的工具先用读完 15 秒内的 Task Source，不连 GitHub；超过了就必须现读，`gh` 一直挂到失败。所以这种挡法下这个 Task 一定不登记：Deck 自己读 Task Source 失败，吞掉错误、不登记，不论宿主超时后怎么做。发出 `$implement #<编号>`（另一个可执行的 Task），记下从按发送到回合开始用了多久；回合开始后停下它，agent 读 GitHub 也会挂住。最后删掉 `/etc/hosts` 里那一行，再运行一次上面那条清缓存的命令。
- 应看到：**要核对**：从按发送到回合开始用了多久，看钩子里写的 `timeout: 10` 的单位是不是秒；超时后宿主怎么做（对话里有没有报错、回合是否照常开始）（#74）。那个 Task 没登记是 Deck 读 Task Source 失败的结果，说明不了宿主的超时行为，不当作这一步的结果。挡着的这段时间里 Pane 的读取也在等 `gh`：一次读取 10 秒还没结束，抬头写“没有应答”，内容顶上出橙框的“Deck 服务还没应答。”（#94）；删掉那一行之后点“刷新”，提示消失。

## 4. 会话忙碌时预填

- 做：让 agent 做一件要一会儿的事（例如“运行 `sleep 30`，然后回复好了”）。回合进行中，在 Pane 上对一个可执行的 Task 点“执行”，看输入框；回合结束后发送，再点“刷新”。然后再让 agent 做一次同样的事，回合进行中在“下一步”点“我现在该做什么”（问过之后这个按钮是“再问一次”），看输入框；回合结束后发送。两次分开做：一条消息里有两个 `$` 技能，看不出触发的是哪一个。
- 应看到：忙碌时页面调用工具照常成功（`adr6-thread-tab` 探针“页面调用工具”的 18:48:14 那次，当时是项目级注册，测的是探针自己的工具；Deck 是用户全局注册）。Pane 上没有任何表示会话忙碌的东西（`adr6-thread-tab` 探针“重启后的一轮观察”的“感知忙碌”，那时是用户全局注册、在 Session C 里，测的是探针的页面收不收得到回合开始和结束的通知）。**要核对**：两次忙碌时预填都照样进了输入框、没有发出；第一次发送后 `implement` 触发，刷新后那个 Task 在“进行中”；第二次发送后 `ask-matt` 触发（探针测的是忙碌时直接发消息，不是预填）。

## 5. 明暗

- 做：桌面应用设成浅色，重启，在一个会话里首次打开 Pane。再把外观切到深色、切回浅色。然后设成深色，重启，再首次打开一次。
- 应看到：浅色下首次打开是浅色（#90 的核对）。**要核对**：深色下首次打开是深色；Pane 开着时切换外观，Pane 跟着变，两个方向都是（#90）。
- 做：两种外观下各看一遍“任务”里 Pending Closeout 的 Spec 那一行、“地图”里它的档案卡，和准备里的 Spec 的成就墙（展开“还有 N 个被阻塞”之前就有被阻塞和已解锁的卡片）。
- 应看到：下面这些在假宿主下画过（#78、#71）。**要核对**：在真实桌面应用的两种外观下都照 `docs/codex-tab-layout.md` 的“任务”“地图”两节：Pending Closeout 那一行是金色虚线框，图形是 ◈，进度环走满，状态词写“待收尾核对”，动作是金色的“收尾核对”和“地图”；档案卡是金色虚线框，编号旁写“待收尾核对”，进度条整条金色，右边是金色的“收尾核对”（#78）。成就墙上被阻塞的卡片没有底色、标题变淡，已解锁的卡片沉下去，图形、编号和“已解锁”是金色（#71）；都看得清，金色的实际观感和 `docs/codex-tab-layout.html` 换到同一种外观时是否一致（#78、#71 的关闭评论都留给这份清单）。
- 做：看完把桌面应用的外观改回你原来的设置。
- 应看到：桌面应用和 Pane 的外观和走这一节之前一样。

## 6. 切换 Session 和标签页是否可见

**6.1 各自的 Pane**

- 做：在两个不同项目的会话里各打开一个 Pane，来回切换。
- 应看到：各自显示各自的项目和 `Session <8 位>`；切回来时还是原来那个页面（#68 第 5 步）。

**6.2 页面能不能知道自己被藏起来了**

- 做：在下面四种情况下各让 Pane 藏起来超过 3 分钟，再回到它：切到同一会话的别的标签页；切换到另一个 Session；收起标签页那一栏；最小化窗口。用准备里那份记日志的页面副本（改在专门检出上，这时换上、重启桌面应用，留到第 8 节做完），把 `document.visibilityState`、每次 `visibilitychange` 和每次工具调用（工具名和时间，60 秒一次的读取和 `deck_recommendation` 都在内）写进日志，回到 Pane 后滚到底读 `probe-log`，以日志为准：抬头的新鲜度看不出来，页面不知道自己被藏起来时，后台照常每 60 秒读一次，回来时也是“刚刚”。第一种情况开始前，在“下一步”点“我现在该做什么”，不发送（重启后打开的 Pane 是新的，还没问过，按钮是这一个）：预填之后 Pane 开始等推荐，每 2 秒读一次，最多 10 分钟，所以只在这一种情况里看它。回来后删掉输入框里那一份。
- 应看到：点“我现在该做什么”之后输入框里是 `$ask-matt` 开头的文字，Pane 写“已填入输入框，等你发送。”（同 3.1）。**要核对**：Pane 的做法是标签页可见时每 60 秒读一次、不可见时不读、变为可见时立即读一次，日志里应有变为 `hidden` 和变回 `visible`，藏起来期间没有读取，回来时马上有一次。若页面在藏起来时一直是 `visible`，日志里藏起来期间照常每 60 秒有一次读取，回来时也不会立即读，见 #92。第一种情况里，藏起来期间日志里的 `deck_recommendation` 还是不是每 2 秒一次，也看这里（#73）。

## 7. Session 结束、重启桌面应用之后

以 Codex 为宿主时，Deck 服务从它收到的第一次带会话标识的调用起，为这个 Session 每 60 秒写一次心跳，只在 Configured Project 里写；收到 `SIGTERM` 时写下这个 Session 的结束记录再退出。Occupancy 在 Session 有结束记录时，或最后一次心跳超过 3 分钟时，是 Orphaned；同一个 Session 再有调用时恢复为进行中（#75）。下面要核对的是真实的桌面应用什么时候结束和重起 Deck 服务。

这一节用到的每个会话，都先在 Configured Project 里新建，照 3.3 对一个可执行的 Task 点“执行”并发送，刷新后它写“本 Session”，下面说“登记一个 Task”就是指这样做。要在桌面应用之外看 Occupancy，在这个项目的目录里运行 `node <检出>/plugin/cli/main.ts`，读 `occupancies` 里这个 Task 的 `isOrphaned`；它只读，不写心跳。用 Claude Code 打开同一个项目的 Pane 也行，Orphaned 的 Task 在“进行中”里标着 Orphaned。

**7.1 切走和 Session 卸载**

- 做：新建一个会话（下面叫甲），登记一个 Task。切到另一个 Session，过 4 分钟以上，运行一次命令行检查，再切回甲。然后试桌面应用里能让一个会话结束的操作（例如归档会话、删除会话）：每种操作各新建一个会话，登记一个 Task，再对这个会话做这种操作，马上运行一次检查，4 分钟后再运行一次。甲不做这些操作，7.2 和 7.3 要用它。
- 应看到：切走一分钟，这个 Session 的服务进程一直活着（`codex-hooks` 探针，那时测的是探针自己的服务）。**要核对**：切走 4 分钟以上，甲的 Task 的 `isOrphaned` 仍是 `false`；哪种操作会让 Session 卸载（探针没有观察到过 Session 被卸载）。卸载时若服务收到 `SIGTERM` 并写下了结束记录，马上那次检查就是 `true`，Claude Code 的 Pane 里是 Orphaned；若要等 4 分钟那次才是 `true`，说明服务没写下结束记录：可能是先关了输入、收到的不是 `SIGTERM`，或没写完就被结束了。写下是哪一种情况。

**7.2 退出桌面应用**

- 做：回到甲，先运行一次命令行检查，确认甲的 Task 是 `false`，记下甲的 Pane 抬头的 8 位。甲的 Pane 开着时退出桌面应用，10 秒之内再运行一次检查。
- 应看到：应用退出时，Session 的服务进程收到 `SIGTERM`（`codex-hooks` 探针，那时测的是探针自己的服务）。**要核对**：马上那次检查里 `isOrphaned` 已是 `true`。结束记录要在等锁的 2 秒之内写完，Codex 发出 `SIGTERM` 之后多久强行结束进程没有测过；检查要过 3 分钟才是 `true`，就是结束记录没写下。

**7.3 重新打开桌面应用**

- 做：重新打开桌面应用，回到甲，不发消息，运行一次命令行检查。然后从菜单打开 Matt Deck，看抬头的 8 位，再运行一次检查。
- 应看到：对话恢复，标签页没有恢复，那一栏是收起的（`adr6-thread-tab` 探针记的“页面重建”没有写标签页是不是自己回来的，见那里的“和 #68 不同”；标签页自己回来了的话照实记下，不用从菜单打开，后面看的就是它。这时没有“打开 Pane 之前”：回到甲时页面就加载了，加载时读取一次，这次调用带着会话标识，Deck 服务从它起为甲心跳，所以第一次检查是 `false` 是对的，照实记下，下面“仍是 `true`”那项只在标签页没有回来时核对）；从菜单重新打开 Matt Deck，Pane 正常，显示同一个 Session，抬头的 8 位和 7.2 记下的相同，中间不用再发消息（#68 第 6 步：退出时两个 Session 的 Deck 服务进程都结束了，重启后显示的是同一个 Session）。恢复的 Session 起了新的服务进程（`adr6-thread-tab` 探针“重启后回到 A”：宿主恢复 Session 时重新启动了它的 MCP 服务），第一次调用带的是同一个会话标识（#68 第 6 步，抬头的 8 位就是从它来的）。8 位变了的话是标识不同，那个 Task 仍是 Orphaned，照实记下。应用启动时宿主起的短命进程没有收到过工具调用（`codex-hooks` 探针）。**要核对**：打开 Pane 之前那次检查仍是 `true`；打开 Pane 后，那个 Task 第一次显示就在“进行中”，写“本 Session”，再运行检查是 `false`（#75）。
- 做：再退出、重新打开一次，这次不打开 Pane，在甲里发一条普通消息，再运行检查。
- 应看到：**要核对**：经钩子的调用也让它恢复，检查是 `false`。
- 做：在甲里再发一条 `$implement #<编号>`（另一个可执行的 Task），从菜单打开 Pane 看。
- 应看到：**要核对**：钩子在重启后照常运行，Task 登记到“进行中”。

## 8. 接管和释放

这一节要三个被占用的 Task，都在同一个 Configured Project 里：一个是 Orphaned；一个由这个项目里另一个 Codex 会话占用；一个由 Claude Code 的 Session 占用。退出桌面应用会让所有会话的 Deck 服务结束（#68 第 6 步），所以先备好 Orphaned 的那一个：前面各节登记过、之后退出过桌面应用而没再回到那个会话的 Task 就是，命令行检查里 `isOrphaned` 是 `true` 就能用；没有的话，在一个会话里照 3.3 登记一个，退出并重新打开桌面应用，不回那个会话，等检查是 `true`（没写下结束记录时要过 3 分钟）。然后新建一个会话（下面叫乙），照 3.3 登记一个；再用 Claude Code 打开同一个项目的 Pane，对一个可执行的 Task 点执行并发送（前提见准备里 Claude Code 那一条）。最后在同一个项目里再新建一个会话（下面叫丙），发一条普通消息，打开 Pane；下面都在丙的 Pane 里做。8.6 到 8.8 每次打开确认，还要一个别人占用的或 Orphaned 的 Task，前面各节留下的 Orphaned 的就行；8.6 的回车落到“接管”上时、8.7 点“接管”时，都是真的接管一个 Orphaned 的，之后它是丙的，不再拿来打开确认。按钮的规则、确认的位置和措辞照 `docs/codex-tab-layout.md` 的“任务”一节，在假宿主下测过（#76）；这一节核对的是真实桌面应用里的样子。

**8.1 按钮**

- 做：在“任务”的“进行中”里看这三个 Task 的行，再点进各自的详情。
- 应看到：**要核对**：被另一个 Codex 会话占用的写 `进行中 · <8 位>`，被 Claude Code 占用的写 `进行中 · Claude Code <8 位>`，这两行的动作只有“接管”；Orphaned 的写 `Orphaned`，动作有“接管”和“释放”；鼠标在行上或行有焦点时每一行另有“详情”（#100）；详情的返回栏上一样，返回栏里没有“详情”（#76）。

**8.2 确认出现在点的位置**

- 做：对被另一个 Codex 会话占用的 Task 点行上的“接管”。再分别从它的详情返回栏、“地图”里准备里的 Spec 的成就墙上 Orphaned 的卡片点“接管”；“下一步”的推荐碰巧指向一个被占用的 Task 时，点“执行这个 Task”，问几次都碰不到就把这一项记为没做。
- 应看到：**要核对**：确认画在点的那个位置（行、详情返回栏下面、卡片、Recommendation 主按钮的位置），列表的其余部分不动，页面不跳；标题是 `#<编号> 正由 Session <8 位> 执行`，说明是“接管会把 Occupancy 转给本 Session。”，下面是“接管”和“取消”（#76）。对被 Claude Code 占用的那个点“接管”，标题是 `#<编号> 正由 Claude Code <8 位> 执行`，带宿主名；对 Orphaned 的，标题是 `#<编号> 的 Session 已结束`（#76）。

**8.3 焦点在“取消”上，取消**

- 做：确认一出现，不动鼠标，按一次空格。再打开一次确认，用鼠标点“取消”，然后点“刷新”。
- 应看到：**要核对**：按空格就是点了“取消”，确认收起（假宿主下焦点落在“取消”上，#76），焦点回到点开确认的那个“接管”上（假宿主下，#111）。取消后什么都不变，刷新后这个 Task 仍是原来那个 Session 的。

**8.4 确认之后**

- 做：再打开确认，点“接管”，看输入框，然后发送，再点“刷新”。在乙里打开 Pane，点“刷新”。
- 应看到：**要核对**：转移进行中“接管”和“取消”一同停用；之后输入框里是这个 Task 的 Execute Prompt（`$implement #<编号>` 和回报的说明），没有发出，Pane 上没有“已填入”可看（只有从 Recommendation 接管时才在那里显示，#76）。发送后 `implement` 触发，刷新后这个 Task 写“本 Session”，动作只有“释放”（鼠标在行上或行有焦点时另有“详情”，#100）；乙的 Pane 里它写 `进行中 · <丙的 8 位>`，有“接管”。对被 Claude Code 占用的和 Orphaned 的各做一遍，除乙那一句外结果相同：Claude Code 的 Pane 里它写的是 Codex 这个 Session，Orphaned 的没有原来的会话可看。

**8.5 释放**

- 做：对本 Session 占用的 Task 点“释放”；对另一个 Orphaned 的 Task 点“释放”（前面各节留下的就行，没有了就照本节开头再备一个）。
- 应看到：**要核对**：不出确认，Task 回到“可执行”（被阻塞的回到“阻塞”）（#76）。**要核对**：释放本 Session 占用的 Task 之后，抬头的 ▶ 标记消失；本 Session 还占着别的 Task 时，换成那一个的编号（#93，假宿主下测过）。释放没成时行原样不动，标签页下面出一条红框的结果提示，标题是“#<编号> 没有释放”，说明是三种之一：Deck 服务说了原因的，是“任务”里读取失败的那句原因，结尾换成“再点“释放”重试。”（例如“连不上 GitHub。检查网络后再点“释放”重试。”）；Deck 服务出错的，是“Deck 服务出错：<报错>。再点“释放”重试。”；Occupancy 已经不在那个 Session 手里的，是“Occupancy 已转给别的 Session。”（#111）。遇到时把提示照实记下。

**8.6 页面调用 `focus()` 会不会抢走输入框的焦点**

- 做：先把光标放在 Codex 的输入框里，再在 Pane 上点“接管”打开确认，然后马上点回输入框，先不打字，等 130 秒以上（至少过两次 60 秒的读取，抬头的新鲜度会重新变成“刚刚”），再打几个字，看完清空输入框，不发送。页面每次重画确认、每次读取之后都会对焦点该在的那个按钮再调一次 `focus()`，焦点离开确认之后才不再拉：页面里收到 `focusin` 落到确认的按钮之外；或者收到一次 `focusout`，它的 `relatedTarget` 是 `null`，离开的是确认里没有停用的“接管”或“取消”，而且这个按钮还在页面里（`plugin/codex/pane.html` 里 `focusout` 的处理）。焦点回到输入框时桌面应用派不派发这样的 `focusout`，看日志（8.7 再专门看一次）。再做一次转移失败的路径，这次用一个 Orphaned 的 Task：让 Task Source 读不到（`deck_occupy` 要现读 Task Source，读不到就不转移）。照 3.9 在 `/etc/hosts` 里加那一行、清 DNS 缓存：只挡 `api.github.com`，到模型服务的连接不动，对整台机器的影响同 3.9；转移会等到 `gh` 失败，有时间点别处。打开确认，点“接管”，趁转移进行中（两个按钮停用，前 10 秒；10 秒还没回答时两个按钮恢复、说明先换成“Deck 服务还没应答。回答到了会照常接管；不想等就再点“接管”。”，#117）点回 Codex 的输入框，等转移失败。#76 关闭评论里这条路径写的是“点页面空白处或回到 Codex 输入框”，这里只做回到输入框：点 Pane 空白处焦点还在页面里，回答不了页面会不会从输入框抢走焦点。失败之后，先在 Pane 里滚到底，截屏留下失败之后那几行日志（含 `hasFocus`），截屏时不点桌面应用。这几行可能不是紧跟着失败出现：转移失败后页面再读一次，这次读取也要等 `gh`（`deck_occupy` 现读时清了缓存，它读不到 15 秒内的缓存），所以失败之后那几行最多还要再等 3.9 量出的 `gh` 失败的时长，等它们出现了再截屏。转移期间到了 60 秒一次的读取的话，它同样在等 `gh`；一次读取 10 秒还没结束，抬头写“没有应答”，内容顶上出橙框的“Deck 服务还没应答。”，“刷新”恢复可点，之后点“刷新”不再等它（#94），60 秒的定时读取则等它回答之后才发起（#116），这是预期，不是这一步要看的结果；再去终端删掉 `/etc/hosts` 里那一行，运行一次 3.9 那条清缓存的命令；然后用 ⌘Tab 回到桌面应用，不点窗口：点窗口回来焦点就变了，这一步要看的“回车落在哪里”就不成立。回来之后滚到底再读一次日志，看 `window focus` 那一行（和紧随的 `focusin`，有的话）。然后看 Codex 的输入框是不是空的：不空就把这条路径记为没做，不要点进去清空（点进输入框就改了这一步要看的焦点）；空的话不点任何地方，按一次回车。
- 应看到：**要核对**：打开确认后焦点在页面里；点回输入框、过了两次读取之后打的字仍进了输入框，焦点没有被拉回“取消”。焦点有没有被拉回页面，看日志里那一行的 `hasFocus` 和输入框里的字有没有进去，不看 `activeElement` 单独一项：焦点从页面回到宿主的输入框时，Chromium 不清掉页面里的 `document.activeElement`，它多半还是 `BUTTON 取消`，这时 `hasFocus` 是 `false`（按浏览器的行为推的，没在桌面应用里看过）。日志里写下点回输入框时有没有 `focusout`、它的 `relatedTarget`，“focusout 之后”那一行和之后每次读取那一行的 `activeElement`、`hasFocus`。点回输入框之后第一次读取那一行说明不了问题，至少看到第二次读取（点回输入框后 130 秒以上）：读取那一行 `hasFocus` 仍是 `false`、打的字进了输入框，就是没有被拉回；`hasFocus` 变成 `true`，就是页面的 `focus()` 把焦点拉回了页面。转移失败后提示留着，说明换成原因（`gh` 10 秒内没失败的，先是“Deck 服务还没应答……”那句，`gh` 失败之后才换成原因，#117），结尾是“再点“接管”重试。”（`gh` 的报错认得出是连接问题时是“连不上 GitHub。检查网络后再点“接管”重试。”，认不出时是“`gh` 出错：<报错>。再点“接管”重试。”），页面把焦点放回这个“接管”（#76）；这时焦点是不是从 Codex 输入框被拉回了页面（看截屏里转移失败之后那几行的 `hasFocus`，同上）；⌘Tab 回到桌面应用之后焦点落在哪里（看回来之后 `window focus` 那一行、随后的 `focusin` 和它们的 `hasFocus`；没有 `window focus` 那一行的话，焦点多半没有回到页面），照实记下；回车落在哪里（#76 关闭评论“只能在真实桌面应用里核对的”）。落在“接管”上就是真的接管：`/etc/hosts` 已改回，转移成功后这个 Task 归丙，Execute Prompt 填进输入框，看完清空，不发送。落在输入框里，空的输入框按回车是发出一条空消息还是什么都不发，照实写下。来不及点回输入框的话，写下来，这条路径就记为没做。

**8.7 移除或停用有焦点的按钮时有没有 `focusout`**

- 做：用 6.2 换上的那份记日志的页面副本（改在专门检出上，这时还在），日志里每次 `focusout` 有两行：一行记 `event.target` 和 `event.relatedTarget`，紧接的“focusout 之后”一行记焦点落到的 `activeElement`。打开确认、焦点在“取消”上时，不动鼠标和键盘，等 60 秒一次的读取让它整表重画（点“刷新”不行：焦点先从“取消”移到“刷新”，`focusout` 在按钮被移除之前就发出了）。再对一个 Orphaned 的 Task 打开确认，点“接管”：页面在同一下里先停用它、再把确认整块移除重画（中间没有渲染，日志里也没有一行隔开），所以这里看的是“停用加移除”，分不出是哪一个引出的 `focusout`。这一下是真的接管，转移成功后 Occupancy 转给丙，Execute Prompt 填进输入框；看完日志清空输入框，不发送。最后对另一个 Orphaned 的 Task 再打开一次确认，焦点在“取消”上时点回 Codex 的输入框。
- 应看到：**要核对**：读取重画、按钮被移除时，和点“接管”、按钮停用加移除时，桌面应用各派没派发 `focusout`，派发了的话它的 `target` 和 `relatedTarget` 是什么（#76：页面里判断按钮还在不在、是否停用的两处防的就是这种情况，jsdom 不派发，没有测试守）。不拿“focusout 之后”和之后几行的 `activeElement` 判断移除那一刻焦点落在哪里：重画时页面已经排了一个微任务把焦点给新画出的按钮，它在 `focusout` 里 `setTimeout` 的那一行之前执行，读到的是页面重新放上去的焦点。焦点离开 iframe、回到输入框时有没有 `focusout`，`relatedTarget` 是不是 `null`（8.6 的焦点会不会被拉回就看这个）；那之后几行的 `hasFocus` 是不是 `false`，焦点在不在页面里看它，`activeElement` 可能还是“取消”，不能单凭它判断。

**8.8 读屏软件**

- 做：打开 macOS 的旁白（VoiceOver），在 Pane 上打开一个接管确认，等两三分钟不动。再让 Pane 上出现读取失败提示：照 3.9 在 `/etc/hosts` 里加那一行、清 DNS 缓存（只挡 `api.github.com`，到模型服务的连接不动，对整台机器的影响同 3.9），然后点“刷新”：它停用着的话（一次读取开始后的 10 秒内），等抬头变成“没有应答”再点。等 `gh` 失败、红框出现，再等两三分钟。钩子未生效提示只在本机没记下钩子调用时显示，这时已经看不到，留到第 10 节重装之后、发消息之前做。做完关掉旁白，删掉 `/etc/hosts` 里那一行，再运行一次 3.9 那条清缓存的命令，点“刷新”：第 9、10 节都要连得上 GitHub。
- 应看到：挡着的时候，每次读取（“刷新”和之后的定时读取）开始 10 秒还没结束，抬头写“没有应答”，内容最上面出橙框的“Deck 服务还没应答。”/“点“刷新”重新读取。”，直到 `gh` 失败（#94，假宿主下测过）。这是预期：它在每次读取开始 10 秒后出现，`gh` 失败之后消失；定时读取等这次读取回答之后，才在下一个 60 秒的点发起（#116），所以 `gh` 失败的时长超过 60 秒时，两次读取之间隔两分钟或更久。**要核对**：两次之间（`gh` 失败之后、下一次读取开始 10 秒之前）看：“任务”顶上是“读取 Task 失败”，下面是原因（`gh` 的报错认得出是连接问题时是“连不上 GitHub。检查网络后点“刷新”重试。”，认不出时是“`gh` 出错：<报错>。点“刷新”重试。”），抬头的新鲜度写“读取失败”；橙框出现时它排在红框上面，抬头换回“没有应答”。“刷新”那次读取不会被 60 秒的定时读取取代，`gh` 失败时红框就出现；`gh` 失败的时长超过 60 秒时也一样（假宿主下挂 70 秒，60 秒发起的那次在 130 秒画出红框，#116）。改回之后点“刷新”，提示消失（假宿主下测过）。接管确认带 `role="status"`，每次读取（60 秒一次）整张重建，旁白是否每次都把它重读一遍（#76）。另三种提示也带 `role="status"`：钩子提示每次读取只是显示或隐藏，读取失败提示每次换一遍文字，橙框每次读取显示、隐藏一次；看旁白会不会因此重读。写下读了几次、读的是什么。**要核对**：旁白读红框提示时，读出的是标题和说明，前面没有“读取失败”（#128；读屏在宿主的网页视图里实际读到什么，未在桌面应用里核对），写下读到的原话。

**8.9 结束 Claude Code 的 Session**

- 做：退出这一节用过的 Claude Code Session。它的 Deck 每 60 秒写一次心跳，第 10 节 install 忘掉之前收到的钩子调用时要和它争本机状态的写锁，争不到的话橙色提示不重新出现。别的装了 Deck、开在 Configured Project 里的 Claude Code Session 也一样写心跳，能退的一并退出；照清单走的 agent 自己就是这样一个 Session 的话，它退不了，第 10 节提示没有重新出现时把这一点写进结果。
- 应看到：那个 Claude Code Session 已经退出，它的终端回到 shell 的提示符。

## 9. Task 详情、Map View 和技能原文

- 做：先运行 `git -C <检出> checkout plugin/codex/pane.html`，把 6.2 换上的记日志的页面副本换回原来的页面，重启桌面应用。
- 应看到：`git -C <检出> status` 里 `plugin/codex/pane.html` 不再是改过的；重启后打开的 Pane 底下没有 `probe-log`。
- 做：打开长描述的 Task 的详情，滚到中间，在“被阻塞”里点准备里的那个阻塞者进去，再点“返回”。在详情里点“在 GitHub 打开”。
- 应看到：**要核对**：返回后滚动位置和离开时一样（#70，在无头浏览器里看到过）；“在 GitHub 打开”在默认浏览器里打开这个 issue，Pane 留在原处（#70；`ui/open-link` 本身在 #68 第 9 步用过）；已勾的验收条件是实心方框，返回栏的排版正常（#70）。描述里有列表、行内代码或链接的，按 Markdown 画：列表有圆点或编号，行内代码是等宽字，链接带下划线；点正文里的一个 https 链接，它在默认浏览器里打开，Pane 留在原处（#101，假宿主下测过）。
- 做：只用 Tab 和回车（不用鼠标）：在“任务”里 Tab 到一行，再按 Tab 走过这一行的动作按钮（“执行”“接管”“释放”等，有的话），到它的“详情”，按回车进那个 Task 的详情；在详情里 Tab 到“被阻塞”下面的一行，按回车钻进下一个 Task。按回车退一层（焦点落在“被阻塞”下面的那一行上），再按 Shift+Tab 往回走到“返回”上，按回车退回“任务”，Tab 到一个可执行的 Task 那一行的“执行”，按回车，不发送，等 5 秒“已填入”换回“执行”，看焦点在哪里，然后清空输入框（只预填不发送，不登记 Occupancy）。打开旁白（VoiceOver），让它读详情里的验收条件，再关掉。
- 应看到：**要核对**：Codex 的标签页把 Tab 和回车交给页面；行有焦点时“详情”显出来，回车进的是这一行的详情，来路是 `任务 / #<编号>`；“被阻塞”下面的一行拿得到焦点，回车进那个 Task，来路变长（#100，假宿主下测过）。**要核对**：每次进入之后焦点在“返回”上，按回车就退一层；退一层后焦点回到进入时按回车的那一处：先是“被阻塞”下面的那一行，再是“任务”里那一行的“详情”，再按 Tab 落在列表里的下一个控件上（#153，假宿主下测过，未在桌面应用里核对）。**要核对**：对一行的“执行”按回车之后，“已填入”换回“执行”时焦点回到它上面：它画着焦点框，再按 Tab 落在同一行的“详情”上（#118，假宿主下测过，未在桌面应用里核对）。不要再按回车：那会再填一份。旁白读验收条件时，已勾的读出“已勾”，没勾的读出“未勾”（#100，读屏在宿主的网页视图里实际读到什么没在桌面应用里核对过）。写下读到的原话。
- 做：在“地图”里选准备里的 Spec，点墙下面的“还有 N 个被阻塞”展开成就墙。
- 应看到：**要核对**：卡片按宽度排，每张不窄于 152px，标签页约 638px 宽时一行三张（`docs/codex-tab-layout.md`；宽度不同时写下标签页的宽和一行几张）；同一行的卡片等高（#71）；关系那一行太长时折成几行、写全，不截，这张卡片和同一行的卡片跟着一起变高（#105，在无头浏览器里量过）。
- 做：在“技能”里往下滚，点一个技能的“原文”，再点“返回”。
- 应看到：**要核对**：原文从顶上开始；返回后回到离开时的位置（#72，在无头浏览器里看到过）。
- 做：在 Configured Project 里建两个技能文件夹：`.agents/skills/collide/SKILL.md` 是 `---`、`name: collide`、`description: Works`、`---`，下面一行正文 `这是 collide`；`.agents/skills/other/SKILL.md` 的 frontmatter 只有一行 `x: 1<回车>name: collide`，没有 description（用 `printf -- '---\nx: 1\rname: collide\n---\n' > .agents/skills/other/SKILL.md` 写）。建完之后退出并重新打开桌面应用，再新建一个会话：Codex 按目录缓存技能列表，项目里原来没有 `.agents/skills` 时，不重启的话新建的会话里也可能一个都不列，`$collide` 就调不到，这一步就看不出要核对的事（`codex-cli 0.172.0` 的 app-server 上量到的，桌面应用里没有核对）。在新会话里发 `$collide 说出你读到的技能正文的第一行`，看完删掉这两个文件夹。
- 应看到：**要核对**：`$collide` 注入的是 `collide` 那一份，`other` 那一份 Codex 不加载，不算同名的第二份（#147；`codex-cli 0.172.0` 的 `skills/list` 只登记 `collide`、给 `other` 报 `missing field description`，桌面应用自带的 Codex 是否一样没有核对）。注入的不是它、或者说调不到的，照实写下。
- 做：在 Configured Project 里再建五个技能文件夹，各写一份 `SKILL.md`，正文一行写着文件夹名：`.agents/skills/d-tilde` 的 frontmatter 是 `name: d-tilde`、`description: ~`；`n-twice` 是 `name: n-twice`、`name: n-twice`、`description: Works`；`c-form-feed` 是 `name: c-form-feed`、`x: a<换页符>b`、`description: Works`；`t-alone` 是 `name: t-alone`、一行只有一个 Tab、`description: Works`；`c-dropped` 是 `name: c-dropped`、`x: a: b<垂直制表符>`、`description: Works`（换页符和垂直制表符用 `printf` 的 `\f`、`\v` 写，Tab 用 `\t`）。建完之后退出并重新打开桌面应用，再新建一个会话，理由同上一步：Codex 按目录缓存技能列表，不重启的话 `c-dropped` 也可能调不到。在新会话里逐个发 `$<文件夹名> 说出你读到的技能正文`，看完删掉这五个文件夹。
- 应看到：**要核对**：前四个 Codex 不加载，`$` 调不到，模型说没有这个技能；`c-dropped` 照常注入（#148；`codex-cli 0.172.0` 的 `skills/list` 对前四个分别报 `missing field description`、`duplicate field name`、`control characters are not allowed`、`found a tab character that violates indentation`，桌面应用自带的 Codex 是否一样没有核对）。哪个和这里说的不一样，照实写下。

## 10. 卸载，再装

- 做：运行 `node <检出>/plugin/cli/codex.ts uninstall`，退出并重新打开桌面应用，在一个会话里打开标签页菜单。
- 应看到：输出逐行说移除了注册、Deck 写的 `agents/openai.yaml`、生成的配置技能和 Deck 的钩子；安装之后没改过 `hooks.json` 时，它和安装前逐字节相同，备份不在了。**要核对**：重启后菜单里没有 Matt Deck。
- 做：再运行一次 install，重启桌面应用，不去终端。回到丙（已经发过消息的会话：新会话发第一条消息之前开出的标签页尚未关联到项目，发了消息钩子又可能已经记下一次调用），不发消息，从菜单打开 Pane（重启后不发消息也打得开，#68 第 6 步；橙色提示出现的话，在这时做 8.8 里钩子提示那一项，做完关掉旁白），再发一条 `$implement #<编号>`（另一个可执行的 Task），然后点“刷新”。
- 应看到：**要核对**：发消息之前，Pane 上的橙色提示重新出现（install 写回钩子时忘掉之前收到的调用，#77）。Codex 的信任记录是否还认：认的话钩子照常运行，刷新后 Task 在“进行中”、提示消失；不认的话 Task 不登记、提示还在，这时终端里的 `codex` 应要求再审查一次（#77、#110）。
- 做：不认的话，最后在终端里运行一次 `codex`，在钩子审查里再信任 Deck 的钩子，重启桌面应用，免得走完清单之后钩子不跑。
- 应看到：终端里出现 Deck 的钩子的审查，信任之后 `config.toml` 的 `[hooks.state]` 里有它的记录（同 1.3）。
- 做：在平常用的那份检出里运行一次 `node <平常的检出>/plugin/cli/codex.ts install`，重启桌面应用。走到这里，注册和 `~/.agents/skills/matt-deck-configure` 指的都是专门的检出，不换回来的话，删掉专门的检出之后 Codex 就起不来 Deck 服务。钩子已经在，install 不动它，信任不受影响。走完之后 Deck 是装着的；准备之前它不在 Codex 里的话，想恢复原样就再运行一次 `node <平常的检出>/plugin/cli/codex.ts uninstall`。
- 应看到：install 说“Deck 的钩子已经在 … 里，没有改动。”，“注册和配置技能指向的是 …”那一句写的是平常的那份检出。
- 做：准备里重跑过配置、换了 Skill Source 的话，把它改回原来那份：在 Configured Project 里新建会话，发 `$matt-deck-configure`，配置技能问是否修改时选修改，Task Source 照原样，Skill Source 选准备里抄下的那一份（本机找到的插件和目录都在候选里）。候选里没有它的话，手工把 `.matt-deck/config.json` 里的 `skillSource` 改回抄下的那一段。没重跑过就跳过这一步。
- 应看到：`.matt-deck/config.json` 里的 `skillSource` 和准备里抄下的那一段一样，`taskSource` 没变。这之后 Claude Code 里“执行”预填的又是改之前的写法，Codex 的 Pane 里“执行”等照准备里说的停用，都和走清单之前一样。
- 做：删掉准备里放的链接：`~/.agents/skills/<技能名>` 上为各个技能各放的一个，和 `~/.claude/skills/implement`。只删清单放的，原来就有的不动，`~/.agents/skills/matt-deck-configure` 也不动：它是 install 写的实目录，不是链接。不删的话，`~/.agents/skills` 里的留在这台机器上所有 Codex 项目里，`~/.claude/skills/implement` 让所有项目的 Claude Code 都多出一个 `/implement`。删掉之后，项目的 Skill Source 靠这些链接才是 Codex 找得到的那一份的，Codex 的 Pane 里“执行”等又会停用（见准备）；Skill Source 原本就是目录的，Claude Code 里点“执行”预填的 `/implement #<编号>` 又不登记 Occupancy，和走清单之前一样。
- 应看到：`ls -la` 那几个路径都已不在，原来就有的还在，`~/.agents/skills/matt-deck-configure/SKILL.md` 还在。
- 做：准备里记下 Deck 之后还有别的钩子、想回到原来的顺序的话，把 `~/.codex/hooks.json` 的 `UserPromptSubmit` 改回抄下的顺序，在终端里、在 Configured Project 的目录里运行一次 `codex`，在钩子审查里把它们再信任一遍，重启桌面应用。没记下就跳过这一步。
- 应看到：`UserPromptSubmit` 的顺序和准备里抄下的一样，审查里列出的钩子都已信任。

## 11. 收拾

- 做：删掉准备里新建、1.5 配置过的那个目录，它的 `.matt-deck/config.json` 跟着删掉。在桌面应用里归档各节新建的测试会话。走完之后，本机状态里测试项目大约留下十来个 Orphaned 的 Occupancy（各节登记过、会话已结束的），它们不会自己回到“可执行”，两个宿主的 Pane 会一直把它们显示在“进行中”里，标着 Orphaned：等归档的会话占用的也都标着 Orphaned（没写下结束记录的要过 3 分钟，之前动作只有“接管”），在 Codex 或 Claude Code 的 Pane 里对它们逐个点“释放”（见 8.5；第 10 节最后卸载了 Deck 的话，用 Claude Code 的）；也可以留着，只是之后在这个项目里它们一直占着“进行中”，不在“可执行”里。`implement` 触发之后，agent 在被停下之前可能已经在测试项目里动过东西：在 Configured Project 里运行 `git status`、`git branch`，在测试仓库里看有没有新开的 issue、分支或 PR，再决定要不要收拾。
- 应看到：那个目录已不在；测试会话不在会话列表里；释放了的话，Pane 的“进行中”里不再有这些 Orphaned 的 Task；测试项目和测试仓库里没有留下不想要的改动。**要核对**：宿主把对这个新目录的信任记在哪里（1.5 第一次打开时信任的），删掉目录后那条记录留不留，没有记录看过；可以在 `~/.codex/config.toml` 里找带这个目录路径的那一段（如 `[projects."<路径>"]`），找到了、确认是它的话可以手工删掉。

---

## 12. v0.4.0 托管分发、CI 矩阵与就地升级验收清单

对应 [ADR-0008](adr/0008-codex-managed-plugin-distribution.md)（GitHub Release 零依赖发布归档、`~/.matt-deck/plugin` 托管目录、`scripts/install-codex.sh` 一键安装、`codex.ts status`/`update`/`uninstall`）以及 GitHub Actions Node `22 / 24 / 26` CI 矩阵。本节可独立于第 1–11 节按顺序执行。

> **安全边界（严格遵循 `AGENTS.md`）**
> 1. **演练一律使用隔离 `HOME`**：第 12.2 与 12.3 节所有手工运行 `scripts/install-codex.sh`、`plugin/cli/codex.ts`、`plugin/cli/main.ts` 或 `plugin/server/main.ts` 的命令，必须绑定临时目录 `HOME="$(mktemp -d)"`，**绝不触碰**本机真实的 `~/.matt-deck`（尤其是 `~/.matt-deck/deck.sqlite`）、`~/.codex`、`~/.agents` 与 `~/.claude`。
> 2. **真实宿主验证先记基线、只动测试项目**：第 12.4 节在真实 `ChatGPT.app` 与 Claude Code 中实测前，先记录当前 `codex.ts status` 与 `~/.codex/hooks.json` 的 SHA-256；演练仅使用测试用的 Configured Project，结束后释放测试 Occupancy 并按需恢复原配置。
> 3. **只按精确 PID 停进程**：本节中手工启动的本机回环 mock HTTP 服务或任何 Deck 服务进程，退出时一律只执行 `kill "<pid>"`，**严禁**使用宽泛的 `pkill -f "server/main.ts"` 等模式，以免误杀其他会话或测试进程。
> 4. **清理临时目录**：演练结束后删除所有 `mktemp -d` 建出的目录。

### 12.1 远端 CI 矩阵（Node `22 / 24 / 26`）与必需门禁核对

- **做**：
  1. 在目标发版分支或 `main` 提交上核对 GitHub Actions `CI` workflow（`.github/workflows/ci.yml`）运行结果，并在本机跑完包含 Claude Code 插件测试的完整门禁：
     ```sh
     gh run list --workflow ci.yml --limit 5
     gh run view <run-id>
     npm run check && npm test
     ```
  2. 在 PR checks 或仓库分支保护规则中核对必需检查项名称。
- **应看到**：
  - `CI` 的三个 macOS 矩阵任务 `Node 22`、`Node 24`、`Node 26` 全部通过（各自完成 `npm ci`、`npm run check`、`node --test 'tests/*.test.ts'`）。
  - 聚合门禁任务 `Type check & Node tests` 通过，且与 `Protect main` 分支保护规则要求的状态名一致。
  - 本机 `npm run check && npm test`（覆盖类型检查、全部 Node 测试、私有路径规则与 `claude plugin test plugin`）全部通过。

### 12.2 Release 归档（`matt-deck-plugin-v<version>.tar.gz` + `SHA256SUMS`）校验与裸副本验证

- **做**：
  1. 在仓库根目录执行发版前本机打包预演（场景 A），或发版后直接下载已发布的 GitHub Release 资产（场景 B）：
     ```sh
     STAGE_ROOT="$(mktemp -d)"
     STAGE_DIST="$STAGE_ROOT/dist"
     mkdir -p "$STAGE_DIST"
     RELEASE_TAG="v0.4.0"

     # 场景 A（发版前，当前检出的三处版本号已对齐 0.4.0）：本机打包并执行内置 --verify
     node scripts/package-plugin.ts --out "$STAGE_DIST" --tag "$RELEASE_TAG" --verify

     # 场景 B（发版后，替代上面一行）：直接从 GitHub Release 下载两个资产
     # gh release download "$RELEASE_TAG" --dir "$STAGE_DIST" \
     #   -p "matt-deck-plugin-${RELEASE_TAG}.tar.gz" -p "SHA256SUMS"
     ```
  2. 核对 `SHA256SUMS`、归档条目卫生，并在仓库外独立目录 + 隔离 `HOME` 下运行裸副本冒烟：
     ```sh
     ARCHIVE="matt-deck-plugin-${RELEASE_TAG}.tar.gz"
     (cd "$STAGE_DIST" && shasum -a 256 -c SHA256SUMS)
     cat "$STAGE_DIST/SHA256SUMS"

     # 校验仅含普通文件与目录（- / d），不含符号链接、硬链接、node_modules、.git、._* 或测试文件
     tar -tvzf "$STAGE_DIST/$ARCHIVE" | awk 'substr($1,1,1) != "-" && substr($1,1,1) != "d" { print; err=1 } END { exit err }'
     tar -tzf "$STAGE_DIST/$ARCHIVE" | grep -E '(^|/)(node_modules|\.git|tests|__tests__|\.DS_Store|\._[^/]+)(/|$)|\.(test|spec)\.[^./]+$' \
       && echo "FAIL: forbidden entry" || echo "OK: archive entries clean"

     # 解压到独立目录，在无仓库外层 node_modules 的隔离 HOME 中执行只读冒烟
     EXTRACT_DIR="$STAGE_ROOT/extract"
     ISO_HOME="$STAGE_ROOT/home"
     EMPTY_WS="$STAGE_ROOT/workspace"
     mkdir -p "$EXTRACT_DIR" "$ISO_HOME" "$EMPTY_WS"
     tar -xzf "$STAGE_DIST/$ARCHIVE" -C "$EXTRACT_DIR"
     BARE_PLUGIN="$EXTRACT_DIR/matt-deck-plugin"

     HOME="$ISO_HOME" node "$BARE_PLUGIN/cli/codex.ts" status ; echo "status_exit=$?"
     (cd "$EMPTY_WS" && HOME="$ISO_HOME" node "$BARE_PLUGIN/cli/main.ts") ; echo "inspect_exit=$?"
     ls -la "$ISO_HOME"

     rm -rf "$STAGE_ROOT"
     ```
- **应看到**：
  - `plugin/.claude-plugin/plugin.json`、`plugin/server/main.ts`（`serverInfo.version`）、`plugin/codex/pane.html`（`appInfo.version`）与 Release 标签 `v<version>` 四处完全一致；若走场景 B，另确认 GitHub Actions `Release` workflow（`.github/workflows/release.yml`）已成功上传且仅含 `matt-deck-plugin-v<version>.tar.gz` 与 `SHA256SUMS` 两个资产。
  - `shasum -a 256 -c SHA256SUMS` 输出 `matt-deck-plugin-v<version>.tar.gz: OK` 且退出码为 `0`；`SHA256SUMS` 仅含一行标准两空格格式记录。
  - `tar` 审计显示唯一顶层目录 `matt-deck-plugin/`，全部条目为普通文件或目录，无 `node_modules`、`.git`、测试文件、符号链接或本机私有路径。
  - 裸副本下 `cli/codex.ts status` 退出码为 `1`（`安装模式：unregistered`，`原因码：unregistered`），`cli/main.ts` 退出码为 `1`（输出合法 JSON `"configured": false`），且 `$ISO_HOME` 中**未创建** `.matt-deck` 或 `deck.sqlite`。

### 12.3 隔离 `HOME=$(mktemp -d)` 生命周期演练（一键安装 → `status` → `update` 零宿主写入 → `uninstall`）

> 全程在临时目录 `$ISO_HOME` 中进行，**绝不触碰**本机真实 `~`。下面提供发版前可用的本机回环 mock HTTP 演练（方式 A）与发版后直连 GitHub Release 的演练（方式 B）。

- **做（方式 A：本机回环 mock HTTP 演练 `v0.3.9` → `v0.4.0` 完整升级链路）**：
  1. 在仓库根目录构建两版临时归档并启动本机 `127.0.0.1` mock HTTP 服务（记下精确 `$MOCK_PID`）：
     ```sh
     REHEARSE_ROOT="$(mktemp -d)"
     ISO_HOME="$REHEARSE_ROOT/home"
     DIST_OLD="$REHEARSE_ROOT/dist-old"
     DIST_NEW="$REHEARSE_ROOT/dist-new"
     SRC_OLD="$REHEARSE_ROOT/plugin-old"
     SRC_NEW="$REHEARSE_ROOT/plugin-new"
     MOCK_PORT_FILE="$REHEARSE_ROOT/mock.port"
     mkdir -p "$ISO_HOME" "$DIST_OLD" "$DIST_NEW"

     cp -R plugin "$SRC_OLD"
     cp -R plugin "$SRC_NEW"
     REHEARSE_SRC_OLD="$SRC_OLD" REHEARSE_SRC_NEW="$SRC_NEW" node --input-type=module -e '
       import fs from "node:fs";
       import path from "node:path";
       const stamp = (dir, ver) => {
         const mf = path.join(dir, ".claude-plugin", "plugin.json");
         const j = JSON.parse(fs.readFileSync(mf, "utf8"));
         j.version = ver;
         fs.writeFileSync(mf, JSON.stringify(j, null, 2) + "\n");
         const sv = path.join(dir, "server", "main.ts");
         fs.writeFileSync(sv, fs.readFileSync(sv, "utf8").replace(/(\bserverInfo\s*:\s*\{[^{}]*?\bversion\s*:\s*)(["\x27])[^"\x27]+\2/, (_, p, q) => p + q + ver + q));
         const pn = path.join(dir, "codex", "pane.html");
         fs.writeFileSync(pn, fs.readFileSync(pn, "utf8").replace(/(\bappInfo\s*:\s*\{[^{}]*?\bversion\s*:\s*)(["\x27])[^"\x27]+\2/, (_, p, q) => p + q + ver + q));
       };
       stamp(process.env.REHEARSE_SRC_OLD, "0.3.9");
       stamp(process.env.REHEARSE_SRC_NEW, "0.4.0");
     '

     SRC_OLD="$SRC_OLD" DIST_OLD="$DIST_OLD" SRC_NEW="$SRC_NEW" DIST_NEW="$DIST_NEW" \
     node --input-type=module -e '
       import { packagePlugin } from "./scripts/package-plugin.ts";
       await packagePlugin({ pluginDir: process.env.SRC_OLD, outDir: process.env.DIST_OLD, tag: "v0.3.9", verify: false });
       await packagePlugin({ pluginDir: process.env.SRC_NEW, outDir: process.env.DIST_NEW, tag: "v0.4.0", verify: false });
     '

     REHEARSE_DIST_OLD="$DIST_OLD" REHEARSE_DIST_NEW="$DIST_NEW" MOCK_PORT_FILE="$MOCK_PORT_FILE" \
     node --input-type=module -e '
       import http from "node:http";
       import fs from "node:fs";
       import path from "node:path";
       const dirs = { "0.3.9": process.env.REHEARSE_DIST_OLD, "0.4.0": process.env.REHEARSE_DIST_NEW };
       const server = http.createServer((req, res) => {
         if (req.url === "/releases/latest") {
           res.writeHead(302, { Location: "/releases/tag/v0.4.0" });
           return res.end();
         }
         const m = /^\/releases\/download\/v(0\.3\.9|0\.4\.0)\/(matt-deck-plugin-v\1\.tar\.gz|SHA256SUMS)$/.exec(req.url || "");
         if (m) {
           res.writeHead(200);
           return res.end(fs.readFileSync(path.join(dirs[m[1]], m[2])));
         }
         res.writeHead(404);
         res.end("not found");
       });
       server.listen(0, "127.0.0.1", () => {
         fs.writeFileSync(process.env.MOCK_PORT_FILE, String(server.address().port));
       });
     ' &
     MOCK_PID=$!
     for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$MOCK_PORT_FILE" ] && break; sleep 0.2; done
     MOCK_BASE="http://127.0.0.1:$(cat "$MOCK_PORT_FILE")"
     echo "MOCK_PID=$MOCK_PID MOCK_BASE=$MOCK_BASE"
     ```
  2. 依次验证一键安装（钉选 `v0.3.9`）、`status`、升级前 `shasum -a 256` 快照、`update` 升至 `v0.4.0` 与幂等复跑、零宿主写入比对、手动检出护栏、`uninstall` 与收尾清理：
     ```sh
     # 1) 一键安装旧版 v0.3.9（隔离 HOME，清除代理变量直连本机回环）
     env -u HTTP_PROXY -u http_proxy -u HTTPS_PROXY -u https_proxy -u ALL_PROXY -u all_proxy \
       HOME="$ISO_HOME" NO_PROXY=127.0.0.1,localhost,::1 \
       MATT_DECK_RELEASE_BASE_URL="$MOCK_BASE" MATT_DECK_VERSION="v0.3.9" \
       sh scripts/install-codex.sh

     # 2) 只读 status 检查（应退出码 0，managed，v0.3.9）
     HOME="$ISO_HOME" node "$ISO_HOME/.matt-deck/plugin/cli/codex.ts" status ; echo "status_before_exit=$?"

     # 3) 放入占位 deck.sqlite，并记录升级前宿主文件与状态文件的 SHA-256
     printf 'sentinel-sqlite-state\n' > "$ISO_HOME/.matt-deck/deck.sqlite"
     shasum -a 256 \
       "$ISO_HOME/.codex/hooks.json" \
       "$ISO_HOME/.codex/config.toml" \
       "$ISO_HOME/.agents/skills/matt-deck-configure/SKILL.md" \
       "$ISO_HOME/.agents/skills/matt-deck-configure/agents/openai.yaml" \
       "$ISO_HOME/.matt-deck/deck.sqlite" > "$REHEARSE_ROOT/before.sha256"

     # 4) 执行就地原子升级到 latest（v0.4.0），再复跑一次确认已是最新零下载
     env -u HTTP_PROXY -u http_proxy -u HTTPS_PROXY -u https_proxy -u ALL_PROXY -u all_proxy \
       HOME="$ISO_HOME" NO_PROXY=127.0.0.1,localhost,::1 \
       MATT_DECK_RELEASE_BASE_URL="$MOCK_BASE" \
       node "$ISO_HOME/.matt-deck/plugin/cli/codex.ts" update
     env -u HTTP_PROXY -u http_proxy -u HTTPS_PROXY -u https_proxy -u ALL_PROXY -u all_proxy \
       HOME="$ISO_HOME" NO_PROXY=127.0.0.1,localhost,::1 \
       MATT_DECK_RELEASE_BASE_URL="$MOCK_BASE" \
       node "$ISO_HOME/.matt-deck/plugin/cli/codex.ts" update

     # 5) 验证 hooks.json 等全部宿主文件与 deck.sqlite 逐字节未改动，且无锁/备份残留
     shasum -a 256 -c "$REHEARSE_ROOT/before.sha256"
     HOME="$ISO_HOME" node "$ISO_HOME/.matt-deck/plugin/cli/codex.ts" status ; echo "status_after_exit=$?"
     ls -la "$ISO_HOME/.matt-deck"

     # 6) 验证从手动源码检出调用 update 在联网前即被拒（退出码 1）
     HOME="$ISO_HOME" node plugin/cli/codex.ts update ; echo "manual_update_exit=$?"

     # 7) 验证 uninstall 保留 ~/.matt-deck/plugin 且不触碰 deck.sqlite
     HOME="$ISO_HOME" node "$ISO_HOME/.matt-deck/plugin/cli/codex.ts" uninstall
     test -d "$ISO_HOME/.matt-deck/plugin" && echo "OK: managed plugin preserved"
     shasum -a 256 "$ISO_HOME/.matt-deck/deck.sqlite"
     HOME="$ISO_HOME" node "$ISO_HOME/.matt-deck/plugin/cli/codex.ts" status ; echo "status_after_uninstall_exit=$?"

     # 8) 仅按精确 PID 停止 mock HTTP 服务，再删除临时目录
     kill "$MOCK_PID" 2>/dev/null || true
     wait "$MOCK_PID" 2>/dev/null || true
     rm -rf "$REHEARSE_ROOT"
     ```
- **做（方式 B：发版后基于真实 GitHub Release 的隔离 `HOME` 演练）**：
  ```sh
  ISO_HOME="$(mktemp -d)"
  curl -fsSL https://raw.githubusercontent.com/x9ggg/matt-deck/main/scripts/install-codex.sh | HOME="$ISO_HOME" sh
  HOME="$ISO_HOME" node "$ISO_HOME/.matt-deck/plugin/cli/codex.ts" status ; echo "status_exit=$?"
  printf 'sentinel-sqlite-state\n' > "$ISO_HOME/.matt-deck/deck.sqlite"
  shasum -a 256 \
    "$ISO_HOME/.codex/hooks.json" \
    "$ISO_HOME/.codex/config.toml" \
    "$ISO_HOME/.agents/skills/matt-deck-configure/SKILL.md" \
    "$ISO_HOME/.agents/skills/matt-deck-configure/agents/openai.yaml" \
    "$ISO_HOME/.matt-deck/deck.sqlite" > "$ISO_HOME/before.sha256"
  # 若代理环境使用 HTTPS_PROXY，可附加 NODE_USE_ENV_PROXY=1；已有两版 Release 时可先钉选旧版再 update 升级
  HOME="$ISO_HOME" node "$ISO_HOME/.matt-deck/plugin/cli/codex.ts" update
  shasum -a 256 -c "$ISO_HOME/before.sha256"
  HOME="$ISO_HOME" node "$ISO_HOME/.matt-deck/plugin/cli/codex.ts" uninstall
  test -d "$ISO_HOME/.matt-deck/plugin" && echo "OK: managed plugin preserved"
  HOME="$ISO_HOME" node "$ISO_HOME/.matt-deck/plugin/cli/codex.ts" status ; echo "after_uninstall_exit=$?"
  rm -rf "$ISO_HOME"
  ```
- **应看到**：
  - 一键安装两步均成功（步骤 1/2 部署到 `$ISO_HOME/.matt-deck/plugin`，步骤 2/2 完成 Codex 注册、配置技能与钩子写入）。
  - 安装后 `status` 退出码 `0`、`安装模式：managed`、`原因码：none`，显示对应版本且末尾包含宿主运行态说明。
  - `update` 升级成功并提示无需重新信任钩子；再次运行输出 `已是最新版本 v0.4.0，无需更新。` 并以退出码 `0` 结束；`shasum -a 256 -c` 核验 `hooks.json`、`config.toml`、`SKILL.md`、`agents/openai.yaml` 与 `deck.sqlite` 全部 `OK`（**逐字节未改动**）；`$ISO_HOME/.matt-deck` 下无 `.plugin.lock`、`.plugin.prev` 或 `.plugin.staging.*` 残留；`status` 退出码 `0` 并显示新版本。
  - 手动源码检出调用 `update` 退出码 `1`，联网前即拒绝并给出 `git pull` + `install` 指引。
  - `uninstall` 退出码 `0`，移除 `[mcp_servers.matt_deck]`、Deck 生成的配置技能/策略与 Deck 钩子，输出明确提示托管副本保留在 `$ISO_HOME/.matt-deck/plugin` 且不影响 `deck.sqlite`；托管副本仍在、`deck.sqlite` 校验和不变；随后 `status` 退出码 `1`，显示 `状态：未注册（托管副本已保留）`、`安装模式：unregistered`、`原因码：unregistered`。

### 12.4 真实 Codex 桌面应用（`ChatGPT.app`）托管安装、就地升级与零回归验证

- **准备与基线记录**：
  1. 退出 `ChatGPT.app`，记录环境基线与当前安装快照（只读）：
     ```sh
     defaults read /Applications/ChatGPT.app/Contents/Info.plist CFBundleShortVersionString
     defaults read /Applications/ChatGPT.app/Contents/Info.plist CFBundleVersion
     codex --version
     claude --version
     node -v
     node ~/.matt-deck/plugin/cli/codex.ts status 2>/dev/null || true
     test -f ~/.codex/hooks.json && shasum -a 256 ~/.codex/hooks.json
     ```
  2. 备好一个 GitHub Issues Configured Project 与一个本地 Markdown Configured Project（可按 `docs/local-markdown-manual-checklist.md` 第 0.2 节建在 `mktemp -d` 下的临时本地仓库）。

- **12.4.1 托管模式一键安装与首次运行**
  - **做**：
    1. 执行免 `git clone` 一键安装（若要顺带实测两个真实 Release 间的就地升级，可先用 `MATT_DECK_VERSION=v<旧版本>` 安装，再到 12.4.2 升至最新；否则直接安装目标发布版）：
       ```sh
       curl -fsSL https://raw.githubusercontent.com/x9ggg/matt-deck/main/scripts/install-codex.sh | sh
       node ~/.matt-deck/plugin/cli/codex.ts status
       ```
    2. 如本机此前未在同一位置信任过 Deck 钩子，在终端运行一次 `codex` 并在 Hooks need review 中信任 Deck 的 `UserPromptSubmit` 钩子；随后打开 `ChatGPT.app`。
    3. 在 Configured Project 新建 Session，发一条普通消息，从标签页菜单打开 Matt Deck，再对“可执行”分组里的一个 Task 预填并发送 `$implement`（触发后停下回合），刷新 Pane；并在项目目录运行托管路径命令行排查 `node ~/.matt-deck/plugin/cli/main.ts`。
  - **应看到**：
    - `codex.ts status` 退出码 `0`（`安装模式：managed`、`原因码：none`）。
    - `ChatGPT.app` 能正常打开 Matt Deck Pane 且无橙色“钩子未生效”提示；`$implement` 正常登记 Occupancy 为“进行中 · 本 Session”；`node ~/.matt-deck/plugin/cli/main.ts` 正常输出 JSON。

- **12.4.2 就地升级（`update`）后免重新信任钩子并加载新版**
  - **做**：
    1. 记录升级前 `~/.codex/hooks.json` 与 `~/.codex/config.toml` 的 SHA-256，执行 `update`，再次核对 SHA-256 与 `status`：
       ```sh
       shasum -a 256 ~/.codex/hooks.json ~/.codex/config.toml
       node ~/.matt-deck/plugin/cli/codex.ts update
       shasum -a 256 ~/.codex/hooks.json ~/.codex/config.toml
       node ~/.matt-deck/plugin/cli/codex.ts status
       ```
       （注：代理环境需经 `HTTPS_PROXY` 访问时在 Node 22.21+/24.5+/26+ 附加 `NODE_USE_ENV_PROXY=1`；若只有单个已发布 Release，可用 `--version` 在两个可用标签间验证，或结合 12.3 的本地 mock 升级并在真实环境验证 `update` 零写入与幂等。）
    2. **不要**进终端运行 `codex` 重新信任钩子；直接退出并重新打开 `ChatGPT.app`。
    3. 在 Configured Project 的 Session 中打开 Matt Deck 标签页，确认新版已加载；再对“可执行”分组里的另一个 Task 发送 `$implement`（触发后停下回合），在 Pane 点“刷新”。
  - **应看到**：
    - `hooks.json` 与 `config.toml` 的 SHA-256 在 `update` 前后**逐字节完全一致**，`codex.ts status` 退出码 `0` 并显示升级后的目标版本，既有 `~/.matt-deck/deck.sqlite` 状态无损。
    - **要核对**：不经终端重新信任钩子、仅重启 `ChatGPT.app` 后，桌面应用加载新版 Deck 服务与 Pane 页面，Pane 顶部不出现橙色“钩子未生效”提示，新发出的 `$implement` 照常触发钩子并登记 Occupancy；另在终端运行一次 `codex` 也不会要求重新审查 Deck 钩子。

- **12.4.3 Claude Code 与双 Task Source 零回归**
  - **做**：
    1. 在 **GitHub Issues Configured Project** 中分别打开 Claude Code Pane 与 Codex 标签页 Pane，核对任务列表、`#<编号>`、详情页“在 GitHub 打开”、执行与跨宿主 Occupancy 同步；在项目目录运行 `node ~/.matt-deck/plugin/cli/main.ts`。
    2. 在 **本地 Markdown Configured Project** 中分别打开 Claude Code Pane 与 Codex 标签页 Pane，核对 `<feature>/<NN>` Task Key、详情页 Workspace 相对路径（无“在 GitHub 打开”）、`/implement` 与 `$implement` 登记 Occupancy 及跨宿主可见性；在项目目录运行 `node ~/.matt-deck/plugin/cli/main.ts`。
  - **应看到**：
    - Claude Code 插件运行、Pane 展示、`/implement` 钩子与 `deck_report` 无回归。
    - GitHub Issues 与本地 Markdown 两种 Task Source 在双宿主及托管 CLI 排查下均正常，双宿主经同一份 `~/.matt-deck/deck.sqlite` 共享 Occupancy 无异常。

- **12.4.4 验收后清理与恢复**
  - **做**：
    1. 在测试项目的 Pane 中释放本节登记的测试 Occupancy，归档或删除临时测试会话，清理临时测试仓库。
    2. 若日常使用本地源码检出开发，运行 `node <平常的检出>/plugin/cli/codex.ts install` 切回手动检出并重启 `ChatGPT.app`（`hooks.json` 已有 Deck 钩子时不改写，不影响信任）；如不再保留托管副本，可手动单独删除 `~/.matt-deck/plugin`（绝不删除 `~/.matt-deck/deck.sqlite`）。
  - **应看到**：`codex.ts status` 返回期望模式（`managed` 或 `manual`，退出码 `0`），真实 `~/.matt-deck/deck.sqlite` 未丢失既有数据，无临时目录或后台 mock 进程残留。

### 12.5 `v0.4.0` 验收记录模板（直接复制填写）

```markdown
已完成 `v0.4.0`（Codex 托管分发与 CI 矩阵）手动验收（对照 `docs/codex-manual-checklist.md` 第 12 节）。

- Release 标签 / 提交号：`v0.4.0` / `<sha>`
- Node 版本（本机）：`<版本>`
- Codex 桌面应用版本：`ChatGPT.app <版本号> (<构建号>)`
- `codex-cli` 版本：`<版本>`
- Claude Code 版本：`<版本>`
- 测试日期：`<YYYY-MM-DD>`

| 节号 | 验收项 | 结果 | 实测说明 / 证据 |
| --- | --- | --- | --- |
| 12.1 | 远端 CI Node `22 / 24 / 26` + `Type check & Node tests` 门禁 + 本机 `npm test` | 成立 / 不成立 / 没做 | |
| 12.2 | Release 归档 `SHA256SUMS`、条目卫生与独立裸副本冒烟 | 成立 / 不成立 / 没做 | |
| 12.3 | 隔离 `HOME=$(mktemp -d)` 一键安装、`status`、`update`（`hooks.json` 逐字节不变）与 `uninstall`（保留托管副本与 `deck.sqlite`） | 成立 / 不成立 / 没做 | |
| 12.4.1 | 真实 `ChatGPT.app` 托管一键安装、Pane 打开与 `$implement` 登记 Occupancy | 成立 / 不成立 / 没做 | |
| 12.4.2 | 真实 `ChatGPT.app` 就地 `update` 免重信钩子、重启加载新版且 `$implement` 照常登记 | 成立 / 不成立 / 没做 | |
| 12.4.3 | Claude Code 与 GitHub Issues / 本地 Markdown 双 Task Source 零回归 | 成立 / 不成立 / 没做 | |
| 12.4.4 | 测试 Occupancy 释放、临时目录与 mock PID 清理、本机环境恢复 | 成立 / 不成立 / 没做 | |
```
