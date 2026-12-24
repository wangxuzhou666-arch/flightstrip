<div align="center">

# flightstrip

**每个 Claude Code session 一张纸条：它要做成什么、做到哪了、要不要你出手。**

[![npm](https://img.shields.io/npm/v/flightstrip)](https://www.npmjs.com/package/flightstrip)
[![license](https://img.shields.io/github/license/wangxuzhou666-arch/flightstrip)](LICENSE)
![macOS](https://img.shields.io/badge/macOS-supported-lightgrey)

**[在线试用演示](https://wangxuzhou666-arch.github.io/flightstrip/)** · [English](README.md) · 中文

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/hero-zh-dark.png">
  <img src="docs/hero-zh.png" alt="flightstrip 看板：顶上一排全局读数，session 分成工作、创业、学习、生活、工具五组排成格子，右边常驻内存排行" width="100%">
</picture>

</div>

```bash
npx flightstrip
```

浏览器会打开 `http://127.0.0.1:4317`。这台机器上所有的 Claude Code session 都会自己出现，不管是在 VS Code、终端里还是在后台跑。不用任何配置。

## 为什么做这个

同时开八个 agent，瓶颈就不在 agent 了，在你自己。

每个 session 都有自己的目标、做到一半的步骤、一个你早忘了的后台任务，还有藏在某处的 worktree。想知道它们的状态，只能一个个窗口点开往上翻。你的上下文比它们的先用完。

塔台管制员几十年前就解决了这个问题：每架飞机一张进程单（flight strip），上面只写够用的信息：这架飞机在干嘛、下一个该处理谁。flightstrip 给 coding agent 做的是同一件事。它不把所有东西都摆给你看，只给你统筹调度需要的最少信息。

## 一张纸条上有什么

<img src="docs/strip-anatomy-zh.png" alt="一张格子的标注图：状态、PR、名字、进展、后台任务或下一件待办、待办数、context 和内存" width="100%">

每个 session 是一个格子，格子一样高，一整面墙扫一眼就能看完：

- **目标**：这个 session 要达成的 2 到 6 件事，做完一件勾一件。格子上写做了几件、下一件是什么。
- **进展**：一句大白话说清现在做到哪了，不用去翻日志。
- **要你处理**：在等你回答的 session，或者后台任务失败了没人管的，在组里排第一。顶上的读数带会数出有几个，点数字直接打开第一个。
- **Context**：当前 context 有多大（和 VS Code 会话面板里的 tokens in context 是同一个数），对照你定的一条线（默认 400K）。到 75% 变琥珀色，过线变红。
- **内存**：这个 session 连同它起的所有进程（MCP、shell、后台任务）占了多少内存。
- **后台任务**：对话停了、但它放到后台的命令还在跑，这个 session 仍然算在跑，格子上写着是哪条命令、跑了多久。命令失败了没人管，格子上也会写明。
- **Worktree 和 PR**：这个 session 碰过哪些 git worktree，它的 PR 的 CI 状态。

点一个格子，详情从右边滑出来：完整的清单、过去 3 小时和最近动态，改名、退役也在这里。左边的格子一直看得见。

分组是自动的。你在新 session 里说了第一句话之后，Sonnet 会把它放进五组之一：工作、创业、学习、生活、工具。不用起组名，也不用拖，最先几句话说完以后就不会再换组。

顶上的读数带按状态数 session，并在本周额度旁边显示这台机器的 CPU、内存、交换区和磁盘剩余。

## 内存分给了谁

八个 session 加上它们的 MCP、测试和训练任务，很容易在你没注意时把笔记本的内存吃满。看板右栏显示内存去了哪：一根按应用和任务分段的条，下面是占得最多的几项，和活动监视器同口径（含被压缩和挪到交换区的部分）。

- session 起的大任务单独一行，写着是哪个 session 起的。**暂停**让它先停住，进度不丢，它就不再抢内存；**继续**接着跑，起它的 session 已经结束了也一样。**结束**让它自己退出，8 秒后还没退就给「强制结束」。
- 应用和其他程序可以结束。不在应用里的程序按进程树分行，两个互不相干的 `node` 服务是两行。结束一个装着 session 的应用（VS Code、终端）时，会说清要带走几个。系统进程、flightstrip 自己，以及 session 列表里找不到的 Claude Code 进程（比如用另一个 `CLAUDE_CONFIG_DIR` 启动的）都没有按钮。
- flightstrip 不会自己去暂停或结束任何进程。macOS 报内存吃紧时，面板标出建议先处理的那一项，flightstrip 暂停自己的模型调用直到缓过来；持续一分钟还会发一条通知，写明谁占得最多。

## 快速开始

```bash
npx flightstrip           # 启动看板并打开
npx flightstrip --demo    # 先用示例 session 看看效果
npx flightstrip setup     # 可选：让每个 session 自己维护目标清单
```

`setup` 会往 `~/.claude/settings.json` 加一个 `UserPromptSubmit` hook，加之前先备份并征求你同意。之后每一轮对话，hook 都会提醒 session 它的清单，session 做完一项自己勾掉。已完成的只列最近 3 条，更早的只计个数，长 session 的清单不会越积越长。`setup` 会把脚本复制到 `~/.flightstrip/bin/`，所以升级 flightstrip 后要再运行一次。`npx flightstrip uninstall` 可以移除。

想让看板在 macOS 后台常驻：

```bash
npm i -g flightstrip && flightstrip service install
```

## 原理

<img src="docs/how-it-works.svg" alt="Claude Code 把 session、后台任务和对话记录写进 ~/.claude，flightstrip 读取它们，把快照实时推给浏览器" width="100%">

- flightstrip 只读 Claude Code 本来就会写进 `~/.claude` 的文件：在跑的 session、后台任务，以及每份对话记录的末尾，增量解析。判断一个 session 的状态不需要调用模型。
- 服务只监听 `127.0.0.1`，没有浏览器标签页打开时就停止采集。只有内存告警一直在跑：每 30 秒读两个 `sysctl`。
- **目标和进展**由 Haiku 写，走你自己的 Claude Code 登录（`claude -p --model haiku`，不给任何工具）。对话内容只会发给这个 session 本来就在用的同一家模型服务，不会发到别处。每条总结大约 0.001 美元，每小时最多 90 次；只要有一次调用超过 0.02 美元，总结就停掉。
- **分组**由 Sonnet 挑，走同样的方式。它拿到的是 session 的标题、所在目录和你最先说的话（最多 3 条，每条前 800 字），只在这几条陆续进来时才会再问，所以每个 session 调用 1 到 3 次，每次大约 0.005 美元（旧版 Claude Code 没有 `--safe-mode`，最多会贵到十倍，升级就好）。每次开场都一样的定时任务只分一次。每小时最多 30 次；只要有一次超过 0.03 美元（上面说的旧版是 0.10 美元），分组就停掉。
- **想两样都关掉**，设 `FLIGHTSTRIP_BRIEFS=off`：不调用任何模型，所有 session 排在一起，装了 `setup` hook 的 session 仍然显示它自己写的清单。
- **本周额度**来自 Claude Code 自己：看板开着时，flightstrip 每 10 分钟运行一次 `claude -p /usage`，让 Claude Code 刷新它缓存的用量，不调用模型。内存吃紧时跳过这一轮；万一这条命令产生了费用，就永久停掉。
- **会写什么**：自己的数据放在 `~/.flightstrip`，包括 `write-token`（见下一条）。只有两个操作会碰到 Claude Code：给 session 改名，会在它的对话记录末尾追加一行标题，和 `/rename` 做的一样；退役一个正在跑的后台 session，会执行 `claude stop`。两种情况对话都会保留。在内存排行里暂停、继续或结束一项，会给它的进程发信号（`SIGSTOP`、`SIGCONT`、`SIGTERM`，只有点「强制结束」才发 `SIGKILL`）。
- **只有你的看板能动手**：每个改动（改名、退役、暂停、结束）都要带一个 token，服务端把它存在 `~/.flightstrip/write-token`，只有你能读。CLI 打开浏览器时把它放在链接里交给页面，从不打印出来，所以别的网页或程序就算连得上这个端口，也改不了任何东西。用别的方式打开的标签页（书签、`--no-open`、后台服务）点按钮时会提示；再运行一次 `flightstrip`，它会打开一个配好对的标签页。没有浏览器的机器上，打开 `http://127.0.0.1:4317/#t=` 后面接上这个文件的内容。

## 配置

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `PORT` | `4317` | 看板端口 |
| `FLIGHTSTRIP_CONTEXT_LINE` | `400000` | context 用量过这条线变红 |
| `FLIGHTSTRIP_BRIEFS` | `on` | 设为 `off` 关闭总结和分组，不调用任何模型 |
| `FLIGHTSTRIP_ALERTS` | `on` | 设为 `off` 关闭内存吃紧时的系统通知 |
| `FLIGHTSTRIP_LANG` | 跟随系统语言 | `en` 或 `zh`；看板上的切换按钮优先 |
| `FLIGHTSTRIP_STATE_DIR` | `~/.flightstrip` | 清单、总结、分组和缓存 |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude Code 存文件的位置 |

## 和同类工具的区别

- **[Claude-Code-Agent-Monitor](https://github.com/hoangsonww/Claude-Code-Agent-Monitor)** 是一个完整的控制室：完整对话、费用分析、启动 agent、支持多家工具。想看到所有东西时用它；当「所有东西都看到」本身成了问题，用 flightstrip。
- **[claude-squad](https://github.com/smtg-ai/claude-squad)** 在 tmux 和 worktree 里跑多个 agent，方便你在它们之间切换。它管理的是它自己启动的 session；flightstrip 看的是你已经开着的 session，不管在哪开的。
- **[ccusage](https://github.com/ryoppippi/ccusage)** 从本地记录统计 token 和费用。它回答「花了多少」，flightstrip 回答「做到哪了」，两个可以一起用。
- **`claude agents`** 是 Claude Code 自带的 session 列表。flightstrip 在它之上加了目标、进展、context 和分组。

## 环境要求

- Node.js 20 或更新版本，以及 Claude Code。
- macOS。Linux 应该能用，但还没测过。
- flightstrip 读的是 Claude Code 写给自己用的文件，不是公开 API。如果某次升级后纸条显示不对，请[提 issue](https://github.com/wangxuzhou666-arch/flightstrip/issues)。

## 改成你想要的样子

想换个样式，或者让纸条显示别的信息？直接 fork。代码不多，每种颜色都是一个变量。

```bash
git clone https://github.com/wangxuzhou666-arch/flightstrip
cd flightstrip && npm install
npm run dev:demo    # 用示例 session 启动，带热更新，地址 http://127.0.0.1:5317
```

[CONTRIBUTING.md](CONTRIBUTING.md)（英文）列出了看板上每一块对应哪个文件。欢迎提 PR 和 issue。

## 许可证

MIT
