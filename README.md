# Matt Deck

用 Matt skills 推进项目时，放在 Claude Code 对话旁边的任务 Pane。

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

- Node 22.18 或更高（23.x 需 23.6 或更高）。Deck 服务直接用 Node 运行 TypeScript 源码。
- `gh` 已安装并已登录（`gh auth status`）。Deck 通过它读写 GitHub Issues。
- 本机能访问 GitHub，`claude plugin` 从这里拉取插件源。

## 首次配置一个项目

Pane 只在 Configured Project 里出现，也就是仓库根目录有 `.matt-deck/config.json` 的项目。在项目里打开 Claude Code，运行：

```
/matt-deck:configure
```

配置技能会从仓库的 `docs/agents/issue-tracker.md` 预填 Task Source，在本机找出 Matt skills 供你选作 Skill Source，然后写出 `.matt-deck/config.json`。把它提交进仓库，配置就随仓库走。

最后它会问你，要不要在本项目的 `.claude/settings.local.json` 里加一条权限规则 `mcp__plugin_matt-deck_deck`，允许 Deck 服务的工具不再逐次询问。Pane 的每次读取都是对这些工具的调用；没有这条规则时，Session 里等人批准的权限钩子（例如 cmux 注入的）会让 Pane 每次读取都等上一两分钟。

之后新开一个 Session，Pane 会自动出现。

Skill Source 是目录时，Pane 的“技能”列出目录里的全部技能，包括不属于 Matt skills 的；只想看 Matt skills，就把 Skill Source 选成 Matt skills 的插件。这要先装上 Matt skills 的插件，它才会出现在配置技能的候选里；已经配置过的项目重跑 `/matt-deck:configure`，在配置技能问是否修改时选择修改。

## 在 Codex 桌面应用里使用

Codex 桌面应用（`ChatGPT.app`）里，Pane 在 Codex 的标签页里打开，读的是和 Claude Code 同一个 Task Source、同一份项目配置和同一份本机状态。前置条件和上面相同（Node、`gh`）。

### 安装

安装每个用户做一次。取一份本仓库的检出，运行：

```sh
git clone https://github.com/x9ggg/matt-deck.git
node matt-deck/plugin/cli/codex.ts install
```

它最多改四个用户全局的文件（Deck 的钩子已经在 `hooks.json` 里时不改它），另在改 `hooks.json` 之前写一份它的备份（见下面第四项），每改一个都在输出里说一句；真把钩子写进 `hooks.json` 时，还会忘掉本机状态里记下的钩子调用（见下面“钩子未生效的提示”）：

- `~/.codex/config.toml`：追加 `[mcp_servers.matt_deck]`，把 Deck 服务注册进 Codex，原有内容保留。注册写的是运行 install 的那个 `node` 的绝对路径，和这份检出里 `plugin/server/main.ts` 的路径。`node` 写哪个路径，看 `PATH`：
  - 写的是 `PATH` 里第一个绝对路径的、解开链接后就是这个 `node` 的条目，通常是指向它的链接，例如 Homebrew 的 `bin` 目录里的那个。
  - 真实路径所在的目录排在链接前面时，第一个这样的条目就是真实路径，写的是真实路径。
  - `PATH` 里没有哪个绝对路径的条目解开链接后是它时，也写真实路径，即 `process.execPath`。
  - fnm 这类版本管理器给每个 shell 一个 `PATH` 目录、经一个目录链接指到版本目录时，写的是经过这个目录链接的路径。

  install 的输出里“注册里的 node 是 …”那一句写明是哪个路径，和 `config.toml` 里的 `command` 一字不差。
