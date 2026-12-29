---
title: 折叠后重注入 Skill（SkillReinject）
owner: adg
status: current
last_reviewed: 2026-12-29
---

# 折叠后重注入 Skill（SkillReinject）

## 要解决的问题与为谁服务
折叠把一段消息换成一条笔记、原文归档：模型下一次请求拿到的是摘要，不再有那段里的 skill 正文。长任务里，一个在开头 `/名称` 调用的 skill（或模型用 `skill` 工具加载的），折过一次后就看不见了，模型于是拿一份自己已经读不到的流程继续干活。本模块在**每个模型步骤前**只把被 fold 带走、仍在效的 skill 原样补回请求；没有 fold 带走它的正文就不补，不在调用 `skill` 后立刻多补一份重复副本。服务两类人：干活的长会话模型不丢已加载的流程；在面板里决定「这个 skill 以后别再自动补回」的人有地方关。

## 三条规则

### 1. 在效
一个名字**在效**，当且仅当两件事都成立：
- 它最近一次**真实加载**的 seq 晚于本会话对该名字的**释放水位线**（`{ released: { 小写名: seq } }`，seq 取释放那一刻的 `session.seq`）；
- 它不在设置页全局名单 `reinjectSkillsBlocklist` 里。

真实加载只有三种（`loadsOfEvent`）：`user/message` 且 `source.kind=skill-invocation`；顶层 `skill` 工具的 `tool/result`（用 `tool/call` 的 callId 回连名字，正文须含 `<skill_content`）；PTC 的 `tool/ptc-dispatch`（`name=skill`、未报错）。插件自己的补回副本（`source.form=skill-reinvoke`）不算加载，所以补回一次不会让已释放的名字复活。同名多次加载取 seq 最新的一份正文（`activeSkills`）；加载过但正文为空的不成行、不补回。

### 2. 折叠才补
每个 `agent/pre-step`（`await next()` 之后），在效的技能里**最新真实加载被某次 fold 的阴影盖住**（`foldedAway`）且正文不在本步 surface（也不在 decision 已放行的消息）中的，按**首次出现顺序**逐条补一条普通 `user` 消息：`skillMessage` 生成 `框定行 + 空行 + 原文逐字`，`source = { kind: SELF_KIND, form: skill-reinvoke, name }`。已在上下文里的、已释放的、没被 fold 带走的都不动 —— 调用 `skill` 后立刻又补一份重复副本是不允许的。

`foldedAway` 的判据来自会话日志：`poolFor` 扫到 `compaction/summary` 时记下它的阴影区间（有 `shadowedSeqs` 取最小..最大值为数值包络，与 `shadowedEvents` 同一手法，包住嵌套的 PTC dispatch；没有就退回 `shadowedRange`）。一个技能被判被带走，当它的最新真实加载 seq 落进任一区间；PTC dispatch 另按 `rootCallId` 找回外层 `run_code` 的 `tool/result` seq（`pool.callResults`）一并比对，因为 dispatch 自己从不在 surface 上。已补回的副本（`skill-reinvoke`）被后续 fold 带走时，原加载 seq 仍在旧区间里，正文不在面即再次补回。

判定每次都从日志现推，不缓存某一次折叠的结论：`poolFor` 从全日志前向扫一遍本会话加载过的全部技能与 fold 阴影（`scannedTo` 只前进，读错停在原 seq，下一拍重扫），水位线、在场与折叠门槛都在读取时套上。所以没有缓存要失效：释放后的下一拍、重勾后的下一拍、新加载后的下一拍都即时生效；新加载要等 fold 真的把它带走后才补回。

### 3. 释放
模型在 `fold` 的 `release: string[]` 点名，或人在面板取消勾选该行，写同一条水位线。同名再被真实加载一次（`seq >= 水位线`，含恰好等于水位线的下一条事件）即复活，带最新正文（要等这份新正文被 fold 带走才再补回）；重勾（`release=false`）清掉水位线，正文已被 fold 带走时下一拍补回，还在 surface 上就是 `already`。永久不要它 → 设置页全局名单（`parseBlocklist`：逗号分隔、小写、大小写不敏感）。

