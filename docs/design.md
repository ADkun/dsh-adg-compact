---
title: dsh-adg-compact 模块设计
owner: adg
status: current
last_reviewed: 2026-12-28
---

# dsh-adg-compact 设计

这个插件把一段已经收工的对话折成一张笔记，原文进本地归档、随时可原样取回；顺带把过大的工具结果按形状削到模型读得动的大小。字节活在 Rust 进程里（`adgc`），判断活——折哪一段、发什么请求、什么时候提醒——留在 JS 插件里；两者只通过一条自定义帧协议通信。

## 职责与边界

负责：
- 自己算"能折哪一段"，不把区间选择交给模型（模型只给 `focus`）。
- 用一次模型请求写笔记，把原文写进本地归档：块号内容寻址，`unfold` 原样读回，`recall` 全文检索；图片/附件的归档坐标与摘要引用见 [design-images](design-images.md)。
- 四个自动动作：渐进升级提醒（软 → 半强制 → 强制三档；模型可用 `delay` 报进度、把第 2 次提醒推到阶段末尾）、临界强制折叠、会话静默后的闲置折叠（闲置预热折叠 / 闲置唤醒冷折叠，二选一）；并在输入框上方报这一次折叠的状态（正在摘要带秒数、折成多大、命中多少、没折成的原因——只报真等过模型的那次，几秒后自己消失），在输入框下方报这本会话的账（折了几次、裁了几次工具输出、省了多少 token；按会话累计、落归档库、重载后仍在；一次都没发生过就没有读数文字、只剩末尾那枚 `▾`——它仍是 skill 账本面板的入口（SkillReinject））。闲置预热折叠的缓存失效警告、预热与冷折叠的互斥闸门见 [design-idle-fold](design-idle-fold.md)。
- 在 `tools/post-execute` 里削过大的工具结果，只改模型看到的文字；被切掉的原文可暂存到独立的 `tool_spill` 存储（与折叠归档分表、分 payload 根），`unfold` 按块号取回。
- 在设置页提供更新卡，插件与内核各问各的：插件版本对着 Releases 比，内核版本对着插件版本比——内核过期可单独更新（下载与插件同一条发布线的内核，把运行中的内核换掉），插件自更新只替换安装副本的发布文件。
- 一个只读视图 `budget`：占了多少、归档多少、这次能折多少。
- 两个可选的用户命令 `/hotfold`、`/coldfold`：让人在输入框直接触发一次与 `fold` 工具相同的折叠，不带或带一句 `focus`；`hotfold` 走热路径（复用会话缓存前缀，与工具默认一致），`coldfold` 强制冷请求（规则作 system prompt、只带 span，不复用任何缓存——与自动冷折叠同一请求，只是由人触发而非闲置阈值）；只在宿主有 `commands` 服务时注册，缺席时六工具与自动行为照常。
- 官方压缩接缝 `ctx.compaction`：薄适配层（`lib/compaction-engine.mjs`）把平台的 CompactionEngine 契约接到与 `fold` 工具同一条折叠路径上，宿主与外部评测台得以按平台节奏驱动折叠；`compaction-basic` 为它整体让位（见核心数据模型的 CompactionEngine 小节）。

不负责：
- 不做第二个折叠引擎：`ctx.compaction` 适配层只是契约翻译，折叠语义、日志事件类型、笔记格式一律沿用 `fold` 路径；接缝包（`@deepseek-ai/dsh-compaction`）解析不到时引擎不注册，六工具与自动行为照常，日志记一行。`tool-result-pruner` 直接 `disabled: true`——同一段结果只该被一只手削、且只削一次。
- 不做请求级成本账（`acp_cache`）与消息号寻址（`mNNNNN`），两条都属范围外，见 [roadmap](roadmap.md)；不改工具结果的规范值，`tools/post-execute` 只换 `content`，`value` 原样交给程序化调用方。
- 不接管插件生命周期：自更新只替换安装副本的文件，不改 profile 依赖、不调用 pluginManager；何时重启 DSH 由人决定。内核更新是例外里的一小步——它换的是子进程，不碰宿主（I46）。
- 不信任远端字节：核心 zip 与插件 tgz 都必须先过校验（优先用 GitHub asset 的 `digest`，缺失时读 `SHA256SUMS.txt`），校验不过就不落盘。镜像只是取字节的通道，信任仍转移到镜像提供方。
- 不判断任务是否做完。提醒只说"在哪里折"，从不说"该收工了"。
- 不保证每一次请求都带齐平台注入：折叠区间吞掉的注入（技能目录、按需工具组说明、运行上下文、AGENTS.md）由各自的插件在下一步补发，当步请求里会缺席——机制与取舍见『依赖关系』的副作用小节。
- 不在折叠链路上做语义检索：`recall` 是字节级全文匹配，不调用模型。

## 依赖关系

平台包同一条版本线（`@deepseek-ai/dsh-*@0.2.2-rc.5`），都是跨仓库引用，按"包名 + 版本"指向，不复写其定义：

| 依赖 | 用途 |
| --- | --- |
| `@deepseek-ai/dsh-session@0.2.2-rc.5` | surface 投影、日志 append、工具结果改写的校验；折叠四件套是否合法由它裁定 |
| `@deepseek-ai/dsh-session-format-v3-to-v4@0.2.2-rc.5` | 日志关系校验 `assertReleasedV4Relationships`：折叠后会话能否再次加载由它说了算 |
| `@deepseek-ai/dsh-token-meter@0.2.2-rc.5` | 占用读数 `measure` / `contextPressure`、`estimateMessage`；影子计价按 `compaction/summary` 的 claim 折叠 |
| `@deepseek-ai/dsh-agent-loop@0.2.2-rc.5` | `agent/pre-step` 的时机（turn / step）与请求装配的形状 |
| `@deepseek-ai/dsh-llm@0.2.2-rc.5` | `generate` 流；`usage` 里的 `cacheReadTokens` 是"热路真的命中缓存"的唯一证据 |
| `@deepseek-ai/dsh-tools@0.2.2-rc.5` | 工具注册与 `PostToolDecision` 瀑布 |
| `@deepseek-ai/dsh-compaction@0.2.2-rc.5` | 官方压缩契约（`CompactionEngine` / `ManualCompactionError` / compact-checkpoint / 工具配对平衡检查）：动态加载，加载不到时引擎不注册、其余照常 |

被依赖：无（叶子，宿主按 `plugin/package.json` 的 bundle 与 package 字段挂载）。跨模块改动路由：要改日志事件顺序，先读本文件的 FoldRun 状态机与 `@deepseek-ai/dsh-session@0.2.2-rc.5` 的 surface 校验；要改工具结果改写方式，先读它的 `assertToolResultRewrite`。两份平台的校验都只接受本插件现在这种写法，读它是为了知道墙在哪。内部，提醒策略（`GrowthState`、渐进升级阶梯、`delay`）与措辞分居 `plugin/lib/reminder.mjs` 与 `plugin/lib/fold.mjs`，经注入的 measure 与 `state` 存储与内核解耦；详见 [design-reminders](design-reminders.md)。折叠请求与裁决（问内核 `plan` 的 `askPlan` 与解释答复的 `foldVerdict`）都收在 `plugin/lib/plan.mjs`：`foldSpan` 与只读 `budget` 共用同一份请求、数字与措辞，`merge_notes` 由表面上的笔记推出（不是调用方的选择）、`relax` 归调用方，措辞仍归 `fold.mjs`；`advice` 只由调用方决定（fold 说下一步、budget 不说）。七扇折叠入口共用的折叠门收在 `plugin/lib/fold-door.mjs`（按会话一把锁、装配 `foldSpan` 的入参、折叠落地后清基线并交闲置预热结果；为什么这么切见 [adr-0001](adr/0001-fold-door.md)）。 八个 Remote 服务的同一段注册协议（冻结方法表、typertRemote、ctx.provide 守卫与失败上报）只在 `plugin/lib/remote-service.mjs` 的 `defineRemoteService` 一处，index.js 的七段 onResult 闭包收成 `health.mjs` 的 `onProvide(key)`；会话日志的容错读取、最近 summary / `shadowedSeqs` hull 与 `kindOf` 只在 `plugin/lib/session-log.mjs` 一处，skill / stash / idle / fold / compaction-engine 共用它。

### 折叠对平台上下文注入方的可见副作用

本插件不生产任何平台注入，只改 surface。但一条注入随区间被 `surfaceOp: replace` 换成笔记后，注入方会在各自的下一步把它补回来——它们每步都在问"我上次发的那条还活着吗"，没有谁监听压缩事件：

| 注入方 | `source.kind` | 自检 |
| --- | --- | --- |
| 技能目录 | `skill-catalog` | 从最新往回扫自家消息，跳过已被阴影的副本，摘要与当前一致就不发 |
| 按需工具组说明 | `tool-manager-mcp-notice` | 同上 |
| 运行上下文 | `runtime-context` | 监听替换事件的 `sourceEventSeqs` 是否含自己那条，含则作废、下步重发 |
| AGENTS.md 指令 | `agent-instructions` | 同技能目录 |

- 补发回来的多是 update / override 形态（"the catalog changed… replaces every earlier list"、"it replaces earlier versions…"），内容一字未变——措辞归注入方，不是我们把内容改了。
- 当步的请求里，被吞掉的注入确实缺席：折叠排在本步 `agent/pre-step` 链末尾（先 `await next()` 再折），这一轮的注入早已定稿，下一步才补齐（说的是这里的平台注入方；本插件自己的 skill 重注入不同——它在同一个 `agent/pre-step`、`await next()` 之后补回，本步即进请求）。代价是一次请求少了技能目录与 AGENTS.md，换来整段历史被一张笔记顶掉；要消掉它只能动平台注入方，不在本插件范围。
- 判据（2026-12 一次真机会话的对照）：只被吞掉一条 `runtime-context` 的那次折叠，回来就只有它，另两条没被吞也没重发——若存在统一的"压缩后重注入"流程，那次应当全套回来。
- 回填成本：四条合计约 2.6k token（AGENTS.md 那条约 1.2k，最贵），对一次省下数万 token 的折叠可忽略。摘要请求里过滤掉别人的注入是另一件事，见 R9。
- 补发回来的 AGENTS.md 一定是全文：那条被折走的注入连着本插件的快照一起作废了（[design-instruction-diff](design-instruction-diff.md)），它在折叠后的第一次重发照旧是整份，之后的改动才重新走 diff。

