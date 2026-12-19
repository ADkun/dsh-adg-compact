---
title: 折叠后重注入 Skill（SkillReinject）
owner: adg
status: current
last_reviewed: 2026-12-19
---

# 折叠后重注入 Skill（SkillReinject）

## 要解决的问题与为谁服务
折叠把一段消息换成一条笔记、原文归档：模型下一次请求拿到的是摘要，不再有那段里的 skill 正文。长任务里，一个在开头 `/名称` 调用的 skill（或模型用 `skill` 工具加载的），折过一次后就「看不见」了，再折一次摘要都可能不提；模型于是拿一份自己已经读不到的流程继续干活。本模块在**每次 fold 之后**把该 fold 拿走的 skill 正文**原样补回请求**，让 skill 一旦加载就在场，直到会话结束或被条数上限挤掉。

## 数据来源：日志里三种可辨的加载
- 用户主动：`user/message`，`source.kind=skill-invocation`，`source.name` 为名，正文即完整 `<skill_content>` 块。
- 模型·标准：顶层 `skill` 工具调用，`tool/result` 正文是 `<skill_content>` 块（`tool/result` 只带 callId，要用 `tool/call` 的名字回连）。
- 模型·PTC(`run_code`)：`tool/ptc-dispatch`，`data.name=skill`、`data.arguments.name`、`content` 是 `<skill_content>` 块。
三路都按 `<skill_content name="…">` 解析出名字与正文；类别按事件来源判（skill-invocation=用户；其余=模型）。识别与去重是纯函数，见 `plugin/lib/skill-reinject.mjs` 的 `extractSkillLoads` / `activeSkills` / `selectSkills`。

## 触发：每步对账，只补最近一次折叠拿走的
每个 `agent/pre-step`（`await next()` 之后）读**最近一次 `compaction/summary`** 的 `shadowedSeqs`（这个 fold 拿走的事件 seq 列表），逐条取原始事件（含 `tool/ptc-dispatch` 这类非 surface 的嵌套事件）抽出 skill，作为「本次被拿走」的集合。**不能按 `shadowedRange` 的 `start`/`end` 当数值区间扫**：它按 surface **位置**排序，一次落地的替换会把一个新 seq 的笔记放在较旧的位置，`start` 可能大于 `end`、也框不住全部被拿走的事件。做法是取 `shadowedSeqs` 的**数值 hull（min..max）**扫这个 seq 区间内的全部原始事件：既覆盖 seq 落在 `shadowedRange.start` 之外、但确被拿走的 surface 消息（如更早的 `/skill` 调用），也覆盖 `tool/ptc-dispatch` 这类非 surface 的嵌套事件（`eventsInRange`）；缺 `shadowedSeqs` 时退回 `shadowedRange` 的数值 hull。
- 尚未在 surface 上（按 `<skill_content name=…>` 或 `form=skill-reinvoke` 的 source 认）才补，补过的不重复。
- 没有 `compaction/summary`（还没折过）就不补——原文还在。
- 一个 fold 落在同一 pre-step 内（强制/冷折叠）也认得出：新 summary 的 `summarySeq` 比缓存新就重建（`entryFor`）。
- 会话恢复：从日志重算（`latestSummary`），无需持久台账；粘性靠「补回的副本本身也是 surface 节点、下次折叠再被扫到再补」。

## 上限与排序
去重后的「不同 skill 个数」计数，`reinjectSkillsMax` 为 0 表示不限。超限时：**用户调用的优先、其中取最早；余下名额给模型加载的、取最新**（`selectSkills`）。类别认定：窗口内只要出现过用户 `/调用`，该 skill 就归用户类（用户的显式动作不该因模型也加载而被丢）。

## 可见性与缓存（红线）
注入是一条普通 `user/message`，`source.kind=dsh-adg-compact`、`form=skill-reinvoke`（带 name / category），正文是加载当时的**日志快照**原文，不加引导语；界面上作为一条 user 消息出现。
- **暖折叠**：`warmPrefix` 逐条原样带上全部 surface 节点、不过滤不改写——一条消息掉了或改了，前缀缓存就断在它处。所以注入消息**必须原样进入暖请求**，绝不能为「摘要器不吃」把它剔除，否则毁掉 warm 折叠省钱的根设计。代价：暖折叠的笔记可能含 skill 摘要（可接受）。
- **冷折叠**：无缓存可保，`replayMessage` 不收 `dsh-adg-compact` 源的注入消息，正好省 token，不影响。
- 压力护栏：本步占窗口已到 `forceFoldAt` 时不注入、留待下一拍，避免「折→补→又涨→再折」的抖动。

## 红线与边界
- **R33**（见 `AGENTS.md`）：被折叠拿走的 skill 正文每次 fold 后补回；注入是普通 surface 节点、暖折叠原样带上护缓存、冷折叠丢弃；不改折叠四件套（R1/I15）、skill 原文不削（R4/R11）。
- 开关：`reinjectSkills`（总）/ `reinjectUserSkills` / `reinjectModelSkills` 默认全开，`reinjectSkillsMax` 默认 0；单一描述源在 `plugin/lib/config.mjs`，设置页「技能重注入」组。
- 不改工具的规范 `value`，注入只是模型读到的一段 user 文本。
- 首次折叠前、`deferred` / `nothing_foldable`、仍在 protected 尾里的 skill：都不重复注入。
- 只补「最近一次折叠」的区间：若两次折叠之间没有任何 `agent/pre-step` 对账、且后一次折叠又不含某 skill、surface 上也无它在场副本，则该 skill 不再补回——「每折叠补回一次」的定价代价。受调度串行（fold 工具串行、`/hotfold`·`/coldfold`·direct 共用会话锁、每步 cold/force 互斥）约束，现实极难触发。
- 成本：三开关默认全开且条数 0 不限时，每次折叠都会把仍留存的 skill 正文再喂一次摘要器、再补回一次；长会话多次折叠，成本与占用随「不同 skill 数」叠加（副本每次被归档，不随折叠次数无限膨胀）。设条数上限可截断。
- `reinjectSkillsMax` 在去「在场」之前截断：先按 distinct 截断再滤在场者，罕见情况下一个恰在本次区间又在场的 skill 会占名额、挤掉同被折走的兄弟——保守（宁可少补不多补）。
- hull 取舍：取 `shadowedSeqs` 数值 hull 会扫到空档里更早被折、且不在 surface 的旧 skill，一并补回——符合「粘性、直到会话结束」；代价是 `reinjectSkillsMax` 默认 0 不限时长会话按不同 skill 数累积，需要时设上限截断。
- `presentSkillNames` 以正文里的 `<skill_content name="X">` 或注入源认在场：若某条旧笔记/工具回显含字面 `<skill_content name="X">`，会把 X 误判在场而跳过补回——保守漏补，低概率。
- plan.rs 只有三个具名任务谓词（real-user / delivered-task / task-message）不含 `dsh-adg-compact`，故注入不被当作「任务目标」；其 `Tail::Unknown` 兜底按「非 checkpoint 的 user 角色」认尾，理论上若某 turn 唯一的 user 消息恰是注入、真实任务已被折走，会把它当尾——后果良性（更保守、不漏），不影响本功能。
- 性能：每步代价约 O(新增事件数)（`entryFor` 只探上次对账以来的新事件）+ O(surface 里未找到的 skill 名)；一旦某 skill 已在 surface 上，扫描即提前收敛。
