---
title: 渐进升级提醒与 delay 设计
owner: adg
status: current
last_reviewed: 2026-12-21
---

# 渐进升级提醒与 delay

提醒是一条**渐进升级的阶梯**，共用同一份增长基线（`GrowthState`）：软提醒开且早于半强制阈值时，第 1 次是软提醒（模型可用 `delay` 报进度、把下一次提醒往前拉到阶段末尾），随后是半强制提醒，再往后是强制提醒；`softGrowthRatio = 0`（软提醒关）或软首阈值 ≥ 半强制阈值时，软提醒不生效，到半强制阈值第一声就是半强制提醒。软提醒只在它成为第一档时出现一次，`delay` 只在软提醒之后可用、每折叠周期最多生效一次、只能把第 2 次往前拉且拉不过半强制阈值，所以软提醒无法被反复 delay 而永不升级。半强制阈值是普通配置（`folding` 组），默认开在 60% 与 40 万 token；`T2` 算出来 > 0 就永远算半强制点，`T1` 只能更早不能把它挤没。它就是阶梯里真实的第二档，也是模型在插件硬折之前最后一次 `stash`、最后一次主动折的机会。所有闸门经一个 reminder 模块在 JS 插件的 `agent/pre-step` 里裁决，字节与存储仍走 `adgc`。父文档见 [design](design.md)，用例见 [testing-guide](testing-guide.md) 的「触发时机」与「软提醒与延迟」。

## 模块边界与接口
提醒的触发、升级、延迟与 GrowthState 的读写收在一个 module：`plugin/lib/reminder.mjs`。对外只暴露三个意图：
- `advance(session, { skills }) → { text, form } | undefined`：这一步该注入的**唯一**一句（或没有）。`form` ∈ `notice`（半强制 / 强制）｜`soft-notice`（软提醒），直接就是注入消息的 `source.form`。`skills` 是调用方（`agent/pre-step`，从 R33 的账本非 `released` 行取名）给的在效 skill 名单：非空时三档提醒都在整段 stash 句之后多带一段 `Skills re-injected after a fold: <名, 名>. Name any you do not need right now in fold's release. A released skill comes back if it is loaded again.`，空数组就一个字不加；本模块不读账本。
- `delay(session, percent) → { recorded, percent, next_threshold?, detail }`：1–99% 在软提醒之后把第 2 次提醒重排到 `grown×100/p`（落点须严格低于半强制阈值与折叠阈值，见 I53；没有软提醒的周期没有 delay）；100 回"直接 fold"、0 拒绝估值；本周期已排过、或已过半强制，各回一句拒绝（I53）。
- `reset(session)`：任意折叠成功后重锚基线、清空阶梯——折叠门（`plugin/lib/fold-door.mjs`）在 `folded` 时只调它一次，这是唯一的收口。

依赖经注入解耦，模块不碰内核与宿主：`measure(session) → { tokens, surfaceTokens, window, kind }`、`store`（`load(id)` / `save(id, text)`，之上才是内核 `state` 表）、实时 `cfg`、`log`。模型可见措辞仍只在 `plugin/lib/fold.mjs`（`renderSoftNotice` / `renderHalfForcedNotice` / `renderForcedNotice` / 三者共用的 `releaseClause` / `delayText` / `delayRefusal`）：本模块决定**何时说、说到第几档**，fold.mjs 决定**说什么**。`advance` 永不抛错——读/写失败只记日志，能算就发、算不了返 `undefined`。