## 核心数据模型

> 不变量编号 `I` 按对象各自计数，跨文档引用一律带对象名（如 `ToolSpill·I21`、`FoldPlan·I22`）；单写 `I21` 有歧义。

### Block（不可变值对象）

归档里的一截原文，写进去就不再变。

- 属性：`id`、`sha256`（列名沿用历史，里面存的是 blake3 摘要，别拿 `sha256sum` 去校验）、`raw_bytes`、`stored_bytes`、`line_count`、`first_line`、`created_at`、`session_hash`
- 不变量：
  - I1 内容寻址：`id` = `b` + blake3(压缩前字节) 前 10 位十六进制。同一字节序列永远同一个 id，重放同一段不会产生第二块。
  - I2 id 写入后不改写、不复用；块只增不减——唯一例外见 R24：会话被永久删除（本地日志已不存在）后其整卷归档才可清，仍存在的会话里块永不删。复用没有入口：内容寻址下同一段字节永远得到同一个 id，旧 id 也就永远指着同一次写入——判据见 testing-guide 的 M-3。
  - I3 取回不依赖索引：`fetch` 解压后按行起点重算偏移，索引受损也能读回原文。
  - I4 存储形态固定：SQLite 索引（`meta` / `sessions` / `blocks`）+ `payload/<id 去掉开头 b 之后的前两位十六进制>/<id>.zst`（`b0ab…` 落在 `payload/0a/`）。另有 `tool_spill` 表与 `payload-spill/` 根，只放可清理的工具输出暂存（见下方 ToolSpill），不进 `blocks`。

### ToolSpill（可清理的工具输出暂存）

被减重切掉的那截工具输出原文。它是**缓存**不是历史：源头可重算，过期即可丢。

- 属性：与 `Block` 同形状（`id`、`sha256`、`raw_bytes`、`stored_bytes`、`line_count`、`first_line`、`created_at`、`session_hash`），但写在**独立的 `tool_spill` 表**与**独立的 `payload-spill/` 根**下，绝不进 `blocks`。
- 不变量：
  - I18 内容寻址与 `Block` 相同（同一字节永远同一 `id`），但表与 payload 根都独立；`blocks` 的只增不删（I2 / R12）只约束 `blocks`，不约束 spill。
  - I19 检索与计数只看 `blocks`：`recall`（`search`）只扫 `blocks`，`budget` / `stats` 只数 `blocks`；工具输出永不进检索、不抬高占用数字。
  - I20 spill 块号是「尽力而为的缓存把手」：取不到就重算（重跑命令 / 带范围重读），与 `blocks` 的永久把手是两套承诺；整表可按龄清理（面板的「清理 n 天前」，见 R24）；清理绝不触碰仍存在会话的 `blocks`（会话被永久删除后整卷归档随 R24 一并清）。
  - I21 行内字符截断（把一行按字符切成头/尾）不可由更窄重读恢复——同一次读取只会得到同一次截断——因此必须暂存原文；暂存不可得（无 session 或写失败）时**原样输出整行**，绝不把不可取回的有损文本交给模型。整行省略（gap）不受此限：它仍可由更窄的重读或重跑恢复。

### Note（折叠笔记，不可变值对象）

折叠后留在会话里的那一条消息：既是给人看的摘要，也是给规划器的路标。

- 属性：正文（模型写的）、头（轮区间、消息条数、块号、行数、摘要时间）、取回提示（`recall` 先行定位、再 `unfold <块号>` 按 from_line/to_line 分段取；折叠块通常很大，禁直接整块 unfold）、`source.kind = compact-checkpoint`
- 不变量：
  - I5 笔记恒为 surface 上的一条 `user/message`，`source.kind` 恒为 `compact-checkpoint`；规划器据此识别已有笔记，默认永不跨过、永不重折——唯一例外是笔记区合并（见 FoldPlan 的 merge_notes）：此时新笔记头列出被吞每张笔记的块号，unfold 凭任一子块号仍能取回原始字节。
  - I6 笔记必须比被折区间小：估价 `after >= before` 就拒绝落地——为零收益付一次请求是纯亏。
  - I7 正文语言由区间文本判定，中文占比够高才写中文；语言不对的笔记会让之后每一步多付一次理解成本。

### FoldPlan（值对象）

一次规划的结果，或者拒绝的理由。

- 属性：`lower`（含）、`upper`（不含）、`tokens`、`bytes`、`reason`
- 不变量：
  - I8 起点只能落在 `user` 或 `assistant` 上：从工具结果开始会让它的调用留在区间外。
  - I9 区间不跨 `system` / `developer` 消息：撞上就在它之前收口，再从它之后另起一段。
  - I10 工具调用与结果必须配平：绝不把一对劈开；并行批次要按全部 call id 判。
  - I11 硬保护不随 `relax` 放开——system 头、`developer` 消息、**当前未结束回合**的真人 `user` 消息、工具配对；这里的「真人 `user` 消息」按 `source.kind` 判：`user`（slash 命令同此，或日志无 source）才算真人（同一回合优先取最后一条真人消息；只有该回合没有真人消息时，才退到投递型任务来源 `bot` / `skill-invocation` / `schedule` / `goal` / `user-question-reply` / `agent-message`；再次 `agent-instructions` / `user-approval`）。补充上下文（`insert-context`、`time-context` / `runtime-context` / `tmux-context`、`skill-catalog`、`system-prompt` 等）永不作为目标、绝不越过真人消息，只在该回合没有任何更高档消息时按最后一条 `user` 兜底保护；已有笔记默认也受保护（merge_notes 为假时绝不重折）；只要 surface 上存在笔记（merge_notes 为真，见下文「笔记区合并」）就把起点前移到第一张笔记之前、一次折尽全部笔记；软保护只有"最新 N 条消息"，强制折叠时放开。回合一旦结束，它的 `user` 目标就成可折的历史：规划器靠 `Tail` 判当前是否有开启回合——`Open(n)` 只保护第 n 回合的目标，`Settled` 表示全部可折，`Unknown`（调用方读不到回合事件）退回同样的分档、作用在整条表面上：优先最后一条真人消息，其次投递型任务来源（`bot` / `skill-invocation` / `schedule` / `goal` / `user-question-reply` / `agent-message`），再次 `agent-instructions` / `user-approval`，再无则最后一条 `user`。
  - I12 低于 `minFoldTokens` 不折：一次模型调用换不回这个体积就不值得。
  - I22 折叠只吞已结束的历史。若把已答完回合的目标也硬保护，被折区间就会停在一条"提案"上；而笔记以 `surfaceOp: replace` 追加为最新消息、排在那一回合之后，读者看到的是"已完成，后面却附一条说未做"的过期摘要。故保护范围只到未结束回合的目标，已结束回合连同其结论一起进区间。

笔记区合并（merge_notes）：只要 surface 上存在任何 checkpoint 笔记（token 之和 > 0），本次折叠就把 merge_notes 置真——起点前移到第一张笔记之前，把全部旧笔记连同其后的新对话折成一条更高层笔记，新笔记头登记被吞的每个子块号（unfold 仍能凭任一子块号取回原始字节）。这样旧笔记通常不会与新摘要并列留在 surface 上：旧笔记被吞掉、其过时内容被丢弃，下一个读者通常只看到一条最新的更高层笔记，杜绝「旧笔记与现状冲突、误导读者」。它不是独立触发器，只在本来就要折时发生，因此重折成本（缓存失效点前移、旧前缀重付）每次折叠按笔记体量付一次，可接受。唯一的退回：当受保护的最新目标（`Tail::Open` 的真人 user 消息）恰好夹在第一张与最后一张笔记之间时，没有一段连续区间能在不吃掉目标的前提下覆盖两侧笔记，本轮放弃合并、退回普通折叠（只折最后一张笔记之后的新对话），等目标离开后再并。已无任何阈值——旧条目的「笔记本数 ≥ 8」计数下限、`noteFoldRatio` 窗口占比阈值都删除，现在「有笔记就并」。区间被 developer / system 消息隔断时同样退回普通折叠（这些消息永不重写）。块按 R12 在会话存在期间永不删除（会话被永久删除后整卷归档随 R24 清）：过时信息不会被物理清除，但模型在 surface 上再也看不到它；`recall` 又优先返回当前会话、两段都按时间从新到旧并带时间戳（见对外接口），旧信息带时间戳、排在新的之后，一眼可辨，不再误导。

### FoldRun（生命周期型）

一次折叠从开始到收尾的完整过程。唯一入口是折叠门（`plugin/lib/fold-door.mjs` 的 `fold()`）：按会话一把锁（七扇门共用，同一会话同一时刻只有一次折叠能穿过，撞上的答 `busy`）、装配 `foldSpan()` 的入参、折叠落地后清一次提醒基线并把结果交给闲置预热；门里那一次折叠本身仍是 `foldSpan()`。

```mermaid
stateDiagram-v2
    [*] --> Planning
    Planning --> Refused: 规划器拒绝
    Planning --> Summarising: 有合法区间
    Summarising --> Archived: 笔记到手，块已落盘（尺寸与区间校验还没做）
    Summarising --> Aborted: 请求失败、超时、回空或归档失败
    Archived --> Aborted: 区间已变，或笔记不比区间小（还没写任何事件）
    Archived --> Aborted: 替换被平台拒绝（start 与 summary 已写，补 end）
    Archived --> Applied: start、summary、替换三件写成功
    Applied --> Closed: 收尾标记写成功
    Refused --> [*]
    Closed --> [*]
    Aborted --> [*]
```

