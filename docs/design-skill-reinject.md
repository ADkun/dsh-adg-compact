---
title: 折叠后重注入 Skill（SkillReinject）
owner: adg
status: current
last_reviewed: 2026-12-27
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
- 日志读取原语（`eventAt` 容错、最近 summary、`shadowedSeqs` 数值 hull、`kindOf`）统一由 `plugin/lib/session-log.mjs` 提供；本模块只保留 skill 识别与选择。

## 上限与排序
去重后的「不同 skill 个数」计数，`reinjectSkillsMax` 为 0 表示不限。超限时：**用户调用的优先、其中取最早；余下名额给模型加载的、取最新**（`selectSkills`）。类别认定：窗口内只要出现过用户 `/调用`，该 skill 就归用户类（用户的显式动作不该因模型也加载而被丢）。

## 可见性与缓存（红线）
注入是一条普通 `user/message`，`source.kind=dsh-adg-compact`、`form=skill-reinvoke`（带 name / category），正文是加载当时的**日志快照**原文，不加引导语；界面上作为一条 user 消息出现。
- **暖折叠**：`warmPrefix` 逐条原样带上全部 surface 节点、不过滤不改写——一条消息掉了或改了，前缀缓存就断在它处。所以注入消息**必须原样进入暖请求**，绝不能为「摘要器不吃」把它剔除，否则毁掉 warm 折叠省钱的根设计。代价：暖折叠的笔记可能含 skill 摘要（可接受）。
- **冷折叠**：无缓存可保，`replayMessage` 不收 `dsh-adg-compact` 源的注入消息，正好省 token，不影响。
- 压力护栏：本步占窗口已到 `forceFoldAt` 时不注入、留待下一拍，避免「折→补→又涨→再折」的抖动。

## 会话级名单：本会话屏蔽自动补回或移除面板行

补回与折叠在同一拍发生：追加的消息落地就在 surface 上，下一拍 `presentSkillNames` 已把它剔出候选。所以「下一拍会补回什么」在字面上几乎恒为空集，而人真正想关的是「这个 skill 以后别再自动补回」。名单因此不是某一拍的快照，而是本会话**加载过的** skill 的累积（`poolFor` 扫全部事件里的三种加载形状，按名去重、取最新正文，保留首次出现的 seq 作排序游标；首次整扫，之后只扫新事件）。没有行级移除时它只增不减、勾选不挪行；行尾的「×」提供另一种语义：只把这一行从面板移出，并给它记一条水位线。

- 为什么扫全部事件、而不只扫折叠的 span：还躺在上下文里的那份正文，正是**下一次**折叠会拿走、再自动补回的那一个。只认「已经被折走的」，就等于让人只有在事成之后才能关——技能刚用过一分钟时在面板里看不见，等它出现时折叠已经把正文补回来了，关掉只能管到再下一轮。折叠 span 只回答这一步的问题（`entryFor`：最近一次折叠拿走了什么、这一拍可以补回什么），名单回答读者的问题，两者不能互相顶替。