## GrowthState（值对象）
- 属性：一个会话的增长基线（从多少 token 起算"增长了"），只服务提醒、不参与折叠决策。`tokens`（基线，绝对 token 数）、`window`（记录时的窗口大小）、`notices`（本周期已提醒次数＝当前档位）、`threshold`（上一次提醒触发时的 grown，用于算下一档）、`next`（`delay` 排定的下一次绝对 grown；空＝按默认阶梯算）、`delayed`（本周期是否已用过 delay）。
- 存放：归档库 `session_state` 表，`session_hash` 主键（与块同一个 `session_key`）、`growth_json`（上列字段的 JSON）、`updated_at`；与 `meta` / `sessions` / `blocks` 同库。旧版本的 `growth_json` 字段不再兼容（本插件当前只有作者自用，升级即视为无状态、以当前 token 重播种）。
- 读写时机：`agent/pre-step` 里一个会话首次出现时读一次（`WeakMap` 命中即跳过）；初值、每次发提醒、每次 `delay`、每种折叠成功后各写一次；初值只在「请求 envelope 已计价」的**就绪**测量上播种（空表或未含 tool 价的测量推迟到首个就绪步，绝不落 0 基线）。写失败只记日志，绝不阻断折叠或这一步。
- 不变量：
  - I29 增长量恒为"当前 token − 基线"，不得因进程重启或插件重载而归零：基线先查 `session_state`，查不到才以首个「就绪」测量（见下）初始化并落库；`WeakMap` 只是热缓存，不是真相源。**播种只用「就绪」测量**（`totalTokens > surfaceTokens`，或 provider usage 锚）：首步空表（total 0）或未含 tool 价（total＝surface）时推迟到首个就绪步——否则会把地板（system prompt + tool schema）落成 0 基线、在之后全部算作「增长」，使首周期基线缺地板、折叠后基线含地板，两侧不一致（`measurementReady`）。
  - I30 增长只沿同一会话跨重启延续，不跨分叉继承：本平台创建用户分支时不向插件暴露父会话标识，分叉与子代理会话首步都以自身当前 token 起算。当前 token 低于已存基线（如上下文被裁剪）、或窗口已变（换模型）时，一律以当前 token 重锚，绝不报负增长。已存基线为 0（旧档或占位）视为退化，在首个就绪测量上一次性上锚；下调重锚也只信任**就绪**读数，未含 tool 价的部分低读数不覆盖有效基线。
  - I31 两条兜底判据不看增长基线：强制折叠看绝对占用 `tokens / window ≥ forceFoldAt`，冷折叠看日志静默时长；即便重启丢了内存缓存，二者也照常生效。

平台事实（决定 I30 这条边界）：用户「创建分支会话」（`dsh-api-session-controller` 的 fork）写入的 header 只有 `isSeeded: true` 与可选的 `cwd` / `agentPreset`，**不含** `parentSession`；只有子代理会话（`dsh-subagent`）会写 `parentSession` + `origin: 'subagent'`。因此无法据 `session.header` 实现分叉继承；是否用「父事件前缀指纹 / 最后一张 checkpoint 的 `compactionId` 反查」补上，见 [roadmap](roadmap.md) 的「分叉继承父会话的增长量」。

## 渐进升级阶梯
阈值都以 grown = 当前 token − 基线计：
- 软首阈值：`T1 = max(minFoldTokens, min(window × softGrowthRatio, softGrowthCeiling))`（默认 30% 与 80k，下限为最小可折叠量 8k）；**`window` 未知时 `T1 = softGrowthCeiling`**（比例兜底到绝对上限）。`softGrowthRatio = 0` 时 T1 = 0，软提醒关闭（不再套 minFoldTokens 地板）。
- 半强制阈值：`T2 = max(minFoldTokens, min(window × halfForcedRatio, halfForcedCeiling))`；比例与上限各 0 = 那个值不参与，两者都 0 = 关闭这一档（默认 60% 与 30 万 token）；窗口未知或只填上限时按这个绝对上限算（上限也没填就落到 `minFoldTokens`）。**`T2` 算出来 > 0 就永远算半强制点，`T1` 只能更早不能把它挤没**：`T1 > 0` 且 `T1 < T2` 时它才是第二档（先软后它）；`T1 = 0`（即 `softGrowthRatio = 0` 关）或 `T1 ≥ T2` 时软提醒不生效，到 `T2` 第一声就是半强制（`Reminder 1 (half-forced)`）。设得比强制折叠阈值还高也轮不到它：`advance` 到那条占用线上就静默，由插件硬折接管。
- 档间距：`step = noticeStep > 0 ? min(noticeStep, A) : round(A)`，A 是本周期实际第一档（正常 `A = T1`，软提醒关或 `T1 ≥ T2` 时 `A = T2`；默认每多涨一个 A 升一档，填得再大也压到不超过 A）。
- 第 1 档（软，仅 `T1 > 0` 且 `T1 < T2`）：`grown ≥ T1` 发软提醒，只发一次；模型必须 `fold` 或 `delay` 二选一（措辞即压力：忽略就会被半强制接管、失去排期权）。软提醒自己就报出本周期 `delay` 可填的完成度区间：有天花板时是 `minShareToFit(grown, limitGrown)` 的最小可填份额 `minPercent%-99%`（与 `delay` 共用 `delayLimit` 推导），无天花板（`thresholdAbs = 0`）时 1-99 全可填、报 `1%-99%`，1-99 都没有可填份额时明说本周期没有可填的完成度份额、fold now 或拆小阶段再 `delay`；并说 `100%` 是阶段结束、改 `fold` 而不是 `delay`，区间盖不住当前大阶段就拆成更小的阶段再 `delay`。
- 半强制档（正常是第 2 档；无软提醒时第一声就是它）：`delay` 过就落在 `grown×100/p` 的落点，没 delay 就落在 `T2`（未设时 `T1 + step`）；落点（基线+next 的绝对占用）必须严格低于三者中的最小：半强制阈值（基线+`T2`，`T2 > 0` 时）、强制折叠阈值（`forceFoldAt×window`）、压缩引擎阈值（`thresholdRatio×window`），超过则拒绝并给出可填的完成度区间（至少报多少 %）（窗口未知时不看后两者，仍看 `T2`，同 I31）；拒文还会说下一次提醒何时到、比原估算早多少。**落点低于 `T2` 时以落点作这一周期的半强制点**：配置值在本周期内不再参与，其后强制档从落点起按 `step` 升级。此后 `delay` 拒绝，措辞更直白、明说"排期已关闭"。
- 其后的强制档（正常是第 3 档及以后）：从第 2 档的落点起，每再涨 `step` 升一档，措辞一次比一次更直白，但都不说"收工"（措辞红线见 [design](design.md) 的 R7）。
- 绝对兜底：`tokens / window ≥ forceFoldAt`（默认 0.8）时不经模型、直接强制折叠一次；失败只记日志、不拦这一步。窗口未知时这条按 I31 不生效（没有占用可比），由上面的绝对上限阶梯顶住。