## 判定与三态
`judge` 是 `messagesFor` 与 `plan` 共用的唯一判定。`plan(session, { released, decision })` 返回 `{ session, enabled, standDown, rows }`，`row = { name, state }`，按首次出现顺序（最近加载的在最底），全局名单命中的名字与空正文不成行：
- `released`：有水位线，且最近一次真实加载 `seq < 水位线`。压过 `already`。
- `already`：正文在 surface 上（`presentSkillNames` 认 `<skill_content name="…">` 或 `skill-invocation` / `skill-reinvoke` 的 source），或最新真实加载的载体仍是 surface 节点（用户调用与标准 `skill` 工具结果就是它自己；PTC 是 `rootCallId` 指向的 `run_code` 结果 —— 模型只 `inspect(x.content)` 打出裸正文、没有 `<skill_content>` 包装时靠这条认出已在上下文）。
- `pending`：其余（在效而正文不在面）。其中**最新真实加载被 fold 阴影盖住**的才在本步补回；没被 fold 带走的只记在账上，不补。

`standDown = enabled && 有可补回的 pending && 本步占用 / 窗口 >= forceFoldAt`：窗口已到强制折叠线时补回让位给折叠，避免「折→补→又涨→再折」的抖动。总开关 `reinjectSkills` 关着时 `messagesFor` 返回空数组，`plan` 报 `enabled:false`。

## 不变量与框定
注入消息是普通 surface 节点：暖折叠前缀原样带它（`warmPrefix` 不过滤不改写，删一条或改一字前缀缓存就断），冷请求丢弃无妨；折叠四件套（R1/I15）与 skill 原文不削（R4/R11）都不碰。

`REINJECT_FRAMING` 是每条补回消息开头的固定英文一句：保留出处、说明仍生效、禁止当新指令。它不说 release：每份补回都重复的那句从没换来一次释放，这话改由提醒在模型做决定的点上说（见下「提醒里的在效名单」）。旧的两句版留在 `LEGACY_FRAMINGS` 里，在途副本照旧剥壳。`skillMessage` 先 `stripFraming` 剥掉副本生成时带的框定（当前句或 `LEGACY_FRAMINGS` 里的旧句）再拼当前句，所以一次在途的旧副本换框定时不会叠两层。改框定措辞必须把旧句加进 `LEGACY_FRAMINGS`。

## 存储与迁移
`plugin/lib/skill-release.mjs` 的 `createSkillReleases` 每会话一份 `{ released: Map }`，落在归档的 `skills` state 槽（记录 `{ released: { 名: seq } }`，空了就由槽主 `state.delete` 删行）。首次读一个会话时水合一次；每次改动走一条 `serialBySession` 串行链写穿，写失败回滚内存副本并答 false；无变化的写（同一水位线、删不存在的项）不写。读归档失败时那一次调用按「无水位线」放行，但**不缓存**这次失败：下一次调用重读归档，且不在失败的读之上写（答 false），绝不拿空底覆盖归档。

旧记录 `{ muted: [...], dropped: {...} }` 在 `readRecord` 一次迁完：每个 muted 名写成水位线 = 迁移时会话的 `seq`（无效时兜底 1），每个有效 dropped 名保留原 cutoff，只填 `released` 里还没有的名字；迁移结果 best-effort 写回一次。非有限数或不大于 0 的 cutoff 忽略。`rules(id, nowSeq)` 回副本；`set(id, name, released, cutoffSeq)` 在 `released=true` 时需要有限正 cutoff，`false` 删水位线。

## fold 的 release
`fold` 的参数加 `release: string[]`，参数描述是 `Skill names this fold should stop re-attaching. Optional.`；工具描述不再带 release 那句（那句和框定句一样没有换来释放，话归提醒说）。`releaseSkillNames(session, names)` 只给「本会话账本里」的名字写水位线（`skillReinject.names(session)`，大小写不敏感匹配到规范名），对不上的或写失败的进 `ignored`。写入排在 `door.fold` 之前，所以无论这次 fold 是成立、deferred、busy 还是抛错，释放都已记下，且幂等。

`fold` 输出加可选 `released` 与 `ignored` 两个数组，`render` 只在传了 release 时追加：`Stopped re-attaching: a, b.` 与 `Not released, ignored: c.`（`ignored` 是没释放成功的名字：不在本会话账本里，或这次写入没落地）。