- `~/.agents/skills/matt-deck-configure/SKILL.md`：生成配置技能 `matt-deck-configure`，内容只有一句，让 agent 照这份检出里的配置技能做。这个位置已有一份不是 Deck 生成的同名技能时，install 什么都不改，以退出码 1 结束。它带一行 Deck 的标记，Deck 认出它是自己生成的，Skill Source 里有它时也不把它当成 Skill Source 的技能：Pane 的技能列表里没有它，`deck_skills` 不列，`deck_skill` 说没有这个技能，两个宿主都一样（#87）。
- `~/.agents/skills/matt-deck-configure/agents/openai.yaml`：写上 `policy.allow_implicit_invocation: false`，Codex 只在你发 `$matt-deck-configure` 时用配置技能，不自己挑它来用；Codex 不认技能文件里的 `disable-model-invocation`。这里已有一份不是 Deck 写的（没有 Deck 那行注释）时，install 不改它，照常装好别的，在输出里说一句；这时 Codex 照那份文件决定什么时候用这个技能。早先装过、这里还没有这份文件的，重跑一次 install 就补上。
- `~/.codex/hooks.json`：在 `UserPromptSubmit` 上加 Deck 的钩子，排在原有的钩子后面。改之前把原文件备份成 `~/.codex/hooks.json.before-matt-deck`，权限不比原文件宽；原来没有这个文件就不备份。

注册是用户全局的，Matt Deck 的入口出现在这个用户的所有项目里；在未配置的项目里打开，Pane 只提示此项目未配置。项目自己的 `.codex/config.toml` 不能用来注册，见 [ADR-0006](docs/adr/0006-codex-via-mcp-app-thread-tab.md)。

再运行一次 install，注册和配置技能重写一遍，已经在的钩子不动。下面几种情况要重跑：

- 这份检出挪了位置或更新了。注册和配置技能指向的是运行 install 的那一份，输出里“注册和配置技能指向的是 …”那一句写明是哪一份。
- 注册里的 `node` 路径没了，例如用 nvm 这类版本管理器装的 node 换了版本，或者注册经过的是 fnm 这类每个 shell 一份的目录链接、这个链接被清掉了。这时 Codex 起不来 Deck 服务，Pane 打不开。
- 早先装过、`~/.agents/skills` 里还没有 `matt-deck-configure` 的。

更新 Deck 之后还要重启桌面应用：宿主在一次运行里缓存 Pane 的页面，不重启拿到的仍是旧的。

### 信任钩子，再重启

装完还要两步，install 的输出里也会写：

1. 在终端里运行一次 `codex`。启动时出现 Hooks need review，在钩子审查里信任 Deck 的钩子（`UserPromptSubmit` 上调用 `matt_deck` 的 `deck_prompt_submitted` 的那一个）。
2. 退出并重新打开 Codex 桌面应用。

为什么要这两步：

- 钩子要用户信任一次才运行。桌面应用不提示，没信任的钩子只是不跑，要在 Codex 的终端界面里信任。钩子不跑时，发出的 `$implement` 不会登记 Occupancy。Deck 不替你写信任记录。
- 注册之后只新建会话打不开 Pane，要重启桌面应用。

Codex 把信任记在 `~/.codex/config.toml` 的 `hooks.state` 里，按钩子在文件里的位置和内容的哈希记，位置或内容变了就要重新信任。Deck 写进去的钩子内容固定，升级 Deck 也不改它；你在 `hooks.json` 里挪动了钩子（例如在 `UserPromptSubmit` 上 Deck 的那一组前面加了一组），就再信任一次。卸载不删 `hooks.state` 里的记录。卸载再装之后 Codex 的信任还认不认，还没有在桌面应用里核对。

### 打开 Pane

新建一个会话并发出第一条消息，然后按 ⌘T 或点右侧标签栏的“＋”开新标签页，在“打开”旁的更多工具菜单里选 Matt Deck。用过一次之后，Matt Deck 出现在新标签页的快捷项里。