每个状态"不是什么"：Planning 不是"决定要不要省钱"，只是算区间，折不折由调用者决定；Summarising 的产物只有笔记文本，此时会话一个字都没改；Archived 是"块已在盘上、surface 还没动"——这一段里失败会留下一个没人引用的块，替换被拒之前也只走到这里（start 与 summary 已是写下的日志事件，必须补 end）；Applied 是"三件都已写下、surface 已改"，撤回只能靠 `unfold`，还差一条收尾标记；Closed 与 Applied 的唯一差别是收尾标记是否写成功——折叠已经是真的，缺标记只记日志。

不变量：

- I13 四件套成对且相邻：`compaction/start` → `compaction/summary` → `user/message`（带 `surfaceOp: replace`）→ `compaction/end`。只有 summary 没有 start，平台会判日志损坏，会话下次打不开。
- I14 顺序固定：先摘要、再归档、最后替换。摘要失败不得留孤儿块。
- I15 **start 已写下之后**的任何失败必须再写一次带 `error` 的 `compaction/end`；悬挂的 start 会锁住之后所有折叠。start 之前就失败的（摘要失败、笔记不更小、区间已变）一个事件都不写——给没有 start 的日志补 end，平台会判"日志损坏"。
- I16 替换前校验区间每条 seq 仍在 surface 上，否则整次放弃、会话不动（此时归档可能已落块、没人引用；内容寻址下重折同一段会得到同一个块，不产生垃圾语义）。
- I17 `shadowedTokenCount` 必须用平台同一套启发式估值，不能用路由价：用路由价会让压力表系统性少算，一张图就差近千 token。

### KernelProcess（句柄型）

- 一个 stdio 子进程，答完一次请求就等下一次；状态机 `open → answered / failed`，failed 的码固定为 `SPAWN_FAILED` / `EXITED` / `TIMEOUT` / `BAD_FRAME` / `ABORTED`。
- 不变量：
  - I18 严格串行：一帧进、一帧出、按序；并发调用在客户端排队。
  - I19 超时（默认 120 s）或中断必须杀子进程，下一次调用重新拉起，不留楔子。
  - I20 二进制路径每次 spawn 重新解析：staging 可能刚换到新哈希的副本。

### StagedBinary（句柄型）

- 属性：内核二进制的运行副本——源路径、`sha256` 前 12 位、目标目录
- 不变量：
  - I21 内核必须从会话工作区之外运行：工作区里的可执行文件会以工作区受限身份被拉起，写 `~/.dsh` 一律"拒绝访问"，与代码无关。
  - I22 副本与源字节同哈希；源变了就换新副本。
  - I23 先写 `.part-<pid>` 再 rename，最多留 3 份旧副本。

### UpdateService（句柄型）

设置页那张更新卡背后的服务，宿主通过 Remote 通道调用；它只做版本检查、资产下载与安装副本替换，不碰会话。

- 属性：`typertRemote` 的 `serviceKey` 与 `namespace` 都是 `adgcUpdate`；四个零参方法 `status` / `checkUpdate` / `downloadCore` / `installUpdate`。两问两答：`checkUpdate` 只回答"插件有没有新版"（要联网），内核那一问由 `status` 在本地回答（要比的是磁盘上那份内核自报的版本），`downloadCore` 是两者共用的那一个动作——把与插件同一条发布线的内核校验后放进 `binDir`。 `status()` 报的不是"有没有二进制"，而是"这是哪一版内核"：`{ version, platform, arch, target, kernel }`，其中 `kernel` = `{ present, path, source, version, expected, state, fix }`——`version` 是内核自己 `--version` 报的版本，`expected` 是插件版本（内核与插件同 Tag 发布），`state` ∈ `ready` / `stale` / `missing` / `unknown` / `unsupported`，`fix` ∈ `download` / `pinned` / `none`。卡片的文字与那一个按钮全由 `state` / `fix` 决定，浏览器里不做版本比较；内核行还在版本下面印一行「来源 · 路径」（`targetRelease` / `downloaded` / `config` 等译成人话，长路径从头部整段省略、悬停给全），因为同版本的本地构建与下载对"点一下会不会变"的回答不一样。
- 不变量：
  - I24 任何下载的资产先按校验和比对（优先 GitHub asset `digest`，缺失时读 `SHA256SUMS.txt`），sha256 不符即失败、不落盘；一次失败的取数也只许说它真正是的那一种，判据是「状态 + 出处」：只有**直连** api.github.com 的 404 才是 `no-release`（这一版没发布）、403/429 才是 `rate-limited`（等一等就好），镜像的状态是镜像自己的事、永不是证据，无应答或只有镜像应答＝`no-network`（连不上）——把断网或镜像故障说成「还没发布」会把用户支去找一个不存在的 Release。`net.mjs` 把状态挂在错误上，`downloadAny` 直连应答优先并记下来路（fromDirect），`failedRelease` 据此翻成 reason；界面侧 `coreReasonText` 是设置页与提示条共用的同一张表，未知 reason 回 null 交给上层印原文，绝不猜。
  - I25 自更新只替换安装副本里发布过的文件：`bundle.source` 是 `link:` 或 `packageDir` 旁有 `.git` 时拒绝，开发树永不被覆盖。
  - I26 服务是可选挂载：宿主没有 `ctx.provide` 时不注册，插件其余功能照常。
  - I27 下载的核心只写进 `binDir`（`~/.dsh/state/dsh-adg-compact/bin`），在候选顺序里排在 `plugin/bin` 之后、`PATH` 之前。
  - I28 设置页更新卡不得直读 `ctx.remote.adgcUpdate`：自挂载命名空间在挂载完成前被 Cordis 代理拒绝（报 "without inject"），直读会让整个 `settings.section` 崩溃成空白；必须先 `$mount`、再经 `ctx.inject(['remote.adgcUpdate'])` 取命名空间交给卡片。
  - I44 内核版本以二进制自报（`adgc --version`）为准：文件在不在、文件名有没有哈希、插件 `package.json` 都不构成"内核是哪一版"的证据；读不出就报 `unknown`，绝不猜成"旧"或"新"。探测按"路径 + 大小 + mtime"记忆，改过的文件才重问一次；第一次问某条路径给足 10 秒（首次启动要等系统的镜像扫描），已答过一次沉默的路径只再等 2.5 秒、且一分钟内不重问——探测是宿主事件循环里的同步 spawn——问一次沉默可以接受（首次启动本来就要等扫描），被同一份沉默反复冻住不行；但绝不因为等不及而把一份好内核判成读不出。 I45 卡片与 spawn 路径共用同一个解析函数（`plugin/lib/binary.mjs` 的 `chooseKernel`）：下载的内核只有在**严格更新**时才顶替解析到的那份，相等、更旧、或任何一方读不出版本都保持原顺序——开发树的构建永不被同版本的下载悄悄顶掉；显式配置的 `binary` 路径排在最前且永不被顶替，此时卡片报 `stale` + `pinned` 而不给按钮（给了也是个不生效的按钮）。 I46 内核更新不需要重启 DSH：校验通过后先停当前内核进程（`Kernel.restart`，返回的 promise 等到子进程真的退出），再写 `binDir`，下一次调用按新文件 stage 并拉起；下载失败/校验不过则一次都不停——坏掉的下载不许换走一个能跑的内核；写文件时路径若被停内核那一刻别处重新拉起的子进程占住（EBUSY），就再停一次，最多三次，只有占用类错误（EPERM/EBUSY/EACCES）才重试，三次仍写不进则以 `reason:kernel-busy` 交出（文件属于别的进程，例如同一台机器上的第二个 DSH），其余写失败原样上抛——不去替一个磁盘满的写操作叫人关掉不存在的第二个 DSH；写盘之后服务再问一次解析器，写下的那份没成为会跑的那份就报 `takeover:false` 与真正在跑的那条路径，绝不把"下载成功"说成"内核已更新"。
  - I47 内核缺了或过期都不许静默：输入框上方那条提示条是用户能动手的唯一地方——只在 `state` 是 `missing` 或 `stale`、且 `fix === 'download'` 时出现（平台没有预编译内核、路径被配置钉死都不给按钮）；同一条位置只按状态换说法：没装＝红、动词「安装」，过期＝琥珀、动词「更新」并报出两份版本号——文案、动词、颜色全由 `kernelGap` 的返回值决定；**不自动下载**，唯一取数动作是用户点那个按钮，调的就是 `downloadCore`；安装中按钮禁用，成功后按状态自报「已安装」/「已更新」并在 6 秒后消失，`takeover:false` 时不消失、继续复查直到内核真的变新；失败按 `unsupported-platform` / `kernel-busy` / `no-release` / `no-network` / `rate-limited` / 其余说法给原因并把按钮按原动词还回来；叉掉即结束、不写存储；每 30 秒用 `status()` 复查，别处装好或换新的内核下一拍就撤掉——缺内核时不启进程，过期时探测按「路径 + 大小 + mtime」记忆一次（I44），两个状态里轮询都几乎免费；打开页面问一次 `status()` 的代价已知并认下。`unknown`（文件在、`--version` 答不出）不出现：宁可在设置页说明，也不在会话里喊「未安装」、更不猜它只是旧；PATH 上探测沉默按没有这份内核处理（沿用 I44/I45）。

### GrowthState 与渐进升级提醒

增长基线（`GrowthState`）与渐进升级提醒（软 → 半强制 → 强制三档，`delay` 把第 2 档往前拉到阶段末尾；半强制阈值是 `folding` 组的普通配置）的真相在不变量 I29–I31、I51–I54 与阈值公式里，见 [design-reminders](design-reminders.md)。阶梯状态与增长基线同存 `session_state.growth_json`。