- `plan(session, { decision, muted, dropped })` 回答读者的问题，不回答这一步的问题：返回 `{ session, enabled, cap, muted, rows }`，`row = { name, category, state }`，按首次出现顺序排列，最近进入的在最底，勾选不挪行；处于移除水位线之下（尚无任何 `seq >= cutoff` 的新加载）的名字直接不出现在 `rows` 里。取不到这个会话（进程里没有它、已被淘汰、或刚 reload 还没跑过一步）时，返回的 empty plan 只多一个 `unknown: true`，面板据此说「暂时取不到」，既不冒充「重注入已在设置里关闭」也不冒充「本会话还没有用过 skill」；正常 plan 不带这个字段。
- 四个状态词由与注入同一份判定算出：`already` 正文已在上下文（不管是刚加载的，还是补回来的）；`pending` 这一拍会补回；`skipped` 本轮不补（名额、类别开关、压力让位，或不在最近一次折叠的区间里）；`blocked` 本会话屏蔽，压过 `already`。判定只有一份（`judge`）：配置屏蔽与会话屏蔽 → 类别开关 → `reinjectSkillsMax` 名额 → 在场去重 → 压力 `forceFoldAt`。写两份就会漂，勾选框开始骗人。
- 配置名单屏蔽的名字、以及正文为空的加载，都不进 `rows`：前者归设置页那条全局名单，后者没有可补的正文。屏蔽名在名额之前剔除，不占 `reinjectSkillsMax`。
- 存储只有一份：本会话自己的 state 槽 `skills`（表 `session_skills`）里的单条 JSON 记录 `{ muted: [小写名], dropped: { [小写名]: cutoffSeq } }`。旧的只含 `{ muted }` 的记录照常水合；`dropped` 缺失或非普通对象按空读，cutoff 非有限数或不大于 0 的项忽略；返回调用方的是 Set / Map 副本。只有 `muted` 为空且 `dropped` 也没有键时才 `state.delete` 删行（所以关掉最后一条屏蔽绝不会误删仍在的移除水位）；清理孤儿会话时一并删。勾选与「×」都即写穿落库，界面不持有第二个真相——勾选框表达的是「仍在补回」，写库时取反成 `muted`。
- 勾选（屏蔽）只管「要不要自动补回」：`set` 只改 `muted`，行不动、正文不动；页脚「全部恢复」（`clear`）**只清空 `muted`，绝不清 `dropped`**——被「×」移除的行不会因为「全部恢复」而回来。
- 行尾「×」（移除）与水位线：`drop` 在一次原子写穿里设 `dropped[小写名] = 当前 session.seq` 并同时把它从 `muted` 删掉（所以日后复活时默认是不屏蔽的）。cutoff 取活会话 `session.seq`，它是**下一事件的序号**（既有事件序号是 `0..session.seq-1`），所以水位线按半开区间划分：`seq < cutoff` 是移除前的旧加载，`seq >= cutoff` 是移除后才落盘的加载（移除后紧接着追加的第一条事件恰好 `seq === cutoff`）。过滤统一走 `cutoffsOf` 与「加载 `seq >= cutoff`」：`poolFor` 的缓存照常吸收全部原始加载（扫描时不丢弃 cutoff 前的旧 load，否则冷缓存整扫后撤销会找不回旧行），`poolRows` 只在输出层滤掉 `lastSeq < cutoff` 的行；`messagesFor` 与 `plan` 给 `activeSkills` / `judge` 的也是同一组 `seq >= cutoff` 的加载，两侧不会漂。移除之前日志里已有的加载——包括旧补回副本、以及移除后才被折叠扫进 hull 的旧事件——`seq` 都小于 `cutoff`，因此永远跨不过水位线。**只有 cutoff 时刻起的新真实加载**（用户 `/名称` 调用、模型 `skill` 工具结果、PTC `tool/ptc-dispatch` 的 skill 调用，`seq >= cutoff`）才让它复活：仅当 `seen.lastSeq < cutoff && seq >= cutoff` 时缓存条目才删键重插、整体换成新正文、按复活后加载重算的类别与 `firstSeq` / `lastSeq` / `textSeq` 并挪到名单最底（cutoff 前的重复加载走普通合并，不改缓存位置与已合并的用户类别，冷扫描后撤销仍回原位）；复活后的条目不在 `muted` 中。
- 移除**绝不删 surface 上已经存在的 skill 正文**：那份正文原样留在上下文里，直到后面某次折叠自然把它遮蔽；「×」只是让它不再自动补回、暂时不在面板列出来。勾选同理不碰正文。页脚说明只用一句话写清这两条规则：「取消勾选则停止该技能的自动补回，重勾恢复；× 把该技能移出名单，若重新被用户或模型加载会再次出现」（英文同义一句）；它不再复述「全部恢复只清勾选」「不删已在上下文的正文」「全局名单在设置页」——那三条仍是行为（见本条上两句与入口那条），只是不挤进页脚。
- 轻量撤销（无确认弹窗）：每次「×」写穿成功、且返回的 plan 里该行确实已消失时，页脚出一行「已移除 {name} · 撤销」；只保留**最近一次**移除，面板关闭或切换会话即清空，「全部恢复」不影响它。点「撤销」调 `undrop`：删掉 `dropped[name]`，若点击「×」前该行处于 `blocked`（`wasMuted === true`）则同时把 `name` 放回 `muted`，否则保持不屏蔽——一次写穿，失败同时回滚 `muted` 与 `dropped`。配合 `poolFor` **只在输出层过滤、从不因 drop 物理删缓存条目**的设计：撤销后若其间没有 `seq >= cutoff` 的新加载，旧条目连同原 `firstSeq`、正文与原行位置原样回来；若其间已发生过新加载，缓存已是排在底部的新条目，按名去重保留新条目（代码注释写明这一条简单规则）。服务四个写方法（`mute`/`clear`/`drop`/`undrop`）只有在 store 写穿返回 true 时才回新算的 plan，写失败（false 或抛错、store 已回滚内存副本）一律回 `null`；撤销遇到 `unknown:true` 的 plan 也按未确认落库处理。这些情况下客户端面板保留旧列表与（尚未落库成功的）撤销入口，并显示「这次没写进去」。同会话连续写各自领取单调递增令牌，迟到的旧回答（或关面板/切会话前发出的回答）直接丢弃，不覆盖较新的 plan 与撤销入口。
- 行交互与无障碍：行容器从 `<label>` 改成 `div`（避免 `<button>` 嵌在 `<label>` 里误触勾选），点行内非输入框区域仍切换勾选；checkbox 自带 `onClick` 阻止冒泡、`onChange` 写屏蔽；行尾「×」是 `type="button"`，带说明「移除该行、重新加载后再出现、不删已在上下文正文」的 `title` 与 `aria-label`（默认安静、悬停提亮），点击时 `stopPropagation` + `preventDefault`。全部重画只读 `drop` / `undrop` / `mute` / `clear` 返回的 plan。
- 服务与 Remote 形状：`createSessionMutes` 对内存里每会话唯一的 `{ muted: Set, dropped: Map }` 走同一条 `ensure` 水合、同一条 `serialBySession` 串行链与写穿回滚（保存返回 false 或抛错时内存也退回写前状态，方法返回 false）。对外读方法只有 `rules(id)`（回 `{ muted, dropped }` 副本，取代旧的 `muted(id)` 单读口）。`adgcSkillMute` 五个 `direct` 方法固定为 `plan` / `mute` / `clear` / `drop` / `undrop`：`drop(sessionId, name)` 从活会话取 `Number(session.seq)` 作 cutoff（会话未知或 seq 非有限正数时不写），`undrop(sessionId, name, wasMuted)` 只在会话活着时写；`drop` / `undrop` / `mute` / `clear` 都等写穿完成后返回最新 `this.plan(id)`。注入侧 `agent/pre-step` 一次读出 `rules` 并把 `muted`、`dropped` 传给 `messagesFor(session, decision, muted, dropped)`；读规则失败照旧静默降级为「不屏蔽、不移除」，绝不拒步。`messagesFor` 省略第三、第四参时输出与旧版逐字节一致。
- 入口是输入框上方的统计条本身：有读数时文字不动、尾部常驻 `▾`、整条可点；本会话还没折过也没裁过（或还没读到记录）时没有读数文字，只剩这一枚 `▾`，仍是同一按钮、同一面板，`title` 与 `aria-label` 都取自 `skillMuteStrip`；没带会话（`sessionId` 为空）时不渲染。浮层经 `ReactDOM.createPortal` 画到 `document.body`，再按触发器的 rect 做 `fixed` 定位：composer 的座位带 `will-change: transform`（见 `ConversationRoot.module.css` 的 `.composerSeat`），它会让 `fixed` 后代以座位为定位基准，浮层于是落进座位坐标系、还把整页撑高；宿主的注释也写明 composer 里的 fixed 浮层必须 portal 到 body。没有 DOM 的用例环境里退回 `display:contents` 包裹的同级节点。打开读一次 `plan`，勾选后用写回来的整份 Plan 重画，不轮询；写没落地时页脚直说「这次没写进去」，读不到时整块说「取不到」，都不留一个只有标题的空壳；Esc 或点外面关闭并把焦点还给统计条；名单超过 12 行才出筛框；窄到统计条不显示的页面没有这个入口。
- 屏蔽只影响「自动补回」：模型自己再调 `skill`、用户再敲 `/名称` 照旧生效；全局名单仍在设置页。注入消息的形状、顺序与框定都不变，折叠四件套（R1/I15）、暖前缀（R33 的缓存不变式）与 stash 都不碰。