在未配置的项目里，Pane 显示“此项目未配置。”，点“配置这个项目”会把 `$matt-deck-configure` 填进输入框，由你发送；配置技能在 Codex 下跳过写权限规则那一步。Codex 下配置技能给每份 Skill Source 候选分别标出 Codex 用 `$ask-matt` 调不调得到其中的 `ask-matt`、用 `$implement` 调不调得到其中的 `implement`（判法见下，和这份 Skill Source 的 `deck_skills` 一致）：两个都调得到的排在最前，其次是只调得到 `ask-matt` 的。两份候选的 `ask-matt` 文件夹里是同一个文件、来源里叫 `ask-matt` 的和叫 `implement` 的技能文件（解开链接，不计先后）也都相同，才算一份，只列一次；否则分别列出，例如同一份 `ask-matt` 配不同的 `implement`（包括一边没有、一边多一份）（#139）。第一项是推荐项。重跑配置时，现有的 Skill Source 通常排在最前，同样分别标出两项；例外有两种，都是另一份排在第一、当推荐项，现有的那份留在它在候选里的位置（候选里没有它的，排在末尾），标着“现有的”：现有的两项不全调得到、候选里另有两项都调得到的（#134）；没有两项都调得到的候选时，现有的调不到 `ask-matt`、候选里另有调得到的（#115）。调不到的照列，由你选：调不到 `ask-matt` 的，选了它，“我现在该做什么”用不了；调不到 `implement` 的，“执行”和“接管”用不了；别的技能能不能“预填”各自看 Codex 调不调得到它。在 Claude Code 里配置过的项目不用再配，前提是它的 Skill Source 是 Codex 自己找得到的那一份。Codex 在它的技能目录（`~/.agents/skills`、`~/.codex/skills`，项目里的 `.agents/skills`、`.codex/skills`）里往下找技能文件：往下找到第 6 层，不进以 `.` 开头的目录，跟着指到目录的链接走，不跟指到文件的链接，读不了的跳过；找到的技能按技能文件 frontmatter 的 `name` 认，`name` 为空才用文件夹名（解开链接后的）；Deck 读 `name` 照 Codex 的九种读法，Skill Source 一侧列出名字、定调用名（两种宿主都是）和 Codex 一侧认名字用同一个读法（#146）；下面说的行尾注释、null、引号里只有空白、引号里的转义、引号里的裁和并这五种，和下面 #156 的四种，只在 `name` 的值两头除了空格和 Tab 没有别的空白（不换行空格、U+3000、U+FEFF 这类 JavaScript 会裁掉而 YAML 不裁的）时才用，两头有的，整个值照原来的读法读：不加引号时，从“空白加 `#`”起到行尾是注释，不算名字（`a#b` 的 `#` 前没有空白，照旧整段算）；块（`|`、`>`）下面顶格的 `#` 行是注释，块到这里结束，后面再有缩进的行也不接进块里（缩进的是文字的，Codex 本来就报不合法的 YAML、不加载，Deck 也照下面 #152 那一条算不加载；缩进的是 `#` 注释行的，Codex 照常加载），`description` 写成块时也一样，缩进的 `#` 行照旧接进块里；值是 `~`、`null`、`Null`、`NULL`（前后只去掉空格和 Tab：紧挨着不换行空格、U+3000 这类 YAML 不裁的空白时，它不是 null，名字是 `null` 或 `~` 本身），或者引号里只有空白（按 Rust 的空白规则），算没写，用文件夹名（加了引号的 `"~"` 照旧是 `~`）；单引号里的 `''` 读成 `'`，双引号里的 `\"`、`\\` 读成 `"`、`\`，YAML 认的别的转义（`\x41`、`\u0041`、`\U00000041`、`\n`、`\t`、`\ ` 这些）也照 YAML 解开，YAML 不认的（如 `\z`、`\xZZ`、代理项）整个名字照原来的读法、反斜杠原样（#156）。加了引号的名字解开这几种转义之后，两头再裁掉 Rust 当作空白的字符（空格、Tab、不换行空格、U+3000、U+0085 这些都算，U+FEFF 不算），中间连着的空白并成一个空格（只有一个、但不是空格的，比如一个 Tab，也换成一个空格），所以 `" q1 "` 认作 `q1`、`" q8  x "` 认作 `q8 x`、`"p1<Tab>a"` 认作 `p1 a`；64 个字符按裁完的数，裁完是空的算没写（#151）。#156 的四种里，转义那一种见上，另外三种是：合上的引号后面隔着空格或 Tab、或紧跟着是 `#` 注释的，名字是引号里的内容（`"c1" # c` 认作 `c1`），引号外是不换行空格这类、或跟着别的文字的照原来读；块头带注释或缩进数字的（`| # c`、`|#c`、`|2`、`>2-`、`|-2`，数字 1 到 9，和 `+`、`-` 哪个在前都算）当块读；块里缩进比内容浅的 `#` 行是注释、块到这一行结束（`name: |`、`    s1`、`  # c` 认作 `s1`）。这三种和上面的转义只在 Deck 按下面讲 description 时说的“简单写法”确认 Codex 加载这个文件时才用；确认 Codex 不加载，或者判不了（判不了不等于 Codex 不加载：例如另有一个流式字段 `z: [a]` 的，Codex 照常加载、按读对的名字调得到，Deck 照原来读、说调不到，这是少修），名字都照原来读。确认加载要求整段 frontmatter 都是 Deck 判得了 Codex 加不加载的写法（`name` 写成这四种也算在内；别的字段写成引号后跟注释、双引号里带转义、或者带数字或注释的块头的，整份判不了，名字照原来读，例如 `name: "x" # 名字`、`description: "做某事" # 说明`，Deck 仍说调不到），没有一行开头的空白里有 Tab（回车、U+0085、U+2028、U+2029 断开之后那一段开头的也算），也没有一行既有这几个断行符又有别的非空白字符；不是的，名字整个照原来的读法，免得把 Codex 不加载的文件当成调得到。另外，值结束之后又有缩进的文字行、Tab 开头的注释行，或者顶格的、Deck 不当字段的行（如 `x.y: 1`、`"x": 1`，YAML 其实当键，Codex 照常加载，Deck 少认一点）；块里有缩进不够的行、Tab 开头的行、行首或行尾挨着 U+FEFF 的行；没写缩进数字的块第一行上面有更深的空白行，或者块第一行上面的空白行里有断行符；块头或引号那一行里有回车、U+0085、U+2028、U+2029，或者别的行里有它们而不只是空白的：Codex 报不合法的 YAML 或 Deck 认不准，名字也整个照原来的读法。名字里有引号的，`$` 仍调不到。Claude Code 自己怎么读这几种写法没有核对，`/名字` 在 Claude Code 里调不调得到这几种技能也就没有核对。`description` 的行尾注释和 `~` 照原样显示。认 `name` 时 Codex 先把回车、U+0085、U+2028、U+2029 也当行界去解析，解析不了才按换行逐行读，所以 `name: actual<回车>description: Works` 这一行 Codex 认作 `actual`。Deck 只在切开之后整段 frontmatter 都是它读得准的简单写法时才这样认：每一段只能是只有空格的空行（有 Tab 不算）、注释（顶格或只用空格缩进的 `#` 行）、顶格的 `键: 值`，段里没有 YAML 不许的控制字符（如垂直制表符、换页符）；键只由字母、数字、`_`、`-` 组成，不超过 1024 个字符，没有重复，冒号后面是空白或什么都没有；值是普通文字或闭合的引号，不是块标量（`|`、`>`）、流式写法，没有转义，不加引号的值里没有“冒号加空白”、也不以冒号结尾，不以 `- `、单独的 `-`、`]`、`}` 开头；`metadata` 没有值，`name` 的值不是 `~` 或 `null`（`Null`、`NULL`）、不以 `#` 开头、不是引号里只有空白、后面也不跟 ` # 注释`，首尾没有空白、中间没有连着的空白（这几种 Codex 当空、当注释，或去掉首尾空白、把连着的空白并成一个；当空和当注释的几种，以及加了引号时的裁和并，Deck 按换行读时和 Codex 读法一样，见上，#146、#151；只是这一行本身被回车、U+2028、U+2029 断开时不一样：字段之间用这三种字符断开，或者引号里有它们的，Deck 按换行读不出这一行的字段，列的是文件夹名，Codex 认的是去掉注释、裁过的名字）；不是的，照原来按换行读（#143）。这样按片段认名字的文件，有没有 `description` 也按片段判：片段里没有 `description`，或者它的值为空、只有 Rust 认的空白（引号里只有空白也算），Codex 不加载，Deck 也算它不加载，例如 `x: 1<回车>name: collide` 而没有 description 的那份不算 `collide` 的另一份（#147）。Deck 列出技能和定调用名时仍按原来的读法：回车、U+2028、U+2029 断开的那一行不算字段，名字落到文件夹名；U+0085 断开的那一行整行算 `name` 的值。两种都和 Codex 认的不一样，于是 Codex 里找不到 Deck 要调的那个名字。有四种技能文件 Codex 不加载，`$` 调不到：整份文件不是合法 UTF-8 的（不合法的字节只在正文里也算，Deck 跳过它，接着找别的文件），没有 frontmatter 的（Codex 认的 frontmatter 是首行去掉首尾空白后是 `---`、后面有一行去掉首尾空白后也是 `---`、两行之间至少一行；文件开头的 BOM 不算空白，以它开头的文件 Codex 不加载），没有 `description` 或它只有空白的（空白按 Codex 用的 Rust 的规则：U+0085 算空白，U+FEFF 不算），名字（frontmatter 的 `name`，为空时是文件夹名）超过 64 个字符的（按 Unicode 码点数）。Deck 也不把这样的文件算作 Codex 找到的技能：Skill Source 里的技能自己是这样的文件，Deck 算 Codex 里找不到；同名的另一个文件是这样的文件，它不算另一份（#124）。没有 `description` 或它只有空白，除了上面按片段判的，Deck 只在整段 frontmatter 都是它读得准的简单写法时才这样断定：空行、注释、顶格的 `键: 值`（`name` 写成上面 #156 的四种也算）、明确归在上一个字段下的缩进续行；YAML 在回车、U+0085、U+2028、U+2029 处也断行：顶格的 `键: 值`、值不加引号、中间恰好夹着一处回车、U+2028 或 U+2029、断行两侧都是以字母或数字开头（汉字这类也算字母）、只由字母、数字和空格组成的文字，这样的行 Deck 不算字段，Codex 也不加载这样的文件（#140）。别的写法（带断行的文件切开之后整段都是读得准的写法的，不算在这里，按上面说的片段判，#147；断行后面接 `#` 注释、注释行里断行、两处断行之间只有空行这些，多半属于这种。其余的：显式键 `?`、流式映射 `{ }`、加引号的键、首个字段缩进、值里有转义、别的断行：断行后面接空格、Tab、`#`、`?`、`...` 等符号，断在值的开头，连着两处断行，值以 `!!str`、`&anchor` 这类开头，注释行或缩进行里断行，加引号的值里夹着回车、U+2028 或 U+2029，不加引号时断在 U+0085 之后还有内容；`description` 写了两次等）Deck 认不出，照常算有 `description`，其中有的 Codex 其实不加载，例如断行后面直接接 Tab（#133、#140）。还有五种 Deck 认得出、也算 Codex 不加载（#148、#152，对着 `codex-cli 0.172.0` 实测和它的 `parser.rs` 定的）：整段 frontmatter 是上面那种简单写法、`description` 不加引号的值正好是 `~`、`null`、`Null` 或 `NULL`（前后的空格和 Tab 不算）的，Codex 当它没写；同样是简单写法、顶格的 `name` 写了两次的（值是什么都算，空的也算）；同样是简单写法、有一行只有 Tab 和空格而且以 Tab 开头的；同样是简单写法、一个在自己那一行写了值的字段（不加引号的文字，或 `|`、`>` 这样的块头）后面出现顶格的 `#` 行，再往后、下一个顶格的字段之前，有一行缩进的、不是空白也不是 `#` 注释的文字的（只有空格、Tab 和回车、U+0085、U+2028、U+2029 这几个 YAML 当断行的字符的值算空、这样的行算空白；#152：YAML 在顶格的 `#` 行结束这个值，后面缩进的那一行接不上任何字段；字段的值是空的、后面缩进的是子项，照常加载；加引号的值后面跟缩进行，Deck 照常算）。这四种只在没有一行可能落在一个没结束的值里面时才断定：没有哪个字段的值是流式写法（`[`、`{` 开头），归在字段下面的缩进行（块标量的正文除外）里没有引号、`[`、`{`、`|`、`>`、`?`；有的话照常算，因为看着闭合的流式值里可能有没闭合的引号或把结尾括号注释掉的 `#`，YAML 会接着往下读，后面的 Tab 行或第二个 `name` 其实在这个值里面，Codex 照常加载。`description` 是 null、下一行缩进后还有空格和 Tab 以外的字符的（包括不换行空格、U+3000 这类 YAML 当文字的空白），YAML 把它接成 `~ …`，照常算有；缩进的注释行（`  # c`）不算，它是注释，不接到 null 上；frontmatter 里任何位置有 YAML 不许的控制字符的（U+0000 到 U+001F 里除 Tab、换行、回车以外的，U+007F，U+0080 到 U+009F 里除 U+0085 以外的，U+FFFE、U+FFFF），但垂直制表符和换页符只在同一行后面还有不是空白的字符时才算：Codex 解析失败后会把含“冒号加空白”的值加上引号再读一次，这时去掉行尾的空白，行尾的这两个字符也跟着去掉；那一行没被 Codex 改写（值里没有“冒号加空白”）时，它们留着，Codex 其实不加载，Deck 照常算。加了引号的 `"~"`、`'null'`，`nullable` 这类，照常算有；`~ # 注释`、在第一行、注释或引号值后面、块或 `metadata` 下面这类位置以空格开头再接 Tab 的空白行，Codex 其实也不加载，Deck 照常算；跟在不加引号的值后面的这种行 Codex 照常加载。别的 YAML 本身不合法、Codex 因此不加载的（例如 `description` 写成列表），Deck 认不出，照常算。Deck 照同样的找法和认法，这个名字只对上一个文件、解开链接后就是 Skill Source 里的那一份，才算同一份；对上的文件不止一份的，Codex 一份都不调，不论其中有没有 Skill Source 里的那一份，Deck 算“不止一份”（`deck_skills` 的 `copy` 为 `several`），Pane 说按名字调不到，要在 Codex 的技能目录里只留一份（#141）。Codex 的 `~/.codex/config.toml` 里停用了的技能文件，Codex 不加载，Deck 也不算 Codex 找到的：同名的两份停用了一份，剩下的那份照常算；停用的是唯一的一份，算找不到（#144）。Deck 不解析这份文件，按行认单独一行的 `[[skills.config]]` 表头和它下面的 `path = "<绝对路径>"`（解开链接后对上技能文件；路径里不能有 `.` 或 `..` 这样的一段，Codex 先按字面去掉它们再解开链接，Deck 的解法和它不同）或 `name = "<名字>"`，加 `enabled = false` 或 `enabled = true`，这是 Codex 自己停用技能时写的样子：等号两边各一个空格，值是写在一行里的字符串（双引号、单引号或三个单引号），条目里另外只许有空行和整行的注释；同一份技能有几条说到它（按文件或按名字）时，最后一条说了算，和 Codex 一样。多行字符串里的同样文字不算。整份文件里另有别的写法的 `skills`（内联表、点分键、`[skills]` 表、带空格或引号的表头、键里写了转义的，如 `[["\u0073kills".config]]`，缩进的或后面跟注释的表头），或者有一条 Deck 认不出（`~` 开头或相对的路径、有 `.` 或 `..` 一段的路径、值后面跟注释、等号两边空格不对、同一条既有 `path` 又有 `name`、缺 `enabled`），Deck 整份都当没有停用：认不出的那一条可能把技能重新启用；文件不存在、是目录、读不了或有不是 UTF-8 的字节，也当没有停用。项目里的 `.codex/config.toml` 里的这张表 Codex 不管用（项目受信任也一样），Deck 也不读。`codex --profile p` 会把 `~/.codex/p.config.toml` 叠在用户配置上，`-c` 覆盖也一样；Deck 只读 `~/.codex/config.toml`，看不到这一层：那里把一份停用的技能重新启用了，Deck 仍算它停用。名字里有 `A-Z`、`a-z`、`0-9`、`_`、`:`、`-` 以外字符的技能，`$` 调不到，Deck 算 Codex 里找不到。Skill Source 里有几份同名的 `ask-matt` 或 `implement` 时，“我现在该做什么”、“执行”和“接管”看其中 Codex 调得到的那一份（#139）。不是同一份的话，Pane 停用“执行”和“预填”（`ask-matt` 不是同一份时，“我现在该做什么”也停用），提示“重跑配置”：在 Codex 里重跑 `$matt-deck-configure`，选标为调得到的那一份。Codex 里有不止一份的，停用一样，提示的是在 Codex 的技能目录里只留一份，重跑配置不能恢复（#141）。重跑改的是项目的 `.matt-deck/config.json`，Claude Code 一侧读的也是它。不想改的话，在 `~/.agents/skills` 里给每个要用的技能（`implement`、`ask-matt`、每个要预填的技能）各放一个链接，放在 `~/.agents/skills/<技能名>` 上、指到 Skill Source 里那个技能的目录，也就不用重跑；同一个名字在 Codex 的别的技能目录里还有另一份文件的，算不止一份，仍调不到。链接放在 `~/.agents/skills/<技能名>/SKILL.md` 上、指到技能文件的，Codex 不跟，Deck 也不算。整个 `~/.agents/skills` 就是一个链接也算，但 install 会把生成的 `matt-deck-configure` 写进链接指向的目录（Skill Source 是插件缓存时就写进插件缓存），删掉链接它也留在那里，所以推荐给每个技能各放一个链接，不要把整个 `~/.agents/skills` 做成链接。这套找法是对着 `codex-cli 0.172.0` 实测和它的源码定的，桌面应用自带的 Codex 是否一样还没有核对，列在[手动检查清单](docs/codex-manual-checklist.md)里。