### FoldNews（生命周期型）

输入框上方那条状态条读的东西：一次折叠的短记录，`idle → working`（摘要请求已发出）`→ done`（`folded` 折成了 / `unchanged` 没折成）。它是**广播，不是账本**——只活在宿主内存里、每会话一条、卸载即忘；折叠的持久凭证是会话里的笔记与归档块，绝不是它。

- 属性：`id`（= 本次 `compactionId`）、`phase`、`outcome`、`startedAt` / `endedAt`、`messages`、`before`、`after`、`block`、`model`、`warm`、`usage`、`turns`、`reason`。
- 不变量：I32 只在摘要请求真的发出后才记（规划即拒不记、不弹）；I33 只报算出来的数，拿不到就留 `null`、客户端降级——绝不印 `undefined`，绝不把"没报 usage"写成 0%；I34 命中率 = `cacheRead ÷ (input + cacheRead + cacheWrite)`，三项互斥，`warm` 只证明前缀原样重放、不证明命中；chip 只在服务商报了 usage 时出现（需求原话：没报就不显示、不许写成 0%）；一律如实写真实命中占比「缓存 X%」（含 0%），不按 60% 阈值把低命中改写成「未命中缓存」（2026-12-24 变更：低命中也是命中，把 14% 复用写成「未命中」会读成零复用、造成误会；`tone` 仍以 60% 分色提示低占比）——真实的新输入/命中/写入桶只在悬停账单里给；I35 进程内、可丢、不落盘、不写日志、不参与折叠决策；I36 不改变折叠日志语义，`start` 仍在摘要之后写（提前写会留悬挂 start 变压缩锁），I13 一个字节不动；I42 只在触发时出现：进入一个早已折叠完的会话，历史记录（含进入后那次补轮询）不重播，唯有新 `id` 的折叠才显示；关闭方式与所有无动作按钮的提示条同一条（I61）——点条身或点 × 都是关。

**`SessionStats`（会话台账，值对象）** 是它的反面：输入框下方那枚「折 x 裁 y 压 z」读的账，只增不减、按会话累计、落归档库（重载或重启后仍在；一次都没发生过就没有读数文字，只剩末尾那枚 `▾`，仍是 skill 账本面板的入口（SkillReinject））。属性 `folds` / `foldSaved`（落地折叠次数与省下的 token）、`slims` / `slimSaved`（确实变小的工具输出次数与省下的 token）、`segments` / `lossy`（被切短的块数、其中行内字符截断的块数，只给悬停账单用）；存归档库的 `session_stats` 表（`session_hash` 主键 + `stats_json`），内核 `state.get` / `state.put` 按可选 `slot` 分槽（缺省 `growth`，`stats` 指本表；五个槽的 wire 解码、JSON/文本编解码由 `plugin/lib/slot-store.mjs` 的 `createSlotStore` 写一处，「哪些槽可删」由它的 `clearable` 标志守住（当前只有 stash/skills 两处传 true）），`state.list` 整表按 `updated_at` 倒序取回，供新进程一次装填；`foldSpan` 落地后与 `tools/post-execute` 一轮削完时各记一次，首次 `adgcStats.latest()` 读库一次、之后进程内即真相源。不变量：I37 只记真正发生的动作（折被拒一次都不记、没变短的块不算裁）；I38 口径与横幅、上下文占用环同源（同一把平台启发式：折 = 同一次 `before − after`，裁 = 同一段文字被切前后的平台估计之差，内核的 `before/after` 只决定削多少、不直接进账；宿主没有平台 meter 时宁可不记，不拿另一把尺凑数）；I39 独立成表、独立成槽，绝不与增长基线共用一列（基线会被重锚下调、计数只增，挤进一个 blob 必有一方被悄悄覆盖）；I40 全程 best-effort（读不到就空账、写不进只记日志，绝不阻断折叠或工具返回，同 I35 那一条底线）；I41 旧内核不认这个槽时整个台账保持沉默（先发一次 `state.list` 探测，结果按内核进程终身缓存——一次拒绝即沉默到插件重载，宁可少一条统计也不赌第二次）：宁可一个读数都不给（统计条只剩入口的 `▾`），也绝不把计数写进 `growth_json`——旧内核的 `state.put` 会忽略 `slot`、直接覆盖增长基线；I43 版面不够宽就整条让位（宿主那行统计只有一行、不换行，宿主自己的读数会被省略号收窄：页面窄于 640px 时本条一律不渲染，绝不靠挤掉宿主的数来播自己的数；还没折过、只剩 `▾` 时同样守这条。阈值来自实测——1666px 页面上「折 1 裁 113 压 167.1k」一行占 535px（条 113 + 宿主两枚读数 154 / 171 + 占用环 61 + 三个 12px 间隔 36），加输入卡两侧各 16px = 567px 页面；长计数（折 101 裁 232 压 1.2M）约 600px，故取 640 留余量；常量在 `client.js` 的 `STATS_MIN_PAGE_WIDTH`，宿主没有 `window` 时按宽处理。已知边界：量的是页面宽而不是输入卡列宽——窄窗下人为钉开会话列表、或把聊天列调窄时，这一行会比页面更早吃紧）。

### CompactionEngine（句柄型）

`ctx.compaction` 背后的薄适配层（`lib/compaction-engine.mjs`）：把官方 CompactionEngine 契约（`@deepseek-ai/dsh-compaction` 接缝，动态加载；解析不到时引擎不注册，插件退回原样并记一行日志）接到 `fold` 工具与 `/hotfold`/`/coldfold` 同一条折叠门（`plugin/lib/fold-door.mjs` 的 `fold()` → `foldSpan()`）上。三个入口：`compactIfNeeded`——pressure 只在 `measure ≥ thresholdRatio × 窗口` 时折（窗口取 `llm.resolveModelInfo`，退到 meter 的 `contextPressure`，再取不到就报错不猜），context-overflow 低于阈值也强制折一次并 relax；每次触发至多两刀，仍超交给下一次触发。`compactNow` 走 `runMaintenance` 串行、折后 `sessions.flush`，失败按 `foldSpan` 打的 `foldStage` 归入契约六码（summary/shrink→`summary`，archive/commit→`commit`，changed→`changed`，同步拒绝或折叠门说忙→`busy`，取消→`cancelled`，flush 失败→`persistence`），预期之外原样上抛。`compactRegion` 折显式 surface 区间（边界过官方工具配对平衡检查）；`_resolveSpec` 供外部评测台预算对齐（`{ thresholdTokens, retainTokens }`）。

- I48 没有第二个折叠实现：引擎的一切入口最终走与 `fold` 工具同一条折叠门（同 `/hotfold`/`/coldfold` 的先例），四件套、归档、台账、状态条天然同一份。
- I49 no-op 零写入：压力未到、无可折区间、低于 `minFoldTokens`——返回 `null` 且一个事件都不写（I15 的 no-op 半条）；区间已变按契约**抛错**（`changed` / 原样上抛），同样零写入。悬挂 `compaction/start` 是压缩锁：三扇门入场即拒（手动路径报 `busy`）。
- I50 失败分类诚实：预期失败给契约的六个分类码，预期之外原样上抛；start 之后才允许补写带 `error` 的 end（I15），start 之前零写入。
- 决策记录：①触发阈值用新键 `thresholdRatio`（0.8）/`retainRatio`（0.16）而非复用 `forceFoldAt`——官方契约与外部宿主传的就是这两个键名与语义，复用旧键会把用户已设的值悄悄换个含义；引擎软阈值服务宿主契约，`forceFoldAt` 是插件自己的 pre-step 最后防线，二者语义独立、数值互不约束。②`compaction-basic` 整体禁用而非并存：契约规定每个 context 只加载一个引擎实现；`/compact`（属 `dsh-command-compact`，不在本 bundle）驱动 `ctx.compaction`，让位后驱动的就是本引擎，折出来同样写归档、可 unfold。③`forceFoldAt` 默认 0.9 下调为 0.8（2026-12-12 用户决策）：小上下文窗口的剩余空间可能小于下一步请求所需，硬顶太迟挡不住溢出，留两成余量。