### 为什么半强制阈值是普通配置
`forceFoldAt` 那次折叠由插件直接发起，模型没有说话的回合，也就来不及调 `stash`：暂存是模型在折前主动存下的文本，跳过它，那次硬折就只是一次没有上下文的搬家。半强制阈值把「先说一句、再硬折」的界线交给用户：到这一档，模型收到的是最后一条带 `stash` 机会的提醒，再往上才是插件不问就折。默认就开在这一档（60% 与 30 万），第二档不再只是软首阈值后的一步；把两个值都填 0 就退回 `T1 + step`。旧版的「手动钉死半强制阈值」是同一对键的互斥用法（跳过软提醒、`delay` 恒拒绝），本次改成同轴配合后该模式消失；原先设了非零值的部署现在读作第二档，语义只多不少。见 design 的 R27、testing-guide 的 T-T14 与 I54。

## 不变量（阶梯部分）
- I51 一次性与重置：同一周期每档只发一次（`notices` 单调递增），绝不每步重复刷屏；任意折叠重置基线并清空阶梯（`notices` / `threshold` / `next` / `delayed` 全清），下一次从本周期实际第一档重新开始（通常软提醒；软提醒关时是半强制）。
- I52 升级而非并列：一次 `agent/pre-step` 只出一条消息，档位由 `notices` 决定，绝不并列两条。
- I53 delay 的边界：`delay` 仅在软提醒已发之后可用（软提醒关或 `T1 ≥ T2` 的周期没有软提醒，因此没有 delay）、每周期最多生效一次（`delayed` 一旦置真，第二次返"已排期"）；半强制提醒一旦触发（正常是 `notices ≥ 2`，无软提醒的周期是 `notices ≥ 1`），`delay` 一律返"半强制已触发、立即 fold"，不再排期。落点（基线+next 的绝对占用）还须严格低于半强制阈值（基线+`T2`，`T2 > 0` 时）、强制折叠（`forceFoldAt×window`）与压缩引擎（`thresholdRatio×window`）三者中的最小者，超过则拒绝并返回可填的完成度区间与下一次提醒时点/差值、不消耗本周期唯一一次 delay（窗口未知时只看 `T2`，同 I31）。软提醒在第 1 档就把同一个可填区间说出来（有天花板 `minPercent%-99%`、无天花板 `1%-99%`、1-99 无解时明说没有可填份额并 fold now 或拆小阶段再 `delay`；`100%` 是阶段结束该 `fold`；区间盖不住当前大阶段就拆小阶段再 `delay`，同一份 `delayLimit` 推导）。`next = grown × 100 / percent` 恒 ≥ 当前 `grown`（`percent ≤ 100`），故不会把提醒排到过去；`next` 一律以绝对 `grown` 记录，重启、换窗口后仍按"距基线的增长"比较。
- I54 半强制阈值与软首阈值同轴：`T2` 算出来 > 0 就永远算半强制点，`T1` 只能更早不能把它挤没——`T1 > 0` 且 `T1 < T2` 时先软后 `T2` 半强制，`T1 = 0`（`softGrowthRatio = 0` 即关）或 `T1 ≥ T2` 时软提醒不生效、到 `T2` 第一声就是半强制（`Reminder 1 (half-forced)`）；`T2 = 0` 不设（软提醒仍在时第二档落回 `T1 + step`；两者都 0 就没有提醒阶梯）；`delay` 的落点低于 `T2` 时以落点为该周期的半强制点、配置值在本周期被覆盖，其后强制档从落点起按 `step` 升级；任意折叠重置后重新按配置重算。