### 钩子未生效的提示

自 install 最近一次把 Deck 的钩子写进 `hooks.json` 以来，本机的 Deck 服务没在任何已配置的项目里收到过钩子的调用时，已配置项目的 Pane 顶部有一条橙色提示“钩子未生效，开始执行不会登记占用。”（在未配置时收到过钩子调用的那个 Session，配置完之后它的 Pane 上没有这条提示，见下面第一条），点“怎么做”是运行 `codex`、信任钩子、重启这三步。下面几种情况里，它和钩子实际能不能跑对不上：

- **首次配置之后别的 Session 里仍在**：未配置的项目里收到的钩子调用不写本机状态，只记在那个 Session 的 Deck 服务里。所以在一个 Session 里配置完，钩子跑着的话，这个 Session 的 Pane 上提示就消失；别的 Session 的 Pane 上，要等任一已配置的项目里发出一条消息，提示才消失。安装后已经在已配置的项目里发过消息的话，提示本来就不在。
- **卸载再装之后又出现**：install 把钩子写回去时提示通常会重新出现（那时本机状态正被写着、install 忘不掉之前收到的调用的话，就不出现），要在任一已配置的项目里发一条消息才消失，哪怕 Codex 的信任记录还认。
- **钩子没跑时提示也可能不在**：你手改了 `hooks.json` 让 Deck 的钩子换了位置，或在桌面应用开着时卸载再装，提示都可能不出现，而钩子可能要重新信任才跑。这两种情况照上面重新信任一次。