## 对外接口
- 六个工具的 schema 与描述以 `plugin/index.js` 为准：`fold`（可选 `focus` / `release`，输出可带 `released` / `ignored`）、`unfold`（`block`，可选 `from_line` / `to_line`）、`recall`（`query`，可选 `limit` / `context_lines` / `cursor`）、`budget`（无参，输出末尾可带本会话 skill 账本行 `skills:`）、`delay`（`percent` 0–100，100 即「做完，直接 fold」、0 拒绝估值——报当前大阶段完成度，把第 2 次（半强制）提醒推到 `grown×100/percent`，每折叠周期最多一次、且只在软提醒之后用）、`stash`（`content` 字符串，空串清空；折前存、折后原样带回一次）；`recall` 命中先给当前会话（`blocks.session_hash == session_key(session.id)`）、再给其他会话，两段都按所属块 `created_at` 从新到旧（同一时间按 `block_id` 从大到小），同一块内的命中行号从大到小；`limit` 是整页的总条数预算，游标带阶段前缀（`c:` / `o:`）加块号与行号，翻页先翻完当前会话再进入其他会话；旧格式 `块号:行号` 游标不识别，直接忽略并从头部按新顺序重搜；无会话的检索按全局从新到旧；每条前缀 `[YYYY-MM-DD HH:mm:ss]`（本地时间），时间取自 `blocks.created_at`，无需新增存储。这六个工具的 `description` / `parameters` / `output.schema` 同时被 `plugin/test/plugin.test.mjs` 的 `TOOL_CONTRACTS` 逐字钉住（`scripts/gen-tool-contracts.mjs --write` 重出、无参则比对）：改文案或参数界必须过一次显式的快照更新，混不进重构。另有一条单测（`plugin.test` 的「the six tools keep their schemas inside the PTC type-generator subset」）守住关键字子集：这六个 schema 只能用 PTC 类型生成器支持的 JSON-Schema 关键字——`minimum` / `maximum` 这类越界关键字会让整个参数节点在 PTC 下塌成 `unknown`；因本插件以裸 `ctx.tools.register` 注册（只校验 `output.schema`、不校验参数），这是这条子集约束的兜底。
- 用户命令 `/hotfold` 与 `/coldfold`（可选，仅当宿主组合了 `commands` 服务才注册）：handler 复用与 `fold` 工具相同的折叠门（`plugin/lib/fold-door.mjs` 的 `fold()`），`rawInput` 去首尾空白即 `focus`（空则不带）；`hotfold` 不加额外选项（热路径，同工具），`coldfold` 传 `{ cold: true }` 走冷形状（不读闲置阈值，纯由人触发），两者与其余五扇门共用同一把「同会话只折一次」的锁（在折叠门里）。折成或拒绝都以 `success` 回报（拒绝附原因，等同 `/compact` 的空历史），抛错才是 `error`；不产生新事件类型，也不写折叠四件套之外的任何事件。它与平台 `/compact` 各自是一套独立压缩引擎，可同时注册、名字不冲突，但两者之间没有跨引擎互斥。
- 内核协议以 `crates/adgc/src/server.rs` 为准：帧 = 4 字节总长 + 2 字节头长 + JSON 头 + 载荷；`proto` = 1。方法十六个——`hello` / `ping` / `plan` / `slim` / `archive.put` / `archive.get` / `archive.has` / `spill.put` / `search` / `prompt.fold` / `stats` / `cleanup` / `state.get` / `state.put` / `state.list` / `state.delete`（`archive.get` 先查 `blocks`、未命中再查 `tool_spill`，两种块号都能取回；四个 `state.*`（get/put/list/delete）接受可选 `slot`：缺省 `growth`，`stats` 指会话台账，`idle` 指闲置警告，`stash` 指折前暂存，`skills` 指本会话的 skill 释放水位线（表 `session_skills`），`state.delete` 只删 `stash` 与 `skills` 两槽（消费即删行）、删其它槽报 `bad_request`；`cleanup` 收 `days` 与 `orphans`，载荷为换行分隔的存活会话 id，删孤儿会话整卷（含 `session_stash` 与 `session_skills`）与超龄 spill 及超龄 stash，回 `{orphanSessions, blocks, orphanSpills, agedSpills, orphanStash, agedStash, freedBytes}`）；失败统一 `{ok:false, code, message}`。头只能装小结果：`search` 的结果页一旦超出 16 位头能容下的量（约 32 KB 起）就改走载荷，头回 `{hits_in_payload:true}` 标记，客户端从载荷还原成同一页——检索无论多大都不会撑爆帧；`serve` 另设兜底，单响应头若仍超过 65535 字节则回 `{ok:false, code:"response_too_large"}` 而非殉进程。`search` 收可选的 `session`：给了就先回当前会话的命中、再回其他会话的命中，不给就按全局一段，两段都从新到旧（同一块内的命中行号从大到小）；游标为 `c:<块号>:<行号>` 或 `o:<块号>:<行号>`，旧格式 `<块号>:<行号>` 游标忽略并从头部重搜。
- 配置 30 个键，单一描述源在 `plugin/lib/config.mjs` 的 `CONFIG_KEYS`：服务端的 `DEFAULTS`、schemastery schema（`Config`）与 `resolveConfig` 都由它派生，设置页 `plugin/client.js` 的 `GROUPS`/`FIELDS` 由 `scripts/gen-config-fields.mjs` 从同一份生成（`plugin/test/config.test.mjs` 机检漂移）；设置页六组，显示顺序由 `plugin/lib/config.mjs` 的 `GROUP_ORDER` 一处说了算（折叠 → 技能重注入 → 工具结果减重 → 闲置折叠 → 存储 → 高级，含一个默认折叠的「高级」组，装 `protectMessages` / `noticeStep` / `retainRatio` / `instructionDiff` / `instructionResyncEvery` 这些平时不动的旋钮；展开态在 DSH 存活期保持）加一个总开关；提醒三档的主线旋钮都在默认展开的「折叠」组（软首阈值 30% / 上限 80k、半强制阈值 60% / 上限 30 万、强制折叠 80%），说明挂在标签后的 `?` 气泡里。其中 `slimSpillSkipTools` 是「免暂存工具列表」：命中它的工具只裁剪、不暂存原文，默认 `read, glob`（源头本地、可廉价重得），留空表示全部暂存；该键的 `?` 提示原样列出默认值，便于误删后加回。`slimSkipTools` 是「免减重工具列表」：命中它的工具整条结果原样透传——不裁剪、不暂存、不加把手；默认空，本来就受保护的不写进值里（本插件六工具、`skill`（整份任务指令）、报错与非零退出、检索类、非文本结果），只在 `?` 提示里列出。`percent` 键存 0..1，表单按百分数显示、最多两位小数（0.102 显示成 10.2，重打屏上的数不算改动）；空串只在默认值也空时才落 `unset`，默认值非空的键（免暂存列表）留空是一个真值。页脚三键 保存 / 放弃修改 / 还原默认：还原默认两段式确认（4 秒不点自动收回），第二击把每个字段填回描述源给的默认值（表单显示单位）——只改表单不发请求，按「保存」走现有差量生效（与当前一致的键不重写）；有高级组的键要变时先把那块展开，免得默认值被盲签；页脚提示跟表单脏不脏分两句（有差量说按「保存」生效，全一致说无需保存），手改、放弃修改、保存都收回确认态。设置页另有「清理」面板（`CleanupCard`）：一个「清理 n 天前」输入、`?` 说明已删会话数据也会被删、按钮二次点击确认，经 `adgcCleanup.run(days)` 调内核 `cleanup`。技能重注入：「技能重注入」组两个键 `reinjectSkills`（默认开）与 `reinjectSkillsBlocklist`（全局名单，默认空）：加载过的 skill 一旦在效，只有某次 fold 把正文带走后，才在下一步把正文不在上下文的原样补回（框定行 + 原文；刚加载、正文还在时不重复补副本）；释放由面板取消勾选或 `fold` 的 `release` 写一条水位线，同名再被真实加载一次即复活；`budget` 输出末尾带一行 skill 账本。细则见 [design-skill-reinject](design-skill-reinject.md)，红线是 R33。闲置折叠：设置页「闲置折叠」组提供 `idleFoldMode` 三选一（`off` → `warm` 闲置预热折叠 → `cold` 闲置唤醒冷折叠，默认 `off`）与共用的 `idleFoldAfterMinutes`（最小 1，选了模式必填）；旧 `coldCompactAfterMinutes > 0` 读作 `cold` + 该分钟，显式 mode 优先；`idleFoldIncludeSubagents` 默认不勾；`idleFoldWarmTrigger`（`session` | `direct`，默认 `session`）决定预热折叠由谁发起。预热规则、缓存失效警告与 IdleFold 不变量见 [design-idle-fold](design-idle-fold.md)，红线是 R32。
- 指令文件的变更注入：宿主每改一次整份重发，本插件在 `agent/pre-step` 最外层把 `content[].text` 的正文段换成相对上次注入的行级 diff（`source` 一字不动；认不出的整条原样放行；正文必须是 `source.changes[].digest` 认得的那份文件才拿去算 diff；被折叠吞掉的、被 abort 的都作废快照）；`instructionDiff` 默认开、`instructionResyncEvery` 默认 0，形态与九个回退时机、已知限制见 [design-instruction-diff](design-instruction-diff.md)。
- 工具输出减重（模型可见 `content`，规范 `value` 不动）：按行裁剪的切口标记、字符级截断、lossless/lossy 两段与到门槛的保留算法、PTC `run_code` 按 log 块与返回值分别裁、sandbox 提示原样保留与恢复提示，细则见 [design-slimming](design-slimming.md)。
- 提醒文案（模型可见，含软/半强制/强制三档）恒为英文，与折叠规则 / 指令同一原则——面向模型的行为引导不随会话语言变，否则同一段流程会中英混排；随内容语言变的只有笔记正文与笔记头（I7）。
- 折叠输出上限由 `summaryBudgetPercent`（默认 `50`，防后台折叠模型死循环无限输出）决定：`maxTokens = round(before × 百分比 / 100)`，只作防跑飞的上限，不设下限也不设上限；不给模型任何目标长度参数（无 target），模型写到真话写完为止。
- 摘要用模型（`summaryModel`，`provider/model`，默认空＝跟随会话）只是冷请求的账单覆盖：闲置唤醒冷折叠、热路走不通、以及 `/coldfold` 用它，热路照旧复用会话自己的路由。它换的是账单，不是折叠的身份。冷请求前先用宿主 `llm.resolveModelInfo` 核实这个模型在不在：只有确认它已从目录消失（`UNKNOWN_MODEL`）才当作没设、改走会话自己的路由；凭据、适配器、配置这类真错照原样上抛，不被回退掩盖。回退不藏着——记一行 debug 日志，折完后状态条悬停能看到这次实际用的模型。（这一回退只认模型级失效 `UNKNOWN_MODEL`；整个服务商路由被移除或改名是另一类，会以 `NO_ADAPTER` 如实上抛，不在此回退。）
  - 设置页那一对选择器读的是宿主当前那个模型目录、且不许撒谎：目录只按「方法在不在」挑门（`remote.models.catalog()`，旧宿主退回 `remote.session.modelCatalog()`，两次都是非注入读取），两个选择器就地展开、边输边筛，「跟随会话」与当前存着的值两行不参与筛选，触发器照实显示存着的东西。形态、筛法、键盘与 `failures` 的口径见 [design-model-picker](design-model-picker.md)，红线是 R31。