## 设置页的名单编辑器（不重注入的 skill）

字段 `reinjectSkillsBlocklist` 是一排 chip 加一个就地搜索框（`SkillBlocklistField`）。chip 那一排是一张可多选的列表：

- **鼠标**：点 chip 任意位置删掉它（老规矩）；Ctrl+点 加减一个；在框的空白处或空着的搜索框里按住拖动抽屉一个框，扫过哪片 chip 选中哪片（累积，往回拖不取消），松手定案。空白处按下没移动＝老规矩：清空选中并打开面板；按在空着的搜索框上没移动＝照常聚焦它并打开面板。拖选过程与松手之后都不开面板。搜索框里有字时，在它里面拖仍是浏览器选字。
- **键盘**：只有搜索框空着时这些键才归列表 —— Ctrl+A 全选、Backspace / Delete 删掉选中的、Ctrl+C 复制、Ctrl+V 粘贴、Ctrl+Z 撤销（Ctrl+Shift+Z / Ctrl+Y 重做）、Esc 清空选中。搜索框里有字时全部交回浏览器原生（选字、删字、粘贴进搜索框、撤销打字、中文输入法组字都不受影响）。没有选中时，空框开头的退格仍是「最后一个 chip 退回搜索框文字」。
- **剪贴板**：复制成 `a, b`（与 config.yaml 里存的一字不差），按名单顺序、逗号加空格；一个都没选中就什么都不复制。粘贴在搜索框空着时落地：有选中就替换掉选中的那些，没选中就追加到末尾。导入放宽到逗号 / 空格 / 换行 / 制表符 / 分号，名字前导的 `/` 剥掉，忽略大小写去重；目录里没有的名字照收。
- **撤销**：名单每变一次算一步（删一个 chip、面板里勾一行、手输添加、删除选中、粘贴），栈深 50，没变化的动作不压栈；撤销 / 重做只恢复名单并清空选中。栈活在字段里，按过「保存」仍可继续撤销，刷新或离开设置页就没了。表单仍是值的唯一主人：任何改动都走 `onEdit(key, names.join(", "))`，只在按「保存」时写盘。
- **状态与焦点**：选中集随名单走（名字从名单里消失就自动去掉）；Esc、点空白、焦点离开整个框都清空选中；每次操作后焦点留在框里（搜索框有字给搜索框，否则给框元素），否则焦点掉回页面、下一个快捷键就接不到。有选中时框下面出一行状态与键位，键位另写进那个 ? 气泡。选中的 chip 用宿主 token 画主色边框，边框写成三根长写（borderWidth / borderStyle / borderColor）：React 的内联样式经 CSSOM 落地，`border` 简写写下去就被拆成四边，之后再单独撤掉 `borderColor` 会把颜色留空、回退到浏览器给 button 的默认边框色（暗色主题下是白的；实测改了 `color` 它也不跟，所以不是 currentColor）。全部样式合并点（`Object.assign({}, 基样式, …)`）由 `client.test` 的「no merged style clears a part of a border shorthand」扫着：基样式用简写、覆盖只设一根长写的地方会被点名。
- **形状**：编辑器的全部状态迁移是一个纯 reducer `blocklistApply({ names, sel, undo, redo }, action)`（动作：add / remove / deleteSelection / paste / select / selectAll / toggleSelect / clearSelect / undo / redo）；导入导出（`blocklistImport` / `blocklistExport`）、键位判定（`blocklistShortcut`）与框选命中（`blocklistBandHits`）各是独立纯函数，组件只把 DOM 事件译成动作，规则不在第二个 handler 里再写一遍。