## 提醒里的在效名单
三档提醒（`renderSoftNotice` / `renderHalfForcedNotice` / `renderForcedNotice`）在整段 stash 句之后都多带一段：`Skills re-injected after a fold: <名, 名>. Name any you do not need right now in fold's release. A released skill comes back if it is loaded again.`（`fold.mjs` 的 `releaseClause`）。措辞只说「现在不需要」并写明再次加载就能读回，因为释放可逆（R33），「no longer need」会被读成永久放弃而让模型不肯释放。这句里不出现 delay / stash；放在 stash 护栏之后而不是夹在 stash 提议与护栏之间——夹读会把两条路读成一个前缀（v0.44.0 的教训）。
名单由 `agent/pre-step` 给出：先读本会话水位线（`skillReleases.rules`），再用 `plan(session, { decision, released })` 取行，非 `released` 的行（`already` 与 `pending` 都算在效）按首次出现顺序、原名、不截断。`reinjectSkills` 关着（`enabled:false`）、没有在效行、读失败按无水位线放行后名单为空：三种情况一个字不加。`reminder.advance(session, { skills })` 只把名单转交给渲染函数，`reminder.mjs` 不读账本。

## budget 的一行
`budget` 的输出加可选 `skills: [{ name, state }]`（无行时不带该键），`render` 追加一行 `skills: grill-me (pending), poteto-mode (already)`。总开关关着与 `standDown` 是全局态，不在行内标注，由面板脚注说。

## 面板与 Remote
- 服务：`registerSkillReleaseService`（`SKILL_RELEASE_SERVICE_KEY = 'adgcSkillRelease'`），方法恰为 `plan(sessionId)` 与 `release(sessionId, name, released)`。写成功回最新 `plan`；写失败或非法 cutoff 回 `null`（面板保留旧列表并提示写失败）；未知会话回 `{ session, enabled:false, standDown:false, rows:[], unknown:true }`。
- 入口是输入框下方的统计条本身（有读数时文字不动、尾部常驻 `▾`，无障碍名是读数文本；没读数只有 `▾`，`title` 与 `aria-label` 都取自 `skillLedgerStrip`）。浮层 portal 到 `document.body`：composer 座位带 `will-change: transform`，fixed 后代会被座位坐标系吃掉还把页面撑高。打开读一次 `plan`，不轮询。
- 每行 = 勾选框 + 名字 + 状态词。勾选 = 保持自动补回，取消 = 释放，重勾 = 清水位线。点行身与拨勾选框同义。状态色：已在上下文用成功色，已释放用警告色。超 12 行出筛框（忽略大小写子串，保序）。
- 页脚依次是：写失败提示、规则一句（`skillLedgerNote`）、`enabled === false` 的「设置里已关」行、`standDown === true` 的让位行。账本取不到时只显示「取不到」一行，不编造空名单也不冒充开关关。切会话关面板并忘掉旧列表；乱序迟到的旧回答丢弃。
- 释放只影响自动补回：模型再调 `skill`、用户再敲 `/名称` 照旧生效；也绝不改动 surface 上已有的正文。

## 设置页
「技能重注入」组两个键：`reinjectSkills`（总开关，默认开）与 `reinjectSkillsBlocklist`（全局名单，默认空）。不设条数上限，不分用户/模型类别。单一描述源在 `plugin/lib/config.mjs` 的 `CONFIG_KEYS`。

## 设置页的名单编辑器（不重注入的 skill）

字段 `reinjectSkillsBlocklist` 是一排 chip 加一个就地搜索框（`SkillBlocklistField`）。chip 那一排是一张可多选的列表：