- 三个前端通道都以本仓库的 `lib/*-service.mjs` 为准：更新卡（`update-service.mjs`）见上文 UpdateService（四个零参方法、失败一律收成 `{ok:false, reason, message}`，资产、版本与内核规则在 `update.mjs` / `binary.mjs` / `version.mjs`）；折叠状态条（`news-service.mjs`）一个零参方法 `adgcNews.latest()` 返回 `{ sessions: { [sessionId]: FoldNews } }`（Remote 回答是 `{ok, value}` 信封，客户端取 `.value`，`ok:false` 当作没消息），客户端在会话运行中每秒取一次、结束后再取一次（当拍共两次），按 `id` 只播一次，刷新或换会话即清；输入框下方的会话台账（`stats-service.mjs`）同为零参 `adgcStats.latest()`，返回 `{sessions:{[id]:SessionStats}}`，与它共用一次 `$mount` 与同一种 `{ok,value}` 信封；八个客户端 Remote 命名空间在 `plugin/client.js` 的 `REMOTE_SEATS` 各只写一行——descriptor（含 strict codec）、每命名空间一次 `ctx.inject` 的 `seams.remotes` 记账、`get` / `subscribe` / `call` 的 seat handle 都由它派生（轮询的 dock——折叠状态条、台账、闲置警告条（1 秒一拍）与健康窄条、内核提示条（30 秒一拍）——在页面隐藏时都跳过那一拍、下一拍再看，不补查（五条 dock 的轮询走同一个 `useRemotePoll`（client.js），隐藏页守卫与挂载首读例外都只此一处；四份行标记（role/live、图标、×、I61 点身规则）也收成一个 `NoticeRow`）；后两条的挂载首读仍跑（健康条一次、内核条发现 gap 建定时器时可能再读一次），用来决定这一行有没有话说）。输入框上方那条内核提示条（缺了或过期了）没有自己的服务：它读的就是 `adgcUpdate.status()`、调的就是 `downloadCore`，一个动作两条入口共用一个方法（I47）。提示条的「phase→view」决策另收成 `plugin/client.js` 的纯函数 `kernelBannerView`（四态 + 无行 null），`KernelDock` 只留 phase 状态机与副作用（订阅 / 轮询 / 下载 / 6 秒自隐）；颜色、动词与文案取自同一个 gap 值（R26）；健康检查（`lib/health.mjs` + `lib/health-service.mjs`）的清单、五态判定、检查时机与报告口径见 [design-health](design-health.md)，红线是 R30。 输入框上方那排提示条只有一种关闭方式（**I61**）：没有动作按钮的三条（折叠状态条、健康窄条、闲置预热警告）整条都是命中区——`cursor:pointer`、悬停提亮一档（`bg-layer-3`，宿主没有第三层就退回行自己的层）、按下到抬起的位移超过 4px 不算点击（Windows 自己的拖拽阈值 `SM_CXDRAG`）、落在行内按钮上的点击归那个按钮（否则一次点击会写两次 `dismissed`）；点条身与点 × 落到同一条处置路径；落在行内按钮上的那一下归按钮（否则闲置条一次点击写两次库），同一次关闭在往返期间只认一次。内核提示条按这一拍有没有动作按钮分：有按钮的（安装/更新/失败重试）身体不响应，只有按钮与 × 两个出口（R26）；已安装／未接管那一拍没有按钮、只是一条纯提示，条身也关。条身不进 Tab 序列——给它 `role=button`/`tabIndex` 会顶掉 `role=status` 与 `aria-live`，× 始终是唯一可访问的关闭入口；三种关闭范围（页面级、按记录、落库持久）都不因这条规则变化。载体 [机检] `client.test` 的「a row click is refused by a button under it and by a press that travelled」「a click anywhere on the idle warning row dismisses it, and a drag across it is not a click」「two clicks before the archive answers dismiss the idle warning once」「the health row closes from a click anywhere on it, not only from its ×」「the fold banner closes from a click on its body, in either phase, and the next fold still shows」「a banner clicked away while hovered does not pin the next one open」「the installed line is a plain notice - its body puts it away - and an actionable line is not」。
- 平台契约不复写，只指向：折叠四事件、`surfaceOp`、`sourceEventSeqs` 归 `@deepseek-ai/dsh-session@0.2.2-rc.5`；日志关系归 `assertReleasedV4Relationships`；工具结果改写归 `assertToolResultRewrite`。
## 非功能红线