## 红线与边界
- **R33**（见 `AGENTS.md`）：被折叠拿走的 skill 正文每次 fold 后补回；注入是普通 surface 节点、暖折叠原样带上护缓存、冷折叠丢弃；不改折叠四件套（R1/I15）、skill 原文不削（R4/R11）。
- 开关：`reinjectSkills`（总）/ `reinjectUserSkills` / `reinjectModelSkills` 默认全开，`reinjectSkillsMax` 默认 0；单一描述源在 `plugin/lib/config.mjs`，设置页「技能重注入」组。
- 不改工具的规范 `value`，注入只是模型读到的一段 user 文本。会话级名单（勾选屏蔽与「×」移除）只决定要不要自动补回与该行是否留在面板，与注入消息的形状无关，也绝不改动已在 surface 上的正文。
- 首次折叠前、`deferred` / `nothing_foldable`、仍在 protected 尾里的 skill：都不重复注入。
- 只补「最近一次折叠」的区间：若两次折叠之间没有任何 `agent/pre-step` 对账、且后一次折叠又不含某 skill、surface 上也无它在场副本，则该 skill 不再补回——「每折叠补回一次」的定价代价。受调度串行（fold 工具串行、`/hotfold`·`/coldfold`·direct 共用会话锁、每步 cold/force 互斥）约束，现实极难触发。
- 成本：三开关默认全开且条数 0 不限时，每次折叠都会把仍留存的 skill 正文再喂一次摘要器、再补回一次；长会话多次折叠，成本与占用随「不同 skill 数」叠加（副本每次被归档，不随折叠次数无限膨胀）。设条数上限可截断。
- `reinjectSkillsMax` 在去「在场」之前截断：先按 distinct 截断再滤在场者，罕见情况下一个恰在本次区间又在场的 skill 会占名额、挤掉同被折走的兄弟——保守（宁可少补不多补）。
- hull 取舍：取 `shadowedSeqs` 数值 hull 会扫到空档里更早被折、且不在 surface 的旧 skill，一并补回——符合「粘性、直到会话结束」；代价是 `reinjectSkillsMax` 默认 0 不限时长会话按不同 skill 数累积，需要时设上限截断。
- `presentSkillNames` 以正文里的 `<skill_content name="X">` 或注入源认在场：若某条旧笔记/工具回显含字面 `<skill_content name="X">`，会把 X 误判在场而跳过补回——保守漏补，低概率。
- plan.rs 只有三个具名任务谓词（real-user / delivered-task / task-message）不含 `dsh-adg-compact`，故注入不被当作「任务目标」；其 `Tail::Unknown` 兜底按「非 checkpoint 的 user 角色」认尾，理论上若某 turn 唯一的 user 消息恰是注入、真实任务已被折走，会把它当尾——后果良性（更保守、不漏），不影响本功能。
- 性能：每步代价约 O(新增事件数)（`entryFor` 只探上次对账以来的新事件）+ O(surface 里未找到的 skill 名)；一旦某 skill 已在 surface 上，扫描即提前收敛。