### 卸载

```sh
node matt-deck/plugin/cli/codex.ts uninstall
```

- `config.toml`：只移除 `[mcp_servers.matt_deck]` 和它下面的子表，别的内容不动。install 写这张表、隔开它的空行和原文件结尾补的换行时，跟着 Deck 的注册以外的第一个换行用 CRLF 或 LF，CRLF 和 LF 混用的也只看它；文件不存在、为空或 Deck 的注册以外没有换行时用 LF（#113）。Deck 的表在文件末尾时，隔开它的空行一起移除，文件逐字节还原，只是原文件结尾没有换行时，卸载后结尾多一个换行（#66）；表后面还有内容时，这行空行留下，成了和下一张表之间的空行，因为 Deck 分不清后来加的内容自带没带空行。
- 配置技能：只删 Deck 生成的那个 `SKILL.md` 和 Deck 写的 `agents/openai.yaml`，`agents` 目录和技能目录空了才删；不是 Deck 生成或写的，不动。这两个位置有一个是目录的，也不是 Deck 写的：不动它，输出说它是一个目录、没有动它，别的（注册、钩子、Deck 写的另一个文件）照常卸掉（#126）。
- `hooks.json`：安装之后没改过（按解析后的内容比，只改了空白和换行的也算没改过），就逐字节还原成备份并删掉备份。改过，就只摘掉 Deck 的钩子，备份留着，输出写明在哪里。没有备份时（安装前没有这个文件，或者备份后来没了，或者 Deck 的钩子是手写进去的），Deck 证明不了文件是它建的，只摘掉 Deck 的钩子、写回剩下的内容，不删文件：安装前没有 `hooks.json` 的，卸载后留下一个 `{}`（#109）。比较时键的顺序也算在内：只调换了键的顺序也算改过。

