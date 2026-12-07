# Agent Graph for DeepSeek Harness

[Agent Graph](https://github.com/jihe520/agent-graph) 在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（dsh）上的插件：把 git graph 当作主视图，每个会话挂在它所在的 worktree 上，状态实时可见。设计依据是仓库里的 [DESIGN.md](../DESIGN.md)。

English below.

## 能做什么

- 左侧栏多一个「Agent Graph」页面，打开应用时默认显示它（选项菜单里可以关掉）。
- 每个是 git 仓库的 workspace 画成一张 graph。同一个仓库的多个 workspace（比如主目录和某个 worktree 目录）合成一张。
  - 上面「现在」段：每个 worktree 一组，组里是在这个 worktree 工作的会话；需要你的排在最前。
  - 下面是提交历史：泳道、分支和 tag 标签、合并提交画成空心圈，已删除分支的历史用合并信息还原出名字。
- 会话状态在头像上：等你（琥珀色、光晕、感叹号）、完成（灰色、绿色对勾）、运行中（模型的颜色、旋转的弧）、空闲（灰色）。运行中的会话显示已用时间和当前在执行的命令；完成的会话显示最后一条回复的首句。
- 会话下面缩进列出它派出的子 agent（最多三层）：名字、状态、当前操作。子 agent 在泳道上是小圆点，在别的 worktree 工作时画在那条泳道上，用点线从父 agent 连过去。结束超过 30 分钟的收起；选项菜单里可以隐藏。
- 提交认得出是谁写的：dsh 的 agent 用你的 git 身份提交，host 会记下每次工具调用前后 HEAD 的变化，把这期间新出现的提交记到这个会话名下（子 agent 做的归子 agent）。这些提交按会话的模型着色，右侧是它的头像，子 agent 的还注明名字；点头像打开它的对话。没有记录的提交再看 `Co-authored-by` 和作者，都不是就算你的。
- 等你批准的请求，在行上直接「拒绝」或「允许一次」，不用打开会话。
- 点会话，右侧分栏打开 dsh 原生的对话界面，graph 保持可见；「在主界面打开」切回 dsh 的会话视图。
- 标题栏：项目切换和并排、「n 等你 / n 完成 / n 运行中」点一下跳到下一个、按模型筛选、着色方式（按模型 / 按分支）。
- 定位提交：在标题栏的「定位提交」里粘贴 sha 回车；或者在任意对话里选中一个 sha，在选区上右键，选「在 Agent Graph 中定位」。分支变基过、对话里提到的还是旧 sha 时，会定位到变基后的那个提交并说明；变基或 amend 时顺手改过提交信息也一样。
- 点 worktree 行或提交行聚焦这个分支（连同它的子 agent 所在的分支），其他内容变淡，再点一次取消；Esc 逐级退出：菜单 → 会话 → 聚焦 → 高亮。
- 「你 · 在这里」：你正在看的会话所在的 worktree 会标出你在这里（dsh 主界面打开的会话，其次是 graph 分栏里的）；只有你在的 worktree 排在没有 agent 的前面。列变窄时依次隐藏 sha、路径和领先/落后数。
- 图例（选项菜单里打开）说明每种标记、线型和当前着色方式下颜色的含义。
- git 快捷操作：右键 worktree 行、会话行或带分支标签的提交行，打开这个分支的菜单：提交、推送、合并到 main、变基到 main、移除 worktree、删除分支（没有 worktree 时）。
  - 每一项要么显示将要执行的 git 命令，要么置灰并写明最根本的原因（比如「有 agent 还在写」「有未提交的改动」「已经基于最新的 main」）。
  - 提交前可以改提交信息，默认是这个 worktree 里会话的任务标题；有新文件时先 `git add -A`。
  - 移除 worktree、删除分支、强制推送要再点一次确认。
  - 点击时 host 会重新读一遍仓库再判断，条件变了就不执行并显示新原因；合并或变基冲突会自动 `--abort`，仓库保持原样。执行后提示结果和实际执行的命令。
  - 完成的会话所在 worktree 的第一行带「合并」按钮，已合并的 worktree 带「移除 worktree」按钮，规则同菜单。合并即视为验收，该 worktree 里的会话不再算「完成」。
  - 你在 graph 上对某个分支做的操作，会出现在这个分支上的会话（含子 agent）的对话里，在输入框上方：比如「你把 fix/login 变基到了最新的 main · 3 分钟前」。worktree 合并或移除后，这里还会说明会话的工作已经结束及原因；移除了 worktree 的会话不再出现在 graph 的「现在」段里。dsh 自己的会话界面和侧边分栏里都能看到，点 × 收起。worktree 在 graph 之外被移除（比如你手动 `git worktree remove`）也会说明。

dsh 只运行自己的 agent，所以 DESIGN.md 里的「harness」在这里对应会话所用的模型系列（DeepSeek、Claude、GPT、GLM、Kimi、Qwen 等），各有颜色和字母头像。

## 读什么、写什么

- 平时只在你的 workspace 目录里执行只读的 git 命令：`worktree list`、`for-each-ref`、`log`、`diff HEAD --shortstat`、`ls-files --others`、`remote`。
- 只有你在菜单或行按钮上选的操作才会写仓库，命令和它在菜单里显示的完全一样，经 dsh 的子进程服务执行（和 agent 用的是同一个执行通道）。git hooks 照常运行。
- 不向别处发送数据（推送到你配置的远程仓库除外）。
- 注册一个会话 projection（`agentGraphActivity`），记录每个会话本轮的开始时间、最近一次工具调用和最后一条回复的首句。
- 你在 graph 上执行过的 git 操作（时间、分支、worktree、涉及的会话）存在 `$DSH_HOME/agent-graph/operations.json`，每个项目留最近 30 条、两周内的。
- 每个仓库检出过的 worktree 路径存在 `$DSH_HOME/agent-graph/worktrees.json`，用来认出在 graph 之外被移除的 worktree（它的目录已经不在了）。
- 定位提交时，如果已加载的历史里没有这个 sha，会在仓库里执行 `git log -1 <sha>^{commit}` 查它是否还在（变基后旧提交只剩对象）；没有 ref 还指向它时，再在所有 ref 的历史里找它变成的那个提交（作者时间和邮箱相同，提交信息或改动过的文件相同）。
- 每次工具调用开始和结束时，在会话所在目录执行 `git rev-parse HEAD`；HEAD 变了再 `git log` 看新提交。提交和会话的对应关系存在 `$DSH_HOME/agent-graph/attribution.json`（默认 `~/.dsh`），每个仓库只留最近 5000 条，按「作者时间 + 作者邮箱 + 标题」记，并记下它改动过的文件，所以 rebase、cherry-pick、amend 之后仍然认得；在工具调用之外改过提交信息的（reword、amend）按改动过的文件认。
- 浏览器 localStorage 里存视图偏好和「看过」记录（用来判断「完成」）。

## 安装

需要 dsh 0.2.2-rc.5 或更高的 0.2.x 版本，以及 git。

```sh
cd dsh
pnpm install
pnpm build
dsh plugin --profile web add ./     # 或者在 dsh 的「插件 → 添加插件」里选这个目录
```

移除：`dsh plugin --profile web remove @jihe520/dsh-agent-graph`。

## 还没做

- 对话里的提交不能直接点：dsh 自己渲染对话，插件没法给 agent 回复里的文字加链接，只能通过「选中 + 右键」或标题栏的输入框定位
- git 操作的说明在输入框上方，不是对话记录里的一条消息：dsh 不允许外部插件往会话记录里写东西。合并或移除 worktree 后会话也不会真的变成只读，只是说明原因：dsh 的输入框替换规则只能按会话本身的状态判断
- agent 本身不知道你在 graph 上做了什么：上面的说明只给你看，不会进入模型的上下文
- 提交归属的局限：插件装上之前的提交认不出来；agent 用 `cd` 到别的目录再提交的认不出来；agent 的一次工具调用进行中、你在同一个 worktree 里手动提交，会被算成它的

## 开发

- `pnpm dev`：监听改动并重新构建。浏览器端的改动会热更新；host 端（`src/host`）的改动要重启 dsh。
- `pnpm typecheck`、`pnpm test`（`node --test`，有几个测试会在临时目录里建 git 仓库）。
- 源码：`src/host` 是 Node 端（git 读取、`/api/agent-graph/*` 路由、projection、提交归属），`src/client` 是浏览器端（React，按 dsh 的规则只用宿主共享的 react 模块和 `--dsw-alias-*` 主题 token），`src/shared` 是两边共用的协议和泳道分配。

---

## English

A DeepSeek Harness plugin that makes the git graph the main view: every session sits on the worktree it works in, with its state live on its avatar. It implements the interaction model in [DESIGN.md](../DESIGN.md).

- Adds an **Agent graph** page to the left sidebar and opens it at startup (turn that off in the page's options menu).
- One graph per git repository behind your workspaces: worktrees with their sessions on top (whatever needs you first), commit history below.
- Session states: waiting for you, done, running (with the current command), idle. Done sessions show the first sentence of their final reply. Subagents are listed under the session that spawned them.
- Git operations you run from the graph show above the composer of the sessions working on that branch, in dsh's own conversation view and in the pane; after a merge or a worktree removal (from the graph or by hand) they also say the session's work is over. Locating a sha that a rebase, amend or reword replaced finds the commit it became.
- Commits made by dsh agents are told from yours: agents commit with your git identity, so the Host notes HEAD before and after every tool call and credits new commits to the session (a subagent's to the subagent). They take the session's model color and avatar; click the avatar to open its conversation. The record lives in `$DSH_HOME/agent-graph/attribution.json` and survives rebases, amends and rewords.
- Allow or reject a pending request right on the row. Click a session to open dsh's own conversation beside the graph.
- Status chips jump to the next waiting / done / running session; filter by model; color lanes by model or by branch. Click a worktree or commit row to focus its branch; the legend is in the options menu. The worktree of the conversation you are looking at is marked “You · here”; a narrow column drops the sha, then the path, then the ahead/behind counts.
- Locate a commit: paste its sha into **Find commit**, or select a sha in any conversation, right-click the selection, and choose **Show in Agent graph**.
- Git quick actions: right-click a worktree, a session or a branch label to commit, push, merge into main, rebase onto main, remove the worktree or delete the branch. Unavailable actions say why; available ones show the command they will run; destructive ones ask for a second click; the Host checks again before running anything and aborts a conflicting merge or rebase.

Outside the actions you pick, it only runs read-only git commands in your workspace directories, and it sends nothing elsewhere. Requires dsh 0.2.2-rc.5 or a later 0.2.x and git. Install with `pnpm install && pnpm build && dsh plugin --profile web add ./` from this directory.