- **鼠标**：点 chip 任意位置删掉它（老规矩）；Ctrl+点 加减一个；在框的空白处或空着的搜索框里按住拖动抽屉一个框，扫过哪片 chip 选中哪片（累积，往回拖不取消），松手定案。空白处按下没移动＝老规矩：清空选中并打开面板；按在空着的搜索框上没移动＝照常聚焦它并打开面板。拖选过程与松手之后都不开面板。搜索框里有字时，在它里面拖仍是浏览器选字。
- **键盘**：只有搜索框空着时这些键才归列表 —— Ctrl+A 全选、Backspace / Delete 删掉选中的、Ctrl+C 复制、Ctrl+V 粘贴、Ctrl+Z 撤销（Ctrl+Shift+Z / Ctrl+Y 重做）、Esc 清空选中。搜索框里有字时全部交回浏览器原生（选字、删字、粘贴进搜索框、撤销打字、中文输入法组字都不受影响）。没有选中时，空框开头的退格仍是「最后一个 chip 退回搜索框文字」。
- **剪贴板**：复制成 `a, b`（与 config.yaml 里存的一字不差），按名单顺序、逗号加空格；一个都没选中就什么都不复制。粘贴在搜索框空着时落地：有选中就替换掉选中的那些，没选中就追加到末尾。导入放宽到逗号 / 空格 / 换行 / 制表符 / 分号，名字前导的 `/` 剥掉，忽略大小写去重；目录里没有的名字照收。
- **撤销**：名单每变一次算一步（删一个 chip、面板里勾一行、手输添加、删除选中、粘贴），栈深 50，没变化的动作不压栈；撤销 / 重做只恢复名单并清空选中。栈活在字段里，按过「保存」仍可继续撤销，刷新或离开设置页就没了。表单仍是值的唯一主人：任何改动都走 `onEdit(key, names.join(", "))`，只在按「保存」时写盘。
- **状态与焦点**：选中集随名单走（名字从名单里消失就自动去掉）；Esc、点空白、焦点离开整个框都清空选中；每次操作后焦点留在框里（搜索框有字给搜索框，否则给框元素），否则焦点掉回页面、下一个快捷键就接不到。有选中时框下面出一行状态与键位，键位另写进那个 ? 气泡。选中的 chip 用宿主 token 画主色边框，边框写成三根长写（borderWidth / borderStyle / borderColor）：React 的内联样式经 CSSOM 落地，`border` 简写写下去就被拆成四边，之后再单独撤掉 `borderColor` 会把颜色留空、回退到浏览器给 button 的默认边框色（暗色主题下是白的；实测改了 `color` 它也不跟，所以不是 currentColor）。全部样式合并点（`Object.assign({}, 基样式, …)`）由 `client.test` 的「no merged style clears a part of a border shorthand」扫着：基样式用简写、覆盖只设一根长写的地方会被点名。
- **形状**：编辑器的全部状态迁移是一个纯 reducer `blocklistApply({ names, sel, undo, redo }, action)`（动作：add / remove / deleteSelection / paste / select / selectAll / toggleSelect / clearSelect / undo / redo）；导入导出（`blocklistImport` / `blocklistExport`）、键位判定（`blocklistShortcut`）与框选命中（`blocklistBandHits`）各是独立纯函数，组件只把 DOM 事件译成动作，规则不在第二个 handler 里再写一遍。

## 红线与边界
- **R33**（见 `AGENTS.md`）：技能一旦加载就在效，直到被释放或会话结束；只有某次 fold 把最新真实加载的正文带走（`foldedAway`；PTC 另认 `rootCallId` 指向的 `run_code` 结果）且正文不在面时，才在下一步原样补回——刚加载、还没被折走不补副本；注入是普通 surface 节点，暖折叠原样带上护缓存、冷折叠丢弃；不改折叠四件套（R1/I15）、skill 原文不削（R4/R11）。
- 不改工具的规范 `value`，注入只是模型读到的一段 user 文本。
- 首次折叠前、`deferred` / `nothing_foldable`、仍在 protected 尾里的技能（没被 fold 阴影盖住）：都不触发额外动作，也不提前补回；它们仍在账本里，折到它们的那次 fold 之后才补。
- 释放水位线按半开区间判：`lastSeq < cutoff` 是释放前的加载，`seq >= cutoff` 是释放后的新加载（释放后紧接着追加的第一条事件恰好 `seq === cutoff`）。
- 旧 `muted` 迁移成水位线 `nowSeq`：迁移前的加载不再补回，再加载一次即复活。这是「本会话永久屏蔽」在新模型下的落点，永久不要的去设置页全局名单。
- 成本：每步代价约 O(新增事件数) + O(surface 里未找到的名字)；一旦技能在面，扫描即收敛。补回的副本每次被归档、再被折走再补回，占用随「在效且被 fold 带走的技能数」走，不随折叠次数无限膨胀。
- `presentSkillNames` 以正文里的 `<skill_content name="X">` 或注入源认在场；载体仍在 surface 上的 PTC 技能另由 `delivered` 认作 `already`（`rootCallId` 指向的 `run_code` 结果还是 surface 节点）。若某条旧笔记或工具回显含字面 `<skill_content name="X">`，会把 X 误判在场而跳过补回。保守漏补，低概率。
- plan.rs 只有三个具名任务谓词（real-user / delivered-task / task-message）不含 `dsh-adg-compact`，故注入不被当作「任务目标」；其 `Tail::Unknown` 兜底按「非 checkpoint 的 user 角色」认尾，理论上若某 turn 唯一的 user 消息恰是注入、真实任务已被折走，会把它当尾。后果良性（更保守、不漏），不影响本功能。