卸载之后重启桌面应用。卸载后入口是否消失，列在[手动检查清单](docs/codex-manual-checklist.md)里待核对。安装前没有 `config.toml` 时，卸载后会留下一个空的，`hooks.json` 也一样留下；`~/.agents/skills` 这类安装时新建的上级目录也会留下。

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

- 新会话发出第一条消息之前打不开 Pane。安装后没有重启桌面应用时也打不开：菜单里没有入口，或者打开后读取失败。这些界面由宿主画，Deck 不处理。
- Pane 要手动打开，自动出现的只是标签页菜单里的入口。重启桌面应用后标签页不恢复，要重新从菜单打开。
- 没有 Held Request，不显示会话是否忙碌。“我现在该做什么”和“执行”只把文字填进输入框，由你发送；推荐请求不能取消，Pane 也读不到回答原文，agent 没有调用 `deck_recommend` 时，Pane 等 10 分钟后停止等待。
- agent 调用入口工具时，消息流里会内嵌一个 Pane。它不是受支持的位置。

## 命令行排查

不打开 Claude Code，也可以在要排查的项目目录或其子目录运行：

```sh
node /path/to/matt-deck/plugin/cli/main.ts
```

把路径换成本仓库检出的实际位置。已安装的插件也包含 `cli/main.ts`，可直接用 Node 运行，无需安装依赖或构建；Node 和 `gh` 的前置条件同上。

