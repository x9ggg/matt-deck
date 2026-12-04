# 编码规范

评审时对照的判断题。能用检查拦住的规则写成检查（`tests/conventions.test.ts`、`.githooks/pre-push`），不写在这里。

## 评审的条目怎么了结

- 在这次 diff 里、几行能改完的：推送前改掉。
- 不在这次 diff 里，但改变 Deck 的行为，或者缺一条守行为的测试：开票。
- 其余的（命名、注释、一两行的重复）：写进关闭评论。

## 测试落在三个接缝上

行为的测试只通过对外接口写：任务内核的行为经 Deck 服务的 `deck_*` 工具验证，Claude Code 上 Pane 的行为经引擎测试工具下的 Mod 验证，Codex 标签页里 Pane 的行为经假宿主下的页面验证。内核新增的行为因此先成为一个 `deck_*` 工具。别的入口（例如命令行）只测自己那一层：参数、输出、退出状态，以及它写的文件。

测耗时的测试量被测代码所在进程的 CPU 时间，不比墙上时间：页面测试量测试进程自己的（`process.cpuUsage()`），Deck 服务的量它那个子进程的（`tests/deck-service.test.ts` 的 `cpuMs`，用 `ps` 读）。墙上时间里还有机器忙时分给别的进程的时间。

命令行写文件失败的路径也在这一层测，失败在临时目录里造：`chmod` 造写不进去；`chflags uchg` 造“目录能写、预检通过，删这个文件却失败”；`sandbox-exec` 的 `deny file-write*` 规则造“预检通过，新建这个文件却失败”，规则里的路径先用 `realpath` 解开 `/var` → `/private/var`。权限类的在 root 下跳过，后两种不在 darwin 或 `sandbox-exec` 起不来时也跳过；测试结束前撤掉 `uchg`，不然临时目录删不掉。例子在 `tests/codex-install.test.ts`。

涉及整树替换或递归删除的命令（如 `scripts/install-codex.sh`、`codex.ts update`）在动手前必须递归校验待删目录树各级子目录的读、写与遍历权限（`R_OK | W_OK | X_OK`；POSIX `rename` 只看父目录可写，但随后的 `rm -rf` 需要各级子目录均可读可写可遍历，否则会留下半切换现场）。联网路径统一用本地 `127.0.0.1` 回环 mock HTTP 测，绝不出网，例子在 `tests/codex-managed.test.ts`。

Codex 的安装卸载写的 `config.toml` 由解析器守：`tests/codex-install.test.ts` 里经 `run`（或 `checked`）运行的每一次 install 和 uninstall，只要改了 `config.toml`，改写后的内容就要能被 `smol-toml` 解析，去掉 Deck 的注册之后还要和改写前相同。新的用例经 `run` 运行就带上这项检查；按字节写的断言只留给逐字节还原这类要求。`smol-toml` 和 jsdom 一样是仓库根目录的开发依赖。

假宿主下的页面（`tests/fake-host.ts`）：页面 `plugin/codex/pane.html` 原样载入 jsdom，`runScripts: 'dangerously'` 执行它唯一的内联脚本。页面窗口的 `parent` 换成另一个 jsdom 窗口，它扮演宿主：回应 `ui/initialize`，把页面的 `tools/call` 交给测试给的回答（回答还拿到页面的 `document`，测试由此读到调用还没回答时页面显示的内容；回答给 `undefined` 时宿主先不回这次调用，扮演 Deck 服务没有应答，测试之后可以用 `respond(请求, { result })` 回它），对打开链接的 `ui/open-link` 和预填用的 `ui/message` 分别照测试给的 `answerOpenLink` 和 `answerMessage` 回答，成功的结果或 JSON-RPC 错误，测试没给时回答成功（`{}`，#68 在桌面应用里测到的）；`answerMessage` 给 `undefined` 时同样先不回答，之后用 `respond(请求, 回答)` 回，记下页面发出的每条消息。测试给的回答（`answer`、`answerMessage`、`answerOpenLink`）同步抛错，或者 `answer` 返回 rejected Promise 时，宿主不回这次调用，把第一个错误交给下一个等页面安定的调用（`openPage()`、`click()`、`advance()`、`sleep()`、`notify()`、`show()`、`respond()`）抛出，只交一次（#108）；测试自己点击、之后再没有这样的调用的，错误由 `close()` 抛出。`sleep(ms)` 扮演机器睡眠或标签页被冻结：页面的时钟跳过 `ms`，其间不走任何定时器，之后每个到期的定时器各走一次，照浏览器醒来时的做法。`show()` 扮演宿主显示或隐藏标签页：改写页面 `document` 的 `visibilityState` 和 `hidden`，再派发 `visibilitychange`。已在真实桌面应用（`ChatGPT.app 26.1120.50957 (30866)`，自带 `codex-cli 0.171.0-alpha.13.2`，2026-11-30，#92）核对：切到同一 Session 别的标签页、切换到另一个 Session、收起标签页栏和最小化窗口四种隐藏均派发 `visibilitychange`（`hidden` / `visible`），且不重新加载页面。页面在标签页里自己滚动（#68 测到的），jsdom 不排版，所以滚动的位置由测试给：`scroll(y)` 是人把页面滚到哪里，`scrolled()` 读页面现在滚在哪里，页面的 `scrollY` 和 `scrollTo` 都落在这个位置上。假宿主不排版，不会像浏览器那样在页面内容的末尾截住滚动，所以 `onScroll` 在页面每次自己滚动时把当时的 `document` 交给测试，测试由此看出页面是不是先画出内容再滚。宿主的通知用 `MessageEvent` 发给页面，`source` 是这个宿主窗口。它像 Codex 一样把自己的外观（`light` 或 `dark`）写在页面根元素的 `data-theme` 上：握手完成之后写一次，外观变化时在发变更通知之前先写。jsdom 发出的请求（样式表、`@import`、脚本、框架、XHR、WebSocket）都经一个拦截器记下，不出网；它不请求图片，也不请求样式里 `url()` 的地址，这两样靠查页面源码守：源码里不出现 `src`、`srcset`、`href` 的赋值，也不出现 `url(`、`@import`、`@font-face` 和 `http:`、`https:`。测试读页面显示的文字和它发出的消息，看不到布局：贴顶这类只能读计算后的样式，真实的滚动在桌面应用里核对。jsdom 是仓库根目录的开发依赖，新检出先运行 `npm install`；插件本身仍不装任何包。

引擎测试工具的 `find` 按文档顺序给出第一个匹配。查询的 `in` 选的是另一个 Client 画的树，不能限定在一个已找到的节点下面。Pane 顶部各分组计数的图形排在动作栏前面，所以读动作栏里的某个节点，先按 `type` 和 `text` 找到动作栏，再走它的 `children`。

测试之间形状相同是有意的，不算 Duplicated Code。

## 原因由内核给，句子由展示它的一方写

读取失败时 Deck 服务回答 `{ kind, message }`。给人看的句子属于展示它的那一方：Pane 的措辞在 `plugin/hooks/pane.tsx`，带着只在 Pane 里成立的按键提示。别的入口原样给出 `kind` 和 `message`。

## 字符串的语言跟着读它的人

人在 Pane、toast 和命令行用法里读到的是中文。agent 和程序读到的是英文：工具的 `description`、`failure.message`、抛出的错误（`plugin/` 静态字面量另由 `tests/conventions.test.ts` 守门）、代码注释、提交信息。