| 编号 | 结论 | 载体 | 来源 |
| --- | --- | --- | --- |
| R1 | 折叠必须写全四件套，顺序不可换 | [机检] fold-e2e 的「the log this plugin writes is a log the platform can load」 | 真机上翻过一次：只写 summary 不写 start，会话第二次打不开 |
| R2 | 先摘要、再归档、后替换 | [机检] fold-e2e 的「a failed summary writes neither an event nor a block」 | 早期先归档后摘要，失败留下无人引用的孤儿块 |
| R3 | 影子计价用启发式，不用路由价 | [机检] fold-e2e 对 `shadowedTokenCount` 的断言 | 用路由价时压力表少算，一张图差近 950 token |
| R4 | 工具结果只改 `content`，`value` 不动；本插件能辨认来源的**逐行 / 逐字符**削必须可恢复（行 / 字符区间把手；单行结构化 JSON 的结构收缩在 PTC 下由 unfold 分页取回、可收敛，见 design-slimming） | [机检] plugin 的削结果用例 + 平台断言 | `assertToolResultRewrite`：程序化调用方要拿完整值 |
| R5 | 摘要请求 120 s 上限，超时不动会话 | [机检] summarise 的超时用例 | 真机一次 fold 卡 5 分钟：上游 ECONNRESET、摘要继承了会话的高思考强度、还要重放 8.5 万 token |
| R6 | 内核必须 stage 到工作区外再运行 | [机检] stage 的四个用例 | 真机 EXITED「拒绝访问」：同一份字节放工作区外就正常 |
| R7 | 提醒只指位置，不说收工 | [机检] fold 的"检查点不是收工"用例 | 用户指出旧文案会让模型提前收尾；两版文案各跑一次真机对照 |
| R8 | 热路必须原样重放会话前缀 | [机检] summarise 的"用自己的请求"用例 | 前缀缓存只在请求前缀逐字节相同时命中，差一个工具表就全价 |
| R9 | 冷路只带三样（规则、区间、指令）；热路只加一条新消息，绝不掺入别的插件的注入 | [机检] summarise 的注入过滤与热路形状用例 | 用户要求：系统提示词曾被别的插件注入污染；冷路多带工具、热路多一点前缀差别，都会打掉缓存 |
| R10 | 减重永不碰报错、非零退出、检索类工具与 `skill` 整份指令（**直接工具调用**）；PTC 下经 `run_code` 呈现时这些豁免按工具名不命中，改以可恢复坐标（`L` / `C` 把手）补偿，来源不可辨认的第三方工具属已知限制（见 design-slimming 的 PTC 节） | [机检] plugin 的"失败命令保留输出"用例 | 模型正要读的东西不该被削 |
| R11 | 不改 system 头、不改工具规范值 | [机检] 平台断言 | 平台契约：system 头只能被 `system/message` 覆盖 |
| R12 | 块在会话存在期间不可删、id 不可复用；会话被永久删除后其整卷归档可清（R24） | [评] | 历史笔记里写着块号，删了就等于把 `unfold` 的把手打折；但会话日志已不存在时笔记无处可读，整卷归档只是死重量 |
| R13 | 内核严格串行，超时即杀进程 | [机检] kernel 的"停止应答的内核被杀掉"与"两个调用排队"用例 | 楔住的子进程会让之后的每一步都等 120 s |
| R14 | 折叠失败不许阻断这一步 | [机检] plugin 的"强制折叠失败不拦步"用例 | 把满窗口变成停摆的会话是最坏结局 |
| R15 | 更新资产必须先过 sha256 | [机检] update 的"a download is used only after its checksum agrees" | 直连与镜像都在链路上，未校验的字节不能进安装目录 |
| R16 | 自更新绝不覆盖开发树 | [机检] update 的"a linked working copy is never overwritten by the update button" | 开发链接与含 `.git` 的克隆被拒绝，按钮只改安装副本 |
| R17 | 更新服务缺席不影响插件 | [机检] update 的"the update service stays quiet where the host publishes none" | Remote 只是可选挂载，不能成为插件启动的前置条件 |
| R18 | 增长基线落归档库，同会话跨重启 / 重载续算，绝不归零；分叉与子代理以自身 token 起算、不继承 | [机检] plugin 的重启续算 + 分叉/子代理**不**继承用例；fold-e2e 折后续算 | 曾只存内存 `WeakMap`，重启即归零，长会话的增长悄悄从头算起 |
| R19 | 工具输出暂存分表（`tool_spill`）分根（`payload-spill/`），绝不进 `blocks`；`recall` 只搜 `blocks`、`budget`/`stats` 只数 `blocks` | [机检] plugin「a lossy bash result spills its original and unfold reads it back」「a read result is trimmed but never spilled」；独立 e2e 的 search/stats 断言 | 同表会让工具输出被迫「永不删」（违清理需求或违 R12）；分表后按龄清理不碰折叠原文 |
| R20 | 工具输出减重：lossless 恒做、lossy 门槛默认 8192、尽量保留到门槛（最少分片、优先剥大块，标记成本计入取舍）；generic 按头尾比例兜底；碎片过多（>32 段省略）时退为连续头尾（1 段）——成功结果一律达门槛，真正的失败结果（isError/非零退出/检索）永不削；切口标记由内核写「省略量 + 机器描述符」、JS 就地渲染为内联取回把手（内核 origin 映射回原文行号，`L` 给 from_line/to_line 精确子区间；派生缓冲区退块级整取；`C` 给原文行号＋行内字符区间，`unfold` 按页取回（单页上限 ⌊0.8×门槛⌋ 字符、回 `next_char`）；不再于内容末尾追加） | [机检] `adgc` 的 `slim::tests::a_big_log_keeps_its_middle_error_and_lands_near_the_budget`、`repeated_short_lines_collapse_without_a_length_floor`、`code_shape_lands_under_the_threshold`、`table_shape_lands_under_the_threshold`、`a_wide_pretty_json_dump_lands_under_the_threshold`、`a_huge_stderr_tail_is_bounded`、`a_table_over_the_threshold_is_trimmed_not_returned_whole`；plugin 的削结果用例 | 削太狠会让模型为看一眼全貌多跑几轮；早先固定头尾+过切、代码/表格/宽 JSON/超大 stderr 形状超门槛却裁不动 |
| R21 | recall 优先当前会话：当前会话命中在前、其他会话在后，两段都按块时间从新到旧（同一时间按块号从大到小），同一块内行号从大到小；`limit` 是整页总预算，游标带阶段（`c:` / `o:`）以先翻完当前会话，旧格式游标忽略并从头部重搜，无会话时全局从新到旧；命中带本地时间戳；笔记头带「摘要于」时间 | [机检] `adgc-store` 的 `search_returns_context_and_cursor`（断言 Hit.created_at>0，行号从大到小）、`search_puts_the_current_session_first_then_newest_first`、`search_budget_and_cursors_finish_the_current_session_first`、`search_ignores_unknown_cursors_and_restarts_at_the_top`；`kernel.test`「search puts the current session first, newest block first, and pages within it」；`fold.test`「a note carries its summary time」 | 新、旧信息无时间标记时模型分不清谁过时；当前会话优先加两段从新到旧加时间戳让它一眼判新旧而无需删块，也先拿到当下最相关的那段历史 |
| R22 | 折叠状态条只报内存里的现值，不写日志、不改 surface；折叠日志语义不为 UI 让步（start 仍在摘要之后） | [机检] fold-e2e 的四事件与平台校验用例仍绿；news 的存储与降级用例 | 状态条最容易诱人把 start 提前好让 UI 有进度；提前写 start 在模型调用崩溃时会留悬挂 start，被平台读成压缩锁 |
| R23 | 会话台账独立成表、独立成槽（`session_stats` / `slot: stats`），绝不与增长基线共用一列；只记真正发生的动作、口径与横幅同源 | [机检] kernel 的「the growth baseline and the ledger are two slots…」；stats 的存取与降级用例；plugin 的削瘦入账与重载读回；fold-e2e 的折后读数与拒绝不记 | 基线会被重锚下调而计数只增；挤进一个 blob 时先写的一方会被另一方悄悄覆盖（需求当初的验收判据⑥就是要它别覆盖增长基线） |
| R24 | 清理只动两类数据：① 本地日志已不存在（且不在回收站）的会话——其 blocks / tool_spill / session_state / session_stats / session_idle / session_stash / session_skills / sessions 整卷清；② 超龄的 `tool_spill` 与超龄的 `session_stash`（用户给的天数）。live 集读不到（sessions 根不存在）时只按龄清 spill、绝不清孤儿；先删行后删文件；绝不触碰仍存在会话的 `blocks` | [机检] `adgc-store` 的 `cleanup_tests`、`kernel.test`「cleanup purges a deleted session and keeps the live one」、`cleanup.test` 的 `scanLiveSessionIds` / `normalizeSessionId` | 第三方插件会从本地删会话，其折叠原文与暂存成死重量；误清活会话的块会让 `unfold` 断链，故以「本地是否还有会话」为唯一判据并留回收站宽限 |
| R25 | 内核版本必须自报，卡片报的那份与能跑的那份同源；更新过的内核必须真的接管运行；一次失败的取数必须说它真正是的那一种失败（I24） | [机检] `update.test` 的「the kernel row answers with its own version…」「a downloaded kernel takes over only once it is strictly newer…」「the kernel is stopped before its file is replaced…」「a kernel another process runs is retried…」；`kernel.test` 的「a restarted kernel is a new process…」；`update.test` 的「a release failure is named by what it was…」 | 内核与插件同 Tag 发布，用 git 拉过插件却不动内核时，只要"有二进制"就报"已就绪"，等于永远不告诉人内核是旧的（用户报的就是这个：界面显示最新，实际内核过期） |
| R26 | 内核缺了或过期不许静默：输入框上方必须有那条提示条与唯一的取数入口（没装＝红「安装」，过期＝琥珀「更新」），且绝不自动下载 | [机检] `client.test` 的「the kernel line shows for the two states a download would fix…」「nothing installed: one line above the composer…」「a kernel older than the plugin: same row, amber, and the verb is update」「both sentences are whole in the shipped dictionaries…」「a download that lost to another copy says so, stays, and still watches」「mid-flight: the row keeps the click it started on…」「a failed install says why and gives the button back」「closing the line is final for this page…」「a kernel replaced somewhere else retires the line on the next poll」「a failed call carries its reason to the row, and says so plainly when it has none」「a page whose kernel works keeps no timer alive for a line nobody can see」「a Host with no update service shows no line rather than a dead button」；[人] M-18 | 从 npm 装来的人不会去翻设置页，静默的插件看起来像坏的；用 git 更新插件的安装还留着一份旧内核，界面却像一切就绪；自动拉一个 3 MB 的文件是用户没要求的动作 |
| R31 | 设置页的模型目录跟着宿主走，选择器不许撒谎：目录只按「方法在不在」挑门（`remote.models.catalog()`，旧宿主退回 `remote.session.modelCatalog()`），两次都用非注入读取（`ctx.get`），旧门只用来认门、不用来掩盖失败；两个选择器就地展开、边输边筛（忽略大小写的子串，id 与显示名都查，命中项保持目录原序），「跟随会话」与当前存着的值两行不参与筛选，触发器照实显示存着的东西，宿主报出来的 `failures`（读不到模型的服务商）要列出来 | [机检] `client.test` 的「the catalog is read from the namespace this Host has, and only that one」「a filter narrows the list by id or name and never hides a pinned row」「the pickers open in place, narrow as you type, and keep the stored row reachable」；[人] M-23 | 用户报：更新到 DSH 0.3.0-rc.2 后设置页选服务商/模型不显示列表。宿主的 `remote.session.modelCatalog()` 早在 0.2.3-alpha.3 就搬成了 `remote.models.catalog()`，而测试里的假上下文照抄了旧名字，用例全绿；同一处还暴露出原生 `<select>` 做不出「边输边筛」 |
| R27 | 提醒是一条渐进升级阶梯：第 1 次软提醒（只问「大阶段是否结束」、绝不说收工）、第 2 次半强制、第 3 次及以后强制；半强制阈值是普通配置（`halfForcedRatio`/`halfForcedCeiling`，默认 60% 与 30 万，0/0 = 不设）；`T2` 算出来 > 0 就永远算半强制点，`T1` 只能更早不能把它挤没：`T1 > 0` 且 `T1 < T2` 时先软后 `T2` 半强制，`T1 = 0`（`softGrowthRatio = 0` 即关）或 `T1 ≥ T2` 时软提醒不生效、到 `T2` 第一声就是半强制（`Reminder 1 (half-forced)`）；无软提醒的周期没有 delay；`delay` 只在软提醒之后、每周期最多一次地把第 2 次往前拉到 `grown×100/p`，且该落点（基线 + next 的绝对 token）必须严格低于半强制阈值（基线+`T2`，`T2 > 0` 时）、强制折叠（`forceFoldAt`）与压缩引擎（`thresholdRatio`）阈值中的最小者——超过则拒绝并给出可填完成度区间、下一次提醒何时到与比原估算早多少；落点低于 `T2` 时覆盖配置值、以落点为该周期的半强制点；半强制后拒绝；软提醒自身在发出时说出本周期可填的完成度区间：有天花板时是 `minShareToFit(grown, limitGrown)` 的最小可填份额 `minPercent%-99%`，无天花板时 `1%-99%`（1-99 全可填），1-99 无解时明说没有可填份额、fold now 或拆小阶段再 delay；`100%` 是阶段结束该 fold，区间盖不住当前大阶段就拆小阶段再 delay（与 delay 同一份 `delayLimit` 推导，不说「again」）；三档提醒在整段 stash 句之后还带一句按在效 skill 名单生成的 `Skills re-injected after a fold: <名, 名>. Name any you do not need right now in fold's release. A released skill comes back if it is loaded again.`（名单取 `plan` 的非 `released` 行，空就不加，见 R33） | [机检] `plugin.test` 的「the unheeded ladder escalates soft, half-forced, then forced」「the soft reminder fires first, then a delay lands the half-forced second rung」「by default the half-forced rung is 60% of the window, capped at 300k」「a configured half-forced threshold is the second rung, and delay can only pull it earlier」「delay refuses the two ends and cannot schedule」「the half-forced rung closes scheduling for the rest of the cycle」、`reminder.test` 的「an unknown window falls back to the soft ceiling as the absolute anchor」「delay before the soft reminder has fired is refused」「a configured half-forced threshold is the second rung, and the step carries on from it」「a delay landing below the half-forced threshold replaces it for the cycle」「a half-forced threshold at or below the soft one fires first, as half-forced」「a half-forced ceiling alone is the rung when the window is unknown」「a delay projection past the reminder ceiling is refused with the share that fits」「a delay on a stage already past the ceiling can only fold」「the soft reminder names the share range the ceiling leaves」「the soft reminder names the share range delay accepts」「with no ceiling the soft reminder names the whole 1-99 range」「the soft reminder says no completion share fits this cycle」；`fold.test` 的「the soft reminder names the share range this cycle accepts」 | 用户报：软提醒可被反复 delay 而永不折叠；提醒需要一份递进的、无法被无限推迟的强制力；插件硬折没有 stash 的机会，半强制档要能由人调 |
| R28 | 图标只有一份几何：`scripts/gen-icon.mjs` 的一张表产出三份产物，各有各的消费者——`plugin/assets/icon.svg` 给插件页与 README 首屏（宿主把 `package.json` 的 `icon` 读成 data URL；README 顶部引的是同一份矢量，任何 DPR 下都锐利，不另存副本）、`plugin/assets/icon-180.png` 给市场卡片（条目里的 `icon` 指仓库 raw URL，市场只收位图）、`client.js` 的 `MARK` 给设置页（正文 40px 填充版；导航槽与两处 13px 横幅是 `currentColor` 描边版，宿主给导航槽的 size 是 16）。填充与描边共用同一枚标记——纸页、折角、三条递减横线；坐标不必逐位相同，24 网格上纸页要占得更宽，否则 13px 时折角糊掉。位图不进 tgz：包里只有插件页要的 `icon.svg`，市场读的是仓库里的 raw 文件 | [机检] `node scripts/gen-icon.mjs --check`：SVG 与 `MARK` 与表逐字一致，位图里带 `svg-sha256` 戳且与当前表相符（戳由 `--png` 写入；渲染是本机行为，所以比来源哈希而不是比像素） | 三处手抄必然漂移；`settings.section.icon` 是全站 `currentColor` 线字形槽位（16px），塞进填充色块会像坏掉 |
| R29 | 指令文件的变更注入只换正文、只按宿主的渲染文本算：`content[].text` 里的正文段换 diff，`source` 一字不动；认不出的一律整条原样放行（段头形状不符或位置不对、同一个框里两节同名、path 不在 `source.changes`、正文与 `source.changes[].digest` 不符或没有 digest、正文里有预算标记、改写后的框不合法）；快照只认日志——被折叠吞掉的那条注入、以及没落地的那一步，都必须让对应文件的快照作废 | [机检] `instruction-diff.test` 的「the first send of a file is whole, and the next change to it is a diff」「a fold that swallowed the injection invalidates that file」「a body that quotes the host format near its end is refused, not diffed」；[人] M-21 | 每改一行重发一份全文，会话被同一份文件反复填满；改 `source` 会让宿主的对账说谎（它按 `changes` 认账）；而改写 `content` 会让 `sameContextPayload`（content + source 一起比）认不出已发过的那条，靠座位——那两处比对都在 `await next()` 里先跑完——才不出事；只按形状切正文，正文里一行「长得像段头」的文字就能把规则切成两段、再按切坏的正文报出「这些规则被删了」；不作废快照，模型就会拿着一份已经收不到（或从没收到过）的文件内容继续算 diff |
| R30 | 健康检查只判接线、绝不猜绿：清单只有一份（`CONTRACTS` / `CHECKS`，探针与用例读同一份）；每项五态——正常 / 部分降级 / 失效 / 无法判定 / 尚未验证，查不出标「无法判定」、从没触发过的被动计数标「尚未验证」且不计入总态；总态只有「内核不可用」「六工具没注册上」才算失效；探针自身出错只让该项变「无法判定」，不许拖垮插件启动或折叠；检查只读（不下载 / 不修复 / 不改配置 / 不发网络请求 / 不发起模型调用），启动只跑内存那一半、dock 只读快照；报告覆盖写一个路径、不带会话内容、维护者与非维护者分流 | [机检] `health.test` 的「the checklist names each contract once, and the service keys are the ones shipped」「the checklist prose is generated from the contracts, so a renamed or dropped name cannot hide」「one host-service table feeds the probe and its prose, and the probe roster is the checklist」「a detector that cannot answer makes that one item "cannot judge", and the rest still reports」「the client half is graded from what the browser reported, and never guessed green」「the report spells out the broken items, folds the healthy ones, and splits maintainer from release」；`client.test` 的「the health row speaks only for core failures the kernel row does not already carry」「the health panel checks when it opens, sends the browser half, and checks again on demand」；[人] M-22 | 用户报：宿主升级后插件"看起来还装着、其实不干活"——区间内的一处改名不报错、只静默；而只测"有没有报错"又会把可选的缺失（命令注册表、接缝包）与真正的失效混在一起，所以必须分档、必须允许"无法判定"与"尚未验证" |
| R32 | 闲置折叠三选一且互斥、默认关：`idleFoldMode` 只认 `off` / `warm` / `cold`（顺序固定），`idleFoldAfterMinutes` 最小 1 且选非 off 必填，旧 `coldCompactAfterMinutes > 0` 读作 cold + 该分钟（显式 mode 优先）；`warm` 在上一轮 `turn/end` 后闲置满点时按 `idleFoldWarmTrigger` 二选一发起——`session`（默认，即旧行为）用 `agent.followup` 投一条英文合成 user 消息，`direct`（插件直接发起）由插件自己跑与 `/hotfold` 空输入相同的那次折叠（无 focus、不写合成消息、不开轮、一次请求），`direct` 支与 `/hotfold`、`/coldfold` 共用同一把会话内折叠锁（撞上就跳过），「每段闲置一次、预热轮不重臂、不补、不重试」对两者一致；`cold` 仍走下一轮 step 1 原冷折叠；只对预热折叠自己的 usage 判缓存：`actual` 同时比 `expected` 与 `mean5` 低 ≥20 个百分点（`mean5=0`、缺 usage 不判）时挂一条仅本会话可见、无超时、只有用户的显式关闭动作（点条身或点 ×，I61）才把它关掉的 input.dock 警告；预热轮 `fold` 的 `folded`/`deferred` 成功返回用 `concludeTurn()` 硬停（`concludesTurn`，不再下一模型请求），抛错后下一 `agent/pre-step` reject（`blocked`），预热轮只按 claimed 的 `message.id` 认 | [机检] `idle-fold.test` 的「a quiet warm session is preheated once, by an English synthetic user message, with its own focus asked for」「the cache drop needs actual to be at least 20 points below both the mean and the expectation」「a direct warm preheat runs the fold itself and writes no synthetic user message」；`idle-warning.test` 的「a warning is one durable record per session and only dismiss changes it」；`client.test` 的「the idle warning dock belongs to its session, and time never hides it」/「a click anywhere on the idle warning row dismisses it, and a drag across it is not a click」/「a click that lands on the idle warning × is the ×, not the row」；`plugin.test` 的「a confirmed warm preheat fold concludes the turn; an ordinary fold does not」「a thrown preheat fold spends the turn and the next pre-step is rejected」；[人] M-24 | 用户要缓存过期前先预热折叠；缓存命中率骤降时得提醒，否则会悄悄多花钱（余量 20 点） |
| R33 | 折叠后重注入 skill：只有 fold 带走了正文才补回，释放靠水位线——在效 = 最近一次真实加载（用户 `/名称`、模型 `skill` 工具结果、PTC `skill` dispatch；补回副本不算）晚于本会话释放水位线 `{released:{小写名:seq}}` 且不在全局名单 `reinjectSkillsBlocklist`；每步只把在效、最新真实加载被 fold 阴影盖住（`foldedAway`；PTC 另认 `rootCallId` 指向的 `run_code` 结果）而正文不在面的按首次出现顺序以框定 `REINJECT_FRAMING` + 原文补回（没被 fold 带走绝不补）；释放由 `fold` 的 `release`（先写再折、幂等）或面板取消勾选写同一条水位线，`seq >= 水位线` 的新真实加载复活，重勾清水位线 | [机检] `skill-reinject.test` 的「a skill whose body is not on the surface is not attached until a fold has shadowed it」「a PTC skill printed without its <skill_content> wrapper is not attached again before a fold」「a release waterline newer than the latest real load marks the name released and stops attachment」「a real load at or after the cutoff revives a released skill with its newest body」「the framing keeps the provenance and says nothing about release」、`skill-release.test` 的「a failed read is not cached, and no write is built on a failed read」「a legacy muted and dropped record folds into released once, with muted watermarked at the current seq」、`skill-reinject-e2e.test` 的「fold release names stop re-attachment on the next pre-step, and unknown names are reported」、`skill-warm.test` 的「the warm prefix carries the re-injected skill verbatim (so the session cache still matches)」；[人] `docs/testing-guide.md` 的 M-26 / M-27（细则见 [design-skill-reinject](design-skill-reinject.md)） | 折叠拿走后模型拿一份读不到的流程干活；旧设计（折叠区间 + 永久屏蔽 + 条数上限/类别排序）太复杂，重画为水位线自愈 |
| R34 | 折前暂存（stash）只带回一次、落地即删、绝不悄悄丢：`stash` 存进内核第 4 个 state 槽 `stash`（表 `session_stash`，`state.delete` 消费即删行）；保存后首道折叠（`summary.seq ≥ savedSeq`）在下一拍以普通 `user` 消息（`source={kind:'dsh-adg-compact', form:'stash-reinvoke', id}`，正文 = `Important info you stashed before the fold:` + 原文逐字）重注入，随 surface 原样进暖前缀（同 R33）、预热轮不注入；注入后记 `injectedSeq`，其后任一折叠扫过或副本已在 surface 即删行（one-shot），二者皆否则本拍重注入绝不丢；空串清空；无开关恒定开启 | [机检] `stash-reinject.test` 的「a fold after the save injects the stash verbatim, once」「once the emitted copy lands on the surface, the row is consumed (one-shot)」「if the emitted copy never landed, it is re-injected rather than lost」、`stash-reinject-integration.test` 的「the stash tool saves; a fold after it splices the text back verbatim; the copy landing consumes it」、`stash-warm.test` 的「the warm prefix carries the re-injected stash verbatim (so the session cache still matches)」 | 模型折前存下的关键原文，摘要未必提、折叠后模型未必记得取回；给一个不依赖笔记、跨重启与暖折叠存活、且绝不悄悄丢的一次性通道 |
## 测试与验证（三层：Node 单测 / cargo 单测与 `selftest` / 真机 profile；用例、迁移矩阵与人工 review 项见 [testing-guide](testing-guide.md)）