命令输出格式化 JSON，包含：

- `workspace`、`configured`、`config`：识别到的 Workspace 和项目配置。
- `stateFile`：Deck 实际使用的本机 SQLite 文件绝对路径。尚未产生状态时文件可能不存在，检查不会创建它。
- `tasks.groups`：`ready`（可执行）、`inProgress`（进行中）、`blocked`（阻塞）、`done`（已完成）；Spec 和 Map 位于 `tasks.containers`，各自带有 `group`。
- `occupancies`：当前打开的 Task 的占用，包含 `task`、完整 `session` 和 `isOrphaned`，也包含 Spec 和 Map 的占用。

每次运行直接读取 Task Source，分组及 Orphaned 规则与 Pane 共用。检查只读，不登记 Session、更新心跳、释放 Occupancy 或迁移本机状态；已关闭 Task 的残留占用不展示，也不清理。旧版状态库尚未建立的表按空数据读取。

未配置时输出 `not-configured` 说明；Task Source 读取失败时，`failure` 的 `kind` 和 `message` 就是 Pane 收到的那一份原因，Pane 再把 `kind` 换成中文提示显示；配置和状态路径仍可查看。配置损坏或本机文件无法读取时，错误输出到 stderr。退出码为 `0`（成功）、`1`（未配置或读取失败）、`2`（参数错误）；`--help` 显示用法。
