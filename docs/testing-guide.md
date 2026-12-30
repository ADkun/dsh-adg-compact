---
title: dsh-adg-compact 测试与验证
owner: adg
status: current
last_reviewed: 2026-12-28
---

# 测试与验证

三层证据，各管一段：单元用例钉住规则，平台校验器钉住"这份日志下次还打得开"，真机会话钉住"它在真实会话里跑得动"。三条证据缺一条都不算验过。

## 怎么跑
| 层 | 命令 | 期望 |
| --- | --- | --- |
| Node 单测 | `npm ci --prefix plugin && node --test "plugin/test/*.test.mjs"` | 681 通过、0 失败 |
| Rust 单测 | `TMP=$PWD/_tmp/cctemp TEMP=$PWD/_tmp/cctemp cargo test --release` | 105 通过 |
| 内核自检 | `target/release/adgc.exe selftest` | 14 通过 |
| 真机宿主 | `node scripts/verify-dsh-host.mjs --dsh <版本>` | 脚本在系统临时目录建 profile、link 插件、启动 web；打开打印的 URL 进「上下文折叠」，脚本轮询 `health-report.md`，总状态正常才退出 0 |

三条前置：**表单用例要 schemastery**——`client.test` 的三条表单用例读 `Config.dict`，而 schema 是可选依赖，跑之前先 `npm ci --prefix plugin`（装 3.19.0，锁在 `package-lock.json`；CI 的 verify 有一模一样的一步；解析不到时那三条报 `Cannot read properties of undefined`）。**改过 Rust 就先 build**——Node 用例跑的是 `target/release/adgc.exe`，不重新构建就是拿旧二进制测新代码（这一坑实际吃过一次），且 `TMP` / `TEMP` 必须指到 `_tmp/cctemp`，否则 zstd 的链接器会去系统临时目录找 lib。**平台校验器不 vendored**——`fold-e2e` 与 `compaction-engine` 在 `DSH_INSTALL`、全局 npm 的 `@deepseek-ai/dsh` 等处找 `dsh-session-format-v3-to-v4`，找不到就静默跳过；开发机上它必须真的跑起来，跳过等于没验。 过程文件与试跑产物都落在 `_tmp/`（已 gitignore）；但真机验收的临时 `DSH_HOME` 必须放系统临时目录（工作区外），否则内核按 R6 以工作区受限身份运行，健康检查会报 `adgc version: unreadable`。Windows 上删除归档要在 kill 之后等一拍（`setTimeout` 50 ms）并用 `maxRetries`，SQLite 句柄不是立刻放的。 **改了 `plugin/client.js` 的界面还要在真页面里过一遍**：入口是启动 dsh 终端里那条带 token 的链接（`http://127.0.0.1:3080/?token=…`；直接开根地址是 401）；刷新页面即生效，也会丢掉没按「保存」的改动。用例直接调组件 props，碰不到 CSSOM 与布局，所以要亲眼点、Ctrl+点、拖动、按键、粘贴各走一遍，样式看 `getComputedStyle` 算出来的值（`border` 简写被拆开后再撤颜色就落空）；浏览器的 `drag` 只吃元素 ref（空白处先快照取 ref），要在页面里派发合成事件就把派完和读状态放在同一个同步任务里——window 上的监听也会收到真实的鼠标，页面重排后先前量的坐标作废。

## 用例总表

ID 与 `design.md` 的不变量互指；载体给文件名与测试名原文，可以直接 `--test-name-pattern`。健康检查的期望清单、五态判定与报告口径见 [design-health](design-health.md)，用例 T-H01–T-H08 在 [testing-guide-health](testing-guide-health.md)，真机判据是 M-22。闲置折叠的用例 T-ID01–T-ID15 见 [testing-guide-idle-fold](testing-guide-idle-fold.md)，真机判据是 M-24；图片与附件的用例 T-IMG01–T-IMG03 见 [testing-guide-images](testing-guide-images.md)，真机判据是 M-25；技能重注入的用例 T-SK01–T-SK49 见 [testing-guide-skill-reinject](testing-guide-skill-reinject.md)，真机判据是 M-26 / M-27（T-SK41–T-SK49 设置页名单编辑器，M-28）。回放基线的用例 T-RP01–T-RP03 见 [testing-guide-replay](testing-guide-replay.md)。

### 归档与块

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-B01 | Block | 同一字节两次写入是同一块，块数不增 | I1 | `kernel.test`「the same bytes are one block, whoever sends them」 |
| T-B02 | Block | 全量读、行读、字节读都还原原文 | I3 | `kernel.test`「stores a span, reads it back by line and by byte」 |
| T-B03 | Block | 缺块报具名错误，不给空答案 | — | `kernel.test`「a missing block is a named failure, not an empty answer」 |
| T-B04 | Block | 检索大小写不敏感、行号不漂、可翻页 | I3 | `adgc-store` 的 `search_ignores_ascii_case_and_keeps_line_numbers` / `search_returns_context_and_cursor` |
| T-B05 | Block | 写入取出字节相同；会话键可安全落盘 | I4 | `adgc-store` 的 `put_and_fetch_round_trips` / `session_keys_are_filesystem_safe` |
| T-B06 | Block | 检索命中带块归档时间 `created_at` | R21 | `adgc-store` 的 `search_returns_context_and_cursor` |

### 笔记

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-N01 | Note | 笔记带 `compact-checkpoint` 源标记 | I5 | `fold.test`「marks a checkpoint note」 |
| T-N02 | Note | 规划器从最后一条笔记之后起算 | I5 | `adgc-core` 的 `plan::tests::starts_after_the_last_checkpoint` |
| T-N03 | Note | 笔记不比区间小就整次拒绝：零事件；归档里只留那块没人引用的原文 | I6 / I14 | `fold-e2e`「nothing is written when the note would not be smaller」 |
| T-N04 | Note | 头与正文语言随区间文本 | I7 | `fold.test`「a note is framed in its own language」；模板占位符由 `adgc-core` 的 `prompt::tests::substitutes_without_leaving_placeholders` 钉住 |
| T-N05 | Note | 笔记不顶替"最新真人 user" | I11 | `adgc-core` 的 `plan::tests::refuses_when_only_the_goal_and_its_note_are_left` |
| T-N06 | Note | 笔记头带「摘要于」本地时间；未给则不写 | R21 | `fold.test`「a note carries its summary time when one is given」 |

### 规划

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-P01 | FoldPlan | 起点落在 user/assistant；没有调用的结果不单独入区间 | I8 / I10 | `adgc-core` 的 `plan::tests::refuses_when_a_result_has_no_call_inside_the_span` |
| T-P02 | FoldPlan | 撞 developer 只收口，不整段拒 | I9 | `adgc-core` 的 `plan::tests::stops_before_a_developer_message_instead_of_refusing` |
| T-P03 | FoldPlan | 墙在中间只切一段 | I9 | `fold-e2e`「a developer message in the middle of a turn only splits the stretch」 |
| T-P04 | FoldPlan | 工具对与并行批次不劈开 | I10 | `adgc-core` 的 `a_boundary_never_splits_a_tool_call_from_its_result` / `a_parallel_batch_counts_as_answered_only_together` |
| T-P05 | FoldPlan | 强制折叠只放开条数窗口，最新真人消息仍在保护内 | I11 | `adgc-core` 的 `a_forced_fold_drops_the_soft_window_but_keeps_the_goal` / `keeps_the_newest_user_message_out_of_the_span` |
| T-P06 | FoldPlan | 0 条窗口 = 不按条数保护，其余硬规则照旧 | I11 | `adgc-core` 的 `a_zero_window_means_no_message_protection` |
| T-P07 | FoldPlan | 注入消息不顶替"最新真人 user" | I11 | `adgc-core` 的 `a_synthetic_user_message_does_not_stand_in_for_the_goal`；`fold-e2e`「a time stamp appended by the harness is not the newest user message」 |
| T-P08 | FoldPlan | 低于地板拒，理由带"差多少" | I12 | `adgc-core` 的 `refuses_small_ranges`；`fold-e2e`「nothing is written when the span is too small」 |
| T-P09 | FoldPlan | 单轮会话从 goal 之后折，且折完还能再折 | I11 | `adgc-core` 的 `a_single_turn_session_can_still_fold_after_its_goal` / `a_second_fold_after_a_mid_turn_note_still_has_something_to_fold`；`fold-e2e`「a session that never hands the turn back is still foldable」 |
| T-P10 | FoldPlan | 胖尾巴不拓宽窗口 | I11 | `adgc-core` 的 `a_fat_tail_does_not_widen_the_window` |
| T-P11 | FoldPlan | 已结束回合的目标可折：settled 尾部把已答完回合并进区间，不再硬保护 | FoldPlan·I11 / FoldPlan·I22 | `adgc-core` 的 `a_finished_turn_is_folded_not_protected` / `an_unknown_tail_still_protects_the_newest_user_message` |
| T-P12 | FoldPlan | 开启回合只保护该回合目标；回合开启但其消息尚未入面时无可保护、全折 | I11 | `adgc-core` 的 `an_open_turn_keeps_its_goal` / `an_open_turn_without_its_message_folds_everything`；`fold.test`「planTail names the open turn, or says the tail is settled」；`kernel.test`「open_turn decides whether an answered turn is still protected」 |
| T-P13 | FoldPlan | 目标按 `source.kind` 分档：优先最后一条真人 user（`user`/无 source）；该回合无真人时才用投递型任务（`bot`/`schedule`/`skill-invocation`/`goal`/`user-question-reply`/`agent-message`）；更次的注入（`agent-instructions`/`user-approval`）；后置补充上下文（`insert-context`）永不夺档 | FoldPlan·I11 | `adgc-core` 的 `a_delivered_task_is_the_goal_when_no_user_message_exists` / `a_later_supplementary_context_never_steals_the_goal` / `a_later_supplementary_context_never_steals_a_delivered_task` / `an_agent_message_does_not_steal_the_goal_from_a_user_request` / `an_injected_block_in_the_same_turn_is_not_the_goal` |

### 折叠落地

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-R01 | FoldRun | 四事件齐全、相邻、id 一致、轮号一致；全程不写 `system/message` | I13 / R11 | `fold-e2e`「a fold prices its span, then replaces it」 |
| T-R02 | FoldRun | 平台自家的读取器接受这份日志 | I13 | `fold-e2e`「the log this plugin writes is a log the platform can load」 |
| T-R03 | FoldRun | `shadowedSeqs` 覆盖整段且不含被保护者；`shadowedTokenCount` 是启发式价 | I13 / I17 | `fold-e2e`「a fold prices its span, then replaces it」 |
| T-R04 | FoldRun | 摘要失败不写事件、不落块 | I14 | `fold-e2e`「a failed summary writes neither an event nor a block」 |
| T-R05 | FoldRun | 替换被拒也要写带原因的收尾标记 | I15 | `fold-e2e`「a replacement the log refuses still closes the bracket」 |
| T-R06 | FoldRun | 区间在摘要期间变了就整次放弃，连 start 都不写 | I16 | `fold-e2e`「a span that moved while it was being folded is left alone」 |

### 用户命令、触发入口与压缩引擎

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-U01 | `/hotfold`、`/coldfold` 命令 | 有 `commands` 服务时两条都注册、无则缺省不报错，六工具照旧 | — | `plugin.test`「the /hotfold and /coldfold commands ride in only when a command registry is present」/「no command registry, no fold commands - and the tools still load」 |
| T-U02 | 折叠门、`/hotfold`、`/coldfold` 命令 | 命令走与工具相同的折叠门（`plugin/lib/fold-door.mjs`）：四事件齐全、回报文案一致；`coldfold` 走冷形状而 `hotfold` 走热形状（请求首条 system 不同），两者共用一把在飞锁（同时触发只付一次）；门本身按会话一把锁、撞上答 `busy`、提醒基线只在 `folded` 时清一次、闲置预热的上报按门给参数 | I13 | `command.test`「the registered /hotfold command runs and reports the same way the tool does」/「the /coldfold command folds through the cold shape, unlike /hotfold」/「hot and cold folds share one in-flight guard across both commands」；`fold-door.test`「a session folds one at a time: the second caller is told busy」/「the reminder baseline resets once on a landed fold and never on a refusal」/「the idle preheat report follows the door: ordinary, direct, or not at all」 |
| T-U03 | `/hotfold` 命令 | 命令后的文字逐字作为 `focus` 进摘要请求；空输入不带 focus | — | `command.test`「the registered /hotfold command runs and reports the same way the tool does」/「an empty /hotfold still folds, and sends no focus line」 |
| T-U04 | `/hotfold` 命令 | 无可折以 `success` 带原因回报（同 `/compact` 空历史）；无会话为 `error` | — | `command.test`「a /hotfold with nothing to fold is a success carrying the reason」/「a /hotfold without a live session is an error, not a throw」 |
| T-E01 | CompactionEngine | 压力未到、或可折段低于 minFoldTokens：返回 null，零写入 | CompactionEngine·I49 | `compaction-engine`「pressure below the threshold is a no-op that writes nothing」/「a stretch below minFoldTokens is a no-op even above the pressure threshold」 |
| T-E02 | CompactionEngine | 超阈值即折：四件套顺序、事务身份与 seq 对得上、启发式计价、带身份的 checkpoint 笔记；平台读取器可重开（M-1 判据） | I13 / I17 / CompactionEngine·I48 | `compaction-engine`「pressure above the threshold folds through the one fold path, in platform order」 |
| T-E03 | CompactionEngine | context-overflow 低于阈值也强制折一次；compactNow 的 sourceCommandId 贯通三件事件与笔记 source、settled 会话 turn 为 null、可重开 | I13 | `compaction-engine`「context-overflow folds even below the pressure threshold」/「compactNow returns the full transaction identity, carries the command id, and reopens」 |
| T-E04 | CompactionEngine | 失败分类诚实：忙→busy 零写入；start 前摘要失败→summary 零事件；start 后替换被拒→补带 error 的 end 并报 commit；悬挂 start 入场即拒（busy） | I15 / CompactionEngine·I49 / ·I50 | `compaction-engine`「a busy agent fails as busy and writes nothing」/「a failed summary writes no event and is named "summary" (I15, before start)」/「a replacement refused after the start leaves an end carrying the error (I15)」/「a dangling compaction/start locks the session: busy, and nothing is written」 |
| T-E05 | CompactionEngine | `_resolveSpec` 报配置比例 × 路由窗口的预算口径；宿主承载不了服务时引擎不注册、六工具照常、apply 不抛 | — | `compaction-engine`「_resolveSpec reports the budgets the engine acts on」/「a context that cannot host a service keeps the plugin, minus the engine」 |
| T-E06 | CompactionEngine | compactRegion 折显式区间；位置反向或缺失被拒；数字序倒置但表面序合法的区间照折（替换落盘后的真实形状） | — | `compaction-engine`「compactRegion folds the named span; a reversed or missing range is refused」/「compactRegion folds a positionally valid range whose seqs are not monotonic」 |

### 内核与二进制

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-K01 | KernelProcess | 握手报版本、协议号、归档位置 | I18 | `kernel.test`「hello names the protocol and where the archive lives」 |
| T-K02 | KernelProcess | 未知方法保留自己的错误码 | I18 | `kernel.test`「an unknown method keeps its own code」 |
| T-K03 | KernelProcess | 死掉的内核由下一次调用换掉 | I19 | `kernel.test`「a dead kernel is replaced by the next call」 |
| T-K04 | KernelProcess | 每次 spawn 重新解析二进制路径；`restart` 换进程不关门（旧子进程退出、在飞的调用以 `EXITED` 失败、内核仍可用、没跑时是空操作） | I20 / I46 | `kernel.test`「the binary is looked up again for each spawn」/「a restarted kernel is a new process, not a closed door」/「restarting kills the call that was in flight and leaves the kernel usable」/「restarting a kernel that is not running is a no-op」 |
| T-K08 | KernelProcess | 停止应答的内核被杀掉，下一次调用能拉起新的 | I19 | `kernel.test`「a kernel that stops answering is killed, and the next call starts a new one」 |
| T-K09 | KernelProcess | 两个调用排队不交错：应答时最多只有一个在路上 | I18 | `kernel.test`「two calls in flight are queued, not interleaved」 |
| T-C16 | SessionStats | 旧内核（不认 `slot`）下台账完全不写：先发一次 `state.list` 探测，探测失败即整条静默，绝不落到增长基线 | SessionStats·I41 | `stats.test`「an older kernel that does not know the slot turns the ledger off, not on」；[人] 真机：旧内核 + 新插件，折叠后 `session_state` 不变、状态条不出现 |
| T-K10 | KernelProcess | `state.get` / `state.put` / `state.list` 的 `slot` 分两槽（缺省 growth / stats）：写入互不覆盖、`list` 按槽整表倒序列出、未知槽报 `bad_request` | SessionStats·I39 | `kernel.test`「the growth baseline and the ledger are two slots, listed one slot at a time」 |
| T-K05 | KernelProcess | 头里的超长字段与畸形 UTF-8 都被安全处理；`search` 结果页超 16 位头改走载荷、超大页不打崩内核（回 `hits_in_payload`、事后 `ping` 仍通） | I18 | `adgc` 的 `frame::tests` 三条；`kernel.test`「a search page too big for the header rides the payload and the kernel survives」/「a response too big for the header is refused, not fatal: the kernel keeps serving」；`fold-e2e`「recall of a page too big for the header still reaches the model through the payload」 |
| T-K06 | StagedBinary | 副本被运行；换源得新副本并淘汰旧份 | StagedBinary·I21 / ·I22 / ·I23 | `stage.test`「the kernel is copied out of the workspace and run from the copy」/「a rebuilt kernel gets its own copy and the old ones are pruned」 |
| T-K07 | StagedBinary | 裸名、缺失文件、不可写缓存都不致命 | StagedBinary·I21 | `stage.test`「a missing or bare name is left alone」/「an unwritable cache keeps the original path and says so」 |
| T-K11 | KernelProcess | `cleanup` 走通：删本地已删会话的整卷归档、保留仍存在会话的块与暂存 | R24 | `kernel.test`「cleanup purges a deleted session and keeps the live one」 |

### 工具结果减重

Slim / ToolSpill / 台账的用例见 [testing-guide-slimming](testing-guide-slimming.md)；指令文件变更注入的 diff 化见 [testing-guide-instruction-diff](testing-guide-instruction-diff.md)。

### 触发时机（冷路 / 强制折叠 / 提醒）

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-T01 | 闲置唤醒冷折叠 | 静默够久就在这一步之前折；短静默、非首步、关模式都不折；自定义闲置时间移动触发点 | — | `plugin.test`「a session that wakes up after the cache expired folds before the step runs」/「a short silence, a later step and a zero setting all leave the cache alone」/「a custom cache lifetime moves the trigger」 |
| T-T03 | 静默计量 | 静默从上一轮结束量到本轮开始；本轮自己认领的消息不遮蔽它；唤醒期的记账、装载时间戳、重启写入的空消息都不算活动 | — | `fold.test`「a silence is measured from the end of the last turn to the start of this one」/「what the turn claimed after its own start does not hide the silence」/「bookkeeping stamped at the wake-up does not count as activity」/「a load-time stamp inside an interrupted turn is not activity」/「the empty message a rewind writes is not work」 |
| T-T05 | 静默计量 | 被打断的轮从最后一次真活动量起；审批、工具派发、纯图片/纯文件用户消息算活动，空白文字与 rewind 不算；扫不到边界就答"不知道"，不猜 | — | `fold.test`「an interrupted turn is measured from its last activity, not its start」/「an approval asked inside an interrupted turn is work」/「an image-only user message inside an interrupted turn is work」/「a file-only user message is work while blank text and rewind stay out」/「a turn start further back than the scan reaches answers nothing」/「a log too short to hold a turn, or with no clock, answers nothing」 |
| T-T07 | 提醒 | 软首阈值随窗口缩放并止于 softGrowthCeiling | — | `plugin.test`「the soft threshold scales with the window and stops at the ceiling」 |
| T-T08 | 提醒 | 未理睬则逐档升级（软→半强制→强制），语气更直白；软提醒只谈检查点 | I51 | `plugin.test`「the unheeded ladder escalates soft, half-forced, then forced」；`fold.test`「a reminder is a checkpoint, never an ending」 |
| T-T09 | 提醒 | 步长过宽被钳到软首阈值；无读数时不发 | — | `plugin.test`「a step wider than the first threshold is clamped to it」/「the growth notice stays silent without a meter」 |
| T-T14 | 提醒（半强制阈值） | 默认 60% 与 30 万即开这一档（两个值都填 0 才关）；T2 算出来 > 0 就永远算半强制点（T1 只能更早不能把它挤没）：T1>0 且 T1<T2 先软后 T2 半强制，T1=0（softGrowthRatio=0 即关）或 T1≥T2 时软提醒不生效、到 T2 第一声就是半强制（Reminder 1 (half-forced)）；窗口未知或只填上限时用绝对上限；delay 的落点须低于它 | I54 | `plugin.test`「by default the half-forced rung is 60% of the window, capped at 300k」；`reminder.test`「a configured half-forced threshold is the second rung, and the step carries on from it」/「a half-forced threshold at or below the soft one fires first, as half-forced」/「a half-forced ceiling alone is the rung when the window is unknown」 |
| T-T10 | 强制折叠 | 到点自己折；折不动只记日志，不拦这一步 | R14 | `plugin.test`「a forced fold that cannot run leaves the step alone」 |
| T-T11 | 增长状态 | 重启（新进程、空缓存）后按归档基线续算，增长不归零；首次播种只在 envelope（system+tools）已计价时进行，空表/未含 tool 价的测量不落 0 基线，旧 0 基线一次性上锚自愈 | I29 | `plugin.test`「a restart continues the growth of a session instead of starting from zero」/「the real wiring seeds the baseline only once the tool envelope is priced, so a fresh session grows from the floor」；`fold-e2e`「a real fold persists the baseline, and a resumed session continues from it」；`reminder.test`「a fresh session does not seed a zero baseline before the request envelope is priced」/「a stored zero baseline self-heals to the first enveloped measurement」 |
| T-T12 | 增长状态 | 分叉与子代理都不继承父基线（平台不向插件暴露用户分叉的父 id），首步各以自身 token 起算；未含 tool 价的部分低读数不误下调有效基线，delay 从含地板的基线上投影 | I30 | `plugin.test`「a forked session starts from its own token, not its parent's」/「a subagent session does not inherit the baseline of its parent」；`reminder.test`「an unenveloped (partial) reading never re-anchors a valid baseline down」/「delay projects from the enveloped baseline, not from zero」 |
| T-T13 | 增长状态 | 内核 `state.put` / `state.get` 往返，缺失报 `found:false` | I29 | `kernel.test`「persists and replaces a session growth baseline」 |

### 软提醒与延迟（T-S）

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-S01 | 软提醒（第 1 档） | 增长到软首阈值即发一条英文软提醒；软提醒只作第 1 次、同档一次性；并报出本周期 delay 可填的完成度区间（有天花板 minPercent%-99%、无天花板 1%-99%、1-99 无解时明说没有可填份额；100% 是阶段结束改 fold，区间盖不住当前大阶段就拆小阶段再 delay） | I51 | `plugin.test`「the soft reminder fires first, then a delay lands the half-forced second rung」；`fold.test`「the soft reminder and the delay reply carry real numbers」/「the soft reminder names the share range this cycle accepts」；`reminder.test`「the soft reminder names the share range the ceiling leaves」/「the soft reminder names the share range delay accepts」/「with no ceiling the soft reminder names the whole 1-99 range」/「the soft reminder says no completion share fits this cycle」 |
| T-S02 | delay | 1–99% 把第 2 次（半强制）提醒重排为 grown×100/p 并按新阈值触发；仅在软提醒之后、每周期最多一次；100 回 fold、0 拒绝估值、非数字报错；投影落点（基线+next）须严格低于半强制阈值（设了才算）、强制折叠与压缩引擎阈值中的最小者，超过则拒绝并给出可填完成度区间、下一次提醒何时到与比原估算早多少（窗口未知时只看半强制阈值）；落点低于半强制阈值时以落点作该周期的半强制点（覆盖配置值） | I53 | `plugin.test`「the soft reminder fires first, then a delay lands the half-forced second rung」/「a configured half-forced threshold is the second rung, and delay can only pull it earlier」/「delay refuses the two ends and cannot schedule」/「delay refuses a projection past the forced-fold / engine ceiling, and a fitting share still schedules」；`reminder.test`「a delay landing below the half-forced threshold replaces it for the cycle」 |
| T-S03 | 升级与关闭排期 | 未 delay 则按 T1+step 升到半强制（设了半强制阈值时落在 T2）、再每 step 升强制；半强制后 delay 一律拒绝 | I51 / I52 | `plugin.test`「the unheeded ladder escalates soft, half-forced, then forced」/「the half-forced rung closes scheduling for the rest of the cycle」/「delay after the second rung reports scheduling is closed」 |
| T-S04 | 提醒模块（接口） | 跨 `reminder` 接口（假 measure + 内存 store）验证：阶梯升级、delay 一次性与重排、forceFoldAt 静默、reset 重锚清阶梯、窗口未知退到 softGrowthCeiling 绝对锚 | I29 / I30 / I51–I54 | `reminder.test`（28 例） |
| T-S05 | 窗口未知 | measure 的 window=0 时 T1=softGrowthCeiling、step=T1、forceFoldAt 不生效、文案省百分比 | I31 | `reminder.test`「an unknown window falls back to the soft ceiling as the absolute anchor」 |

### 摘要请求

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-U01 | 摘要 | 冷路重放丢掉 harness 注入，保留真人消息与模型答复 | — | `summarise.test`「the replay holds the conversation and drops what the harness injected」/「a model turn is replayed whatever its source is called」 |
| T-U02 | 摘要 | 推理块不重放；只含推理的消息不留成空消息 | — | `summarise.test`「reasoning is not replayed: it is a draft, not what the session did」/「a message that held only reasoning is not sent as an empty one」 |
| T-U03 | 摘要 | 热路用会话自己的请求加一条新消息；代价被报出来 | — | `summarise.test`「a warm fold asks with the session's own request, plus one new message」/「a summary reports what it cost, so a warm fold can be proved warm」 |
| T-U04 | 摘要 | 区间末是工具调用时把答复一并带上 | I10 | `summarise.test`「a stretch that ends on a tool call takes its answers along」 |
| T-U05 | 摘要 | 引导句数的是请求真正携带的条数；形状由调用者定 | — | `summarise.test`「the guide counts the messages the request actually carries」/「the shape the caller decided is the shape that is sent」 |
| T-U06 | 摘要 | 两分钟不回话就失败，不留悬挂 | R13 | `summarise.test`「a summary that never answers gives up instead of hanging」/「a summary that answers in time comes back as text」 |
| T-U07 | 摘要 | 传输错误不带调试散文；模型缺服务商被具名拒绝；只填模型不填档位时从最低档起；无路由回退冷路 | — | `summarise.test`「a broken transport is reported without its debugging essay」/「a summariser model without a provider is refused by name」/「a chosen model with no chosen effort starts at the bottom rung」/「a session with no route falls back to a cold request instead of failing」 |

### 设置与消费方契约

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-C01 | 配置 | 设置页字段集 == 插件真读的键，不多不少 | — | `client.test`「the form shows every setting the plugin reads, and no key it would ignore」 |
| T-C02 | 配置 | 中英词条齐全；表单拒绝的与 schema 拒绝的一致 | — | `client.test`「it offers both languages for every label it renders」/「the form refuses exactly what the schema refuses」 |
| T-C03 | 配置 | 会话中途改值下一次调用即生效 | — | `plugin.test`「a setting saved mid-session is already in force on the next call」 |
| T-C04 | 配置 | schema 已删的键被报出来，不当默认值吞掉 | — | `plugin.test`「a config key the schema dropped is reported, not silently defaulted」 |
| T-C20 | 配置 | 28 键单一描述源：client 的 GROUPS/FIELDS 由 `lib/config.mjs` 生成、无手抄漂移；DEFAULTS、schema 的 min/max、resolveConfig 强转都由同一份派生 | — | `config.test`（9 例：client 块漂移 + DEFAULTS/强转/schema 界/字段覆盖） |
| T-C21 | 折叠请求与裁决 | `fold` 与只读 `budget` 共用 `plugin/lib/plan.mjs` 的 `askPlan` 与 `foldVerdict`：问内核的请求只有一份（`merge_notes` 由表面上的笔记推出、`relax` 归调用方），内核 `plan` 的 reason / tokens / 区间 / too_small 差额翻成同一套数字与该说的话；budget 走 `advice:false`、fold 走 `advice:true`，数字一致、只差收尾句；表面有笔记时 budget 报的就是合并后的区间（曾漏 `merge_notes`：报 9000/1 而 fold 真取 15000/2） | — | `plan.test`（11 例：ok 映射、差额、nothing_foldable、tool_pairing、未知理由兜底、advice 开合、askPlan 的请求与默认值、空 body）；`fold-e2e`「budget reports the span the fold would really take, the note zone included」 |
| T-C05 | 界面 | 六个槽位、九个座位都注册（输入框上方四条：内核提示 `adgc-kernel` order 5、健康检查 `adgc-health` order 6、闲置预热警告 `adgc-idle-warning` order 7、折叠状态条 `adgc-fold` order 10；输入框下方统计条 `adgc-stats` order 2，落在用量 pill 与上下文占用环之间）；客户端与宿主同名 | — | `client.test`「it lands in every place the UI can show it」/「the client names the same plugin the server does」 |
| T-C06 | 工具 | 六个工具（fold / unfold / recall / budget / delay / stash）的 schema 与输出契约完整；stash 存 `content`、空串清空、折后一次性带回；参数与输出 schema 只用 PTC 类型生成器支持的 JSON-Schema 关键字（越界 `minimum`/`maximum` 会让整节点在 PTC 下塌成 `unknown`） | — | `plugin.test`「registers six tools with complete output contracts」/「the fold tool says why it needs a session」/「the six tools keep their schemas inside the PTC type-generator subset」 |
| T-C07 | 工具 | `budget` 报窗口、归档与可折区间 | — | `fold-e2e`「budget reports the window and the archive」 |
| T-C08 | 总开关 | 关掉之后不碰任何东西 | — | `plugin.test`「a disabled plugin touches nothing」 |
| T-C09 | 界面 | 折叠状态条只有三态：折叠中（带已等秒数）、已折叠（Xk → Yk + 命中率 chip）、没折成（原因 + 对话未改动）；缺 `after` / `usage` 时降级，绝不印 undefined | FoldNews·I33 | `client.test`「the banner says one of exactly three states, and never prints undefined」/「a fold that reported too little still renders」 |
| T-C10 | 界面 | 命中率 = `cacheRead ÷ (input + cacheRead + cacheWrite)`，三项互斥；服务商没报 usage 就不显示 chip，绝不写成 0%；低命中（<60%）也如实写「缓存 X%」而非「未命中缓存」 | FoldNews·I34 | `client.test`「the cache share is cacheRead over the three exclusive buckets」 |
| T-C11 | FoldNews | 一条记录从 working 走到 folded / unchanged，没算出来的字段留 null；每会话一条、最多 8 条、可丢 | FoldNews·I32 / ·I33 / ·I35 | `news.test`「a fold is one record that walks from working to folded」/「a fold that did not land keeps the reason and loses nothing else」/「only the newest eight sessions are kept」 |
| T-C12 | FoldNews | `adgcNews.latest()` 零参、返回 `{sessions:{[id]:record}}`；宿主没有网关时静默不注册、其余照常；折后能读回同一块号与成本 | FoldNews·I35 / ·I36 | `news.test`「the service serves the table, and a broken store is still not an error」/「a host without a Gateway keeps the fold and registers nothing」；`fold-e2e`「the fold leaves its cost in the log and a record the banner can read」 |
| T-C13 | 界面 | 统计条只读三样：折 x / 裁 y / 压 z，空格分隔；只显示 >0 的项；皆 0（或还没读到记录）时没有读数文字，统计条只剩末尾一枚 `▾`，仍是 skill 账本面板的入口（见 T-SK29）；没带会话时不渲染；悬停给出折叠省 / 削瘦省 / 段数 / 有损；运行中每秒跟上新数、换会话不继承上一会话的数 | SessionStats·I37 / ·I38 | `client.test`「the strip reads 折 x 裁 y 压 z, and only counts what happened」/「a switched-to session shows its own counters or a bare caret, never the last one」/「the ledger strip follows a run and never inherits another session」 |
| T-C14 | SessionStats | `adgcStats.latest()` 零参、返回 `{sessions:{[id]:record}}`；宿主没有网关时静默不注册、其余照常；存储坏了也只是空账 | SessionStats·I40 | `stats.test`「the service publishes one zero-argument method, and a broken store is not an error」/「a host without a Gateway keeps the ledger and registers nothing」/「a broken or junk archive starts the ledger empty instead of refusing」 |
| T-C15 | SessionStats | 折叠落地才入账（省额与横幅同一组数字），被拒的折一条都不记 | SessionStats·I37 / ·I38 | `fold-e2e`「the fold leaves its cost in the log and a record the banner can read」/「nothing is written when the span is too small」 |
| T-C17 | 清理面板 | 存活会话集从 `sessions` 目录与回收站索引读、UUID 归一；面板把报告读成一句话（已删会话数 / 暂存段数 / 块数 / 释放量），输入天数校验、二次点击确认 | R24 | `cleanup.test` 的 `scanLiveSessionIds` / `normalizeSessionId`；`client.test`「the cleanup panel reads a report into one sentence」 |
| T-C18 | 界面 | 页面窄于 640px 时统计条整条不渲染（不再把宿主读数挤成省略号）；视口变宽带回来、再变窄再让位，全程不重挂载；宿主没有窗口时按宽处理；还没折过、只剩 `▾` 时也一样让位、变宽回来 | SessionStats·I43 | `client.test`「the strip claims room the page can spare, and none it cannot」/「a page too narrow for the strip hides it instead of narrowing the host readings」 |
| T-C19 | 界面 | 输入框上方那条内核提示条：只有 `missing` / `stale` 与 `fix=download` 同时成立才出现（平台没有预编译内核、路径被配置钉死都不出现），且两支各说各的——没装是红条「安装」，过期是琥珀条「更新」并报出两份版本号；点按钮之前不取任何字节，安装中按钮禁用且重复点击不再发请求，成功后自报「已安装」/「已更新」并在 6 秒后消失，失败按四种原因说清楚并把按钮还回来（还回来的仍是原动词）；叉掉即结束、轮询不再把它带回来；别处装好或换新的内核在下一拍撤掉这一行 | R26 / I47 | `client.test`「the kernel line shows for the two states a download would fix, and names which one it is」/「nothing installed: one line above the composer, nothing fetched until it is clicked, and it closes itself six seconds after installing」/「a kernel older than the plugin: same row, amber, and the verb is update」/「both sentences are whole in the shipped dictionaries, and they are not each other」/「a download that lost to another copy says so, stays, and still watches」/「mid-flight: the row keeps the click it started on, and a moot failure says nothing」/「a failed install says why and gives the button back」/「closing the line is final for this page, and the poll does not bring it back」/「a kernel replaced somewhere else retires the line on the next poll」/「a failed call carries its reason to the row, and says so plainly when it has none」/「a page whose kernel works keeps no timer alive for a line nobody can see」/「the two thirty-second docks skip their poll while the page is hidden too」/「a Host with no update service shows no line rather than a dead button」 |
| T-C22 | 内核提示条 | phase→view 决策收在纯函数 `kernelBannerView`（installed / installing / failed+gap / idle 四态 + 无行时 null + stuck installed 的色取自 acted）；颜色、动词、文案由同一个 gap 值决定（R26）；`KernelDock` 只留 phase 状态机与副作用 | R26 / I47 | `client.test`「the banner view: one shape per phase, colour and verb off the same gap」/「the banner view: the idle row is the plain sentence by state, nothing when clean」/「the banner view: a failed row with no gap left says nothing; a stuck install keeps the click colour」 |

### 更新与内核下载

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-C23 | 界面 | 「高级」块默认折叠、正文不渲染（值仍随 FIELDS 载入与保存，折叠只是视觉）；点标题即展开，露出保护条数 / 再提醒间隔 / 尾部比例；半强制阈值两个键在默认展开的「折叠」组里；展开态是模块级量，DSH 存活期保持不变、整页刷新重置 | — | `client.test`「the advanced block starts collapsed and holds the knobs nobody touches」；`config.test`「the knobs nobody touches by default live in the advanced group」 |
| T-C24 | 界面 | 页脚「还原默认」两段式确认：两击都只改表单不发请求——第二击把全部字段填回描述源默认值（显示单位），高级组有键要变就先展开让人看见；全一致时提示无需保存且保存键保持禁用，有差量才提示按「保存」生效；按「保存」走现有差量（percent ÷100 落库、保留两位小数、与当前一致的键不发 op；空串只在默认值也空时落 unset，默认值非空的键留空写空串）；保存被拒时那句提示随之撤掉，手改或放弃修改都收回确认态 | — | `client.test`「the restore button asks twice, then fills the form with the defaults; save applies them」「a share typed with decimals is a change, not a rounding difference」 |
| T-D01 | 版本 | 版本按数字比较，正式版高于预发布；四个发布目标都有三元组 | — | `update.test`「versions compare numerically and a release beats its prerelease」/「every release target this project builds has a mapping」 |
| T-D02 | 压缩包 | 能从发布 zip 里读出内核；插件 tgz 解到 `package/`，越界条目被拒 | I25 | `update.test`「a kernel is read out of the release zip」/「a plugin tarball is read back, package prefix and all」/「a plugin tarball unpacks under package/ and refuses to escape it」 |
| T-D03 | 自更新 | 只替换旧版本发布过的文件，保留下载的内核等未发布文件 | I25 | `update.test`「installing over an old package replaces shipped files and keeps what it never shipped」 |
| T-D04 | 自更新 | 开发链接与开发克隆被拒绝，绝不覆盖工作树 | I25 / R16 | `update.test`「a linked working copy is never overwritten by the update button」 |
| T-D05 | 下载 | sha256 对得上才用；对不上就丢弃并报错 | I24 / R15 | `update.test`「a download is used only after its checksum agrees」 |
| T-D06 | 状态 | 卡片能读到插件版本、平台，以及内核自己报的版本（不是"有没有文件"） | I27 / I44 | `update.test`「the card can say which version and platform it is looking at」 |
| T-D11 | 内核状态 | 五态与那个唯一动作：`ready` / `stale`+`download` / `stale`+`pinned` / `missing` / `unknown` / `unsupported`；读不出版本不判旧，解析不出的插件版本不判旧；`unknown` 只在"文件就是下载槽"时给按钮，配置钉死的路径一律只给说明；卡片拿不到 `kernel`（宿主未重载）时说明原因而不是留一片省略号 | I44 / I45 | `update.test`「the kernel row answers with its own version, not just whether a file exists」；`client.test`「the kernel row reads its own version and offers the one action that changes it」（同时锁「来源 · 路径」那行、`shortPath` 只从头部整段省略，以及「缺失时那行说明下载落点」） |
| T-D12 | 内核解析 | 下载副本只在**严格更新**时顶替解析到的那份（相等/更旧/读不出保持原顺序，显式配置的路径永不被顶替，盘上一份都没有时报出下载会落的位置）；更新时先停内核再写 `binDir`，下载或校验失败一次都不停——不许拿坏下载换走能跑的内核；写不进去（停的那一刻被别的会话重新拉起）就再停一次，三次为止，不为一个占住的路径无限停内核 | I45 / I46 / R25 | `update.test`「a downloaded kernel takes over only once it is strictly newer than the winner」/「a configured kernel path is never displaced by a download」/「with nothing on disk the answer is the slot a download would fill」/「a kernel is asked its own version, and a file that will not answer is not guessed at」/「the kernel is stopped before its file is replaced, and only once the bytes are in hand」/「a kernel another process runs is retried, then reported as busy - a plain write error keeps its own reason」（真起一个内核子进程占住文件，锁 `reason:kernel-busy` 与「非占用错误不得冒充它」）/「a download that does not become the kernel that runs says so instead of claiming success」 |
| T-D07 | 服务 | 宿主服务发布四个零参方法，typertRemote 与服务描述符齐全 | I26 | `update.test`「the Host service publishes the four methods the card mounts」；`client.test` 的 REMOTE_CONTRIBUTION 契约用例 |
| T-D08 | 服务 | 宿主没有 `ctx.provide` 时安静退场，不阻断插件 | I26 / R17 | `update.test`「the update service stays quiet where the host publishes none」 |
| T-D09 | 检查/下载 | 给定 release 能比较版本；核心 zip 校验后解到 binDir；asset digest 可替代 SHA256SUMS；取不到 release 时按「状态 + 出处」说清是哪一种失败——只有**直连** api.github.com 的 404 才是「这一版没发布」、403/429 才是「被限流」，镜像的状态是镜像自己的事、没有任何答案＝连不上，绝不把断网或镜像故障说成「还没发布」 | I24 / I27 | `update.test`「checkUpdate compares a supplied release to this package version」/「a kernel download is unzipped into binDir after its checksum agrees」/「an asset digest from GitHub is enough without a separate checksum file」/「a release failure is named by what it was, and only a direct status is evidence」/「downloadAny keeps the direct route's status as ground truth over a mirror's」；`client.test`「a failure the user can act on is named, and an unnamed one still says what happened」 |
| T-D10 | 界面 | 受保护 remote 代理（读 `remote.adgcUpdate` 即抛 "without inject"）下设置页仍渲染，不整段空白 | I28 | `client.test`「renders the settings section even when the guarded remote proxy throws on adgcUpdate」 |

## FoldRun 迁移矩阵（每条迁移都要有一个用例守着；没有用例的迁移等于没定义）

| 迁移 | 触发 | 应发生 | 守卫用例 |
| --- | --- | --- | --- |
| 起点 → Planning | 规划器算出合法区间 / 算出拒绝理由 | 只算，不改会话 | T-P01–T-P13 |
| Planning → Refused | 太短、只有 goal 与笔记、工具对不配平、区间在保护窗口内 | 返回 `deferred` 与原因，零写入 | T-P08、T-N05、T-P04 |
| Planning → Summarising | 有合法区间 | 发一次模型请求，会话仍未动 | T-U01–T-U07 |
| Summarising → Aborted | 请求报错、超时、模型回空、归档失败 | 抛错，零事件、零块 | T-R04、T-U06 |
| Summarising → Archived | 笔记到手 | 归档落块；尺寸与区间还没校验 | T-B01、T-R01 |
| Archived → Aborted（start 之前） | 笔记不比区间小；区间在摘要期间变了 | 抛错，零事件；归档里会留一个没人引用的块 | T-N03、T-R06 |
| Archived → Aborted（start 之后） | 平台拒绝 `user/message` | 补写带原因的 end 再抛出；start 与 summary 已在日志里 | T-R05 |
| Archived → Applied | start、summary、替换三件写成功 | surface 已改，还差收尾标记 | T-R01、T-R02 |
| Applied → Closed | 收尾标记写成功 | 四事件齐、会话下次能加载 | T-R01、T-R02 |
| Applied（收尾失败，停在 Applied） | `compaction/end` 写失败 | 只记日志，折叠仍算成功 | 人工项 M-7 |

## 消费方契约

改动这些地方之前，先确认下游谁在读：

| 契约 | 谁在读 | 守卫 |
| --- | --- | --- |
| 四事件顺序与 `shadowedSeqs` | 平台的日志读取器（下次加载会话时） | T-R01、T-R02 |
| `shadowedTokenCount` 的口径 | `dsh-token-meter` 的影子计价 | T-R03 |
| 工具结果只换 `content` | `dsh-session` 的 `assertToolResultRewrite` | [testing-guide-slimming](testing-guide-slimming.md) 的 T-S01 |
| `budget` 的输出键 | 模型（工具描述里承诺过） | T-C07 |
| 配置键集合 | 设置页（`client.js` 的 `FIELDS`） | T-C01、T-C04、T-C20 |
| 服务的方法与返回形状 | 设置页更新卡 / 清理面板 / 健康检查、折叠状态条、会话台账与 skill 账本（`client.js` 的 `REMOTE_SEATS` 一行一命名空间，描述符、每命名空间各一次 `ctx.inject`、`seams.remotes` 记账与 seat handle 全由它派生，共用一次 `$mount`；`client.test` 的「one REMOTE_SEATS row is the only place a namespace is written」「a seat handle: get, subscribe, call; a failed answer is null, never a throw」） | T-D07、T-C12、T-C14、T-H06、T-SK16–T-SK20、T-SK28–T-SK40、`client.test` |
| 内核帧格式与错误码 | 只有本仓库的 `kernel.mjs` | T-K01、T-K02、T-K05 |

## 人工 review 项

机检盖不到、只能人判的，登记在这里；每次发版前过一遍。M- 编号与 design.md 的产品红线 R1–R30 是两件事，别混。

真机折叠在独立 DSH 实例里的复现步骤与本次留档见 [testing-guide-real-machine](testing-guide-real-machine.md)（M-1）；指令注入的真机判据见 [testing-guide-instruction-diff](testing-guide-instruction-diff.md)（M-21）。

| ID | 判据 | 判定人 |
| --- | --- | --- |
| M-1 | 真机会话跑一次折叠后，用平台的日志读取器重开该会话，能正常续接 | 发版人 |
| M-2 | 热路日志里 `cacheReadTokens > 0`：说"复用了前缀"就必须有命中证据，为 0 就是冷路伪装成热路 | 发版人 |
| M-3 | 仍存在会话的归档只增不减、id 不复用：存储层唯一的删除路径是清理面板（只清本地已删会话的整卷归档与超龄 spill，见 R24）；内容寻址下同一段字节永远同一个 id，仍存在会话的块没有删除或"复用"的入口 | 发版人 |
| M-4 | 受限会话（工作区可写）默认配置下能折：日志不出现"拒绝访问"；Linux / macOS 尚未验过，首次在别的平台跑要留档 | 发版人 |
| M-5 | 提醒文案通读一遍：只说"折"，不说"收工"；升级档才提 `unfold` / `recall` | 文案改动者 |
| M-6 | 设置页每个 `?` 气泡的话与实际行为一致（尤其"只用于唤醒时那次折叠"这类范围限定） | 文案改动者 |
| M-7 | 收尾标记写失败时，日志里有"folded, but the closing compaction/end could not be written"，且该会话仍能被平台读取器加载 | 发版人 |
| M-8 | 设置页更新卡：插件一行、内核一行各问各的。内核行显示内核自己报的版本；缺内核时点「下载内核」，点完下一次调用即用新内核（不用重启 DSH）并能折一次；内核比插件旧时显示「内核过期，应为 vX」与「更新内核」，点完这一行立刻变成新版本号，折一次走通 | 发版人 |
| M-9 | 非 link 安装上点「更新」，重启后版本号前进、配置与归档都还在；开发链接显示的是 git 更新提示；断网时点「检查更新」/「更新内核」说的是「连不上 GitHub」而不是「vX 还没有发布」（I24） | 发版人 |
| M-10 | 真机：一个会话积累到提醒之后重启 DSH，再开同一会话继续，增长从原基线续算而非从 0（提醒/日志体现） | 发版人 |
| M-11 | 真机：从父会话「创建分支会话」，子会话首步增长从自身 token 起算（不继承父，符合平台约束）；父子之后各算各的 | 发版人 |
| M-12 | 真机：一个会话反复折到积累出多张笔记后，下一次折叠把全部旧笔记并成一条更高层笔记（现在有笔记就并、无阈值）；新笔记头列出被吞各块号与「摘要于」时间，`unfold` 任一子块号仍取回原始字节；平台能重开该会话 | 发版人 |
| M-13 | 真机：折一次时输入框上方出现「正在折叠对话 · … · 已 N 秒」，折成后显示「已折叠 N 条消息 · Xk → Yk」与命中率 chip，8 秒后自己消失；强制折到 80% 时按输入框「停止」，状态条 1 秒内消失；没折成时显示原因与「对话未改动」，20 秒后消失 | 发版人 |
| M-17 | 真机：手机宽度（页面 ≤640px）下统计条整条不显示，输入框下方那行只剩宿主自己的读数与占用环，且「N 轮 … 步」不再被压成只剩几个字；把窗口拉宽到 640px 以上它自动回来，缩回去再让位；本会话什么都没折过时统计条只剩一枚 `▾`，窄页同样让位 | 发版人 |
| M-18 | 真机：输入框上方那条内核提示条两支都要看到——① 没有内核：红条 + 「安装」，点完 6 秒内自报已安装并消失，下一次调用工具即走通；② 内核比插件旧：琥珀条，写明手上那份与插件要的那两份版本号，按钮是「更新」，点完自报已更新、6 秒内消失、下一次调用走新内核；任一支失败一次（占住内核文件或断网）要写清原因且按钮按原动词恢复可点；叉掉后本次页面不再出现 | 发版人 |
| M-20 | 市场装一遍：干净 profile 里 `dsh plugin add '<稳定名 URL>'`（或从市场卡片点安装）装得上、2~4 秒完成，`--dump-config` 里 `dsh-adg-compact` 已挂载且 `compaction-basic` 让位；同一 profile 折一次走通；卡片拿得到图标与双语描述；装法与条目形状的真相见 [releasing](releasing.md) | 发版人 |
| M-22 | 真机：设置页「上下文折叠」底部出现「健康检查」——打开这一节自动跑一次完整检查，总状态、异常项（期望 / 实际 / 失去什么 / 怎么办）、尚未验证一段与报告路径都在；点「重新检查」再跑一次并覆盖写同一个 `.dsh/state/dsh-adg-compact/health-report.md`（中文正文 + 本机绝对路径，不含会话内容，维护者与非维护者的修复路径分开写）；人为断一条（把某个 Remote 服务的 `ctx.provide` 名字改错，或把 `conversation.composer.dock` 的槽位名改错）后刷新页面：设置区把那一项判成「部分降级 / 失效」并把实际名字写出来；断的是核心项（六个工具或内核）时输入框上方出现那条窄条，叉掉或点条身（整条都是命中区，I61）后本次页面不再出现 | 发版人 |
| M-23 | 真机：设置页「上下文折叠 → 闲置折叠 → 摘要用模型」，两个选择器点开就地长出「筛选框 + 列表」——服务商首行是「跟随会话」且为选中态；敲几个字只剩命中项（id 与显示名都吃），零命中显示「没有匹配项。」；↑↓ / Enter / Esc 与点选都能选，选完触发器显示新值（模型行显示模型名而不是 id）；保存后重开设置页仍是这个值；把 `summaryModel` 改成一个目录里没有的 id 再打开：那一行带「（已不在模型列表）」仍在、且可点；宿主目录里有读不到模型的服务商时，字段下方那一行把它列出来（原因在悬停里）。DSH 0.3.0-rc.2 上列表照常出现（此前读的是搬走的旧门牌，两个列表都空） | 发版人 |
| M-24 | 真机：设置页「闲置折叠」组默认「关」，三选一按「关 → 闲置预热折叠 → 闲置唤醒冷折叠」排序；选任一非关模式不填「闲置时间（分钟）」时保存被拦并提示，填 1 才存得上；选预热/冷时各显示对应警示原文，选关无警示。设「闲置预热折叠」+ 1 分钟，停手等待：到点出现一条英文合成用户消息并起一轮（模型按它调 fold，focus 自定；只一条），该预热轮结束不重臂，之后正常一轮结束才重新计时，重载或已逾期不补；勾「也预热子代理会话」才预热子代理；切「闲置唤醒冷折叠」+ 阈值，下一轮首步仍先冷折一次。让那次预热的 usage 的 actual 比 expected 与 mean5 都低 ≥20 点：该会话输入框上方出现警告条，悬停报 actual / expected / mean5；24h 后仍在、换会话看不到；点 × 即消失，点条身任一位置（文字、图标、右侧留白）也一样关、不必瞄准那个 ×，按下到抬起位移超过 4px 的拖选反而不算点击（位移 ≤4px 的连点选词仍算），刷新后也不回来；改设置、关模式不收回；折成后该预热轮立即结束（无下一模型消息），折被拒同样收住；再把「预热折叠由谁发起」切成「插件直接发起」、闲置时间设 1 分钟，停手等待：到点**不出现**那条英文合成用户消息，日志里出现一次直发折叠（`idle preheat (direct) …`），落地后不再触发第二次，重载也不补 | 发版人 |
## 真机验证留档

M-1 / M-10 / M-12 于 v0.3.1 在 Windows 真机（headless profile + 本机 magpie 模型）逐项验证通过；过程脚本与原始日志不入库。复核判据如下；为在短会话里可观测 M-10 的阈值行为，验证在一次性测试 profile 上临时调低 `softGrowthCeiling` / `minFoldTokens` 并置 `summaryEffort: low`（M-12 现在有笔记就并，无需阈值），被测的持久化与合并逻辑与默认同一套代码，结论对默认配置同样成立：

| 项 | 结果（v0.3.1 · Windows） | 复核做法与判据 |
| --- | --- | --- |
| M-10 | 通过 | 会话跑一段后归档 `session_state` 存基线与提醒计数；新进程 resume 同一会话再跑，基线 `tokens` 不变（不被重锚定），`notices`、`noticeTokens` 连续累加——从原基线续算而非归零 |
| M-12 | 通过 | 连续多次 `fold` 累积成多张笔记；有笔记后下一次折叠即把旧笔记并成一条（无阈值），新笔记头列出被吞块号与「摘要于」时间，`unfold` 任一子块取回原文；平台能重开该会话 |

| 项 | 结果（v0.6.0 · Windows · 2026-12-10 · 本次只动折叠状态条，M-10 / M-12 沿用 v0.3.1） | 复核做法与判据 |
| --- | --- | --- |
| M-1 | 通过 | `dsh adgtry --json` 真会话读三份大文件后调 `fold`（9 条 → 1 条笔记，9,601 → 184 token，块 `bab8af96a12`）；日志四事件相邻有序（start → summary → 带 `surfaceOp: replace` 的 user/message → end），`compaction/summary.usage` 被平台校验器接受；`--session-id` resume 同会话，模型能看到那条笔记并继续 |
| M-13 | 通过 | 真 web 实例折一次：出现「正在折叠对话 · 8 条消息 · 约 5.1k token / 已 4 秒」，折成后显示「已折叠 N 条消息 · Xk → Yk」+「缓存 97%」chip；与输入卡同宽同中线、一行 30px；8 秒后自行消失。芯片的 97% 来自真热路 usage（新输入 753 / 命中 21.1k / 输出 952），非猜测 |

| 项 | 结果（v0.11.0 · 2026-12-11 · 每行自述环境 · 折叠决策与减重未动，M-10 / M-12 沿用 v0.3.1） | 复核做法与判据 |
| --- | --- | --- |
| M-8 | 通过（内核比插件旧那一支；缺内核时的「下载内核」分支与插件行 M-9 未做） | 本机 Windows、package 以 `link:` 指向开发树：把 `target/release/adgc.exe` 换成 v0.10.0 资产里的 exe（sha256 `29932bd4…`）后，设置页内核行报过期并给出「更新内核」；点一次即取 `adgc-0.11.0-x86_64-pc-windows-msvc.zip` 里的 `adgc.exe`、校验后落到 `<DSH_HOME>\state\dsh-adg-compact\bin\adgc.exe`（3089920 字节，sha256 `05e5e67c…`，与资产里的 exe 逐字节相同，11:41 落盘），内核行随即变成 v0.11.0（来源：设置页下载），随后折一次走通（归档 11:41 落一块 117 KB 新 payload），宿主全程未重启。此刻 ① 是 0.10.0、④ 是 0.11.0，卡片报的正是 ④——顶替规则正反各验过一次。收尾坑：把产物换成外来文件之后 `cargo build --release` 不保证把它换回来（实测没换回，删掉产物重跑才回到自建），哪份在跑一律以 `target/release/adgc.exe --version` 为准 |
| M-14 | 通过 | 独立 profile（从现成 headless profile 复制，package 以 `link:` 指向开发树，archive 独立，`minFoldTokens 600`、`protectMessages 0`、`slimThresholdTokens 1500`、`summaryEffort low`）：run1 用 `read` 读 4 个中文大文件（各 11,532 字），run2 `--session-id` 复用同一会话调 `fold`（10 条 → 1 条笔记，4,862 → 125 token，块 `b72818cb4be`）。归档 `session_stats` 记 `folds 1 / foldSaved 4737 / slims 4 / slimSaved 10404 / segments 4 / lossy 4`，压 = 4,737 + 10,404 = 15,141；`foldSaved` 与横幅 4,862→125 完全一致，`slimSaved` 从内核尺下的 39,215 落到平台尺下的 10,404（同一段中文：平台估 2,883 / 内核估 11,089，约 3.8 倍）；同库 `session_state.growth_json` 仍是 11,628、独立一行未被覆盖；换一个进程重开同一归档（run2 就是新进程）读数累加正确 |
| M-15 | 待用户 | 统计条在真实 web GUI 的落点（「用量」pill 与占用环之间）、字色与 hover 文案，刷新页面后肉眼确认 |
| M-16 | 通过 | 独立 web profile（adgcleanweb，link: 开发树、归档隔离、minFoldTokens 600）：设置→上下文折叠→清理面板可见（天数额 30、`?` 说明已删会话数据也会删）；点「立即清理」变「再点一次确认」，4 秒不点自动退回；两次点完显示「已清理 1 个已删会话、2 段暂存、1 个折叠块，释放 68」。归档核对：孤儿块/孤儿暂存/活会话 40 天老暂存均删，活会话折叠块与新暂存保留，sessions 仅剩活会话。 |
| M-17 | 通过 | 真 web GUI（web profile，package 以 `link:` 指向开发树）：手机尺寸 390×844 下输入框下方只剩宿主自己的两枚读数与占用环，统计条整条不在；同一页面把视口按 1666 → 600 → 390 → 640 → 1666 逐档改并触发 `resize`，统计条严格按 640 阈值显隐（600 / 390 不在，640 / 1666 在「折 1 裁 113 压 167.1k」），全程未重挂载；`documentElement.scrollWidth == innerWidth`，无横向溢出。窄屏行宽 358px（=390 − 两侧各 16px）下宿主两枚读数的可见宽度从 33px / 44px 回到 91px / 111px——让出来的正是统计条那 113px |

| 项 | 结果（v0.12.0–v0.13.0、v0.15.0–v0.15.3、v0.16.0 之后 PTC 分块、v0.17.0 措辞复验 · 本机 Windows · 2026-12-11–12 · 每行自述版本 · M-10 / M-12 沿用 v0.3.1） | 复核做法与判据 |
| --- | --- | --- |
| M-18 | 通过 | 关掉 DSH → 删掉 `<DSH_HOME>\state\dsh-adg-compact\bin\adgc.exe` → 重启：输入框上方出现红条「内核未安装：折叠与减重都要靠它，点「安装」下载一次，装完下一次调用即生效。」+「安装」；点「安装」后文案换成「正在安装内核：装完下一次调用即生效。」、按钮变「正在下载内核…」且不可再点；约 6 秒后改说「内核已安装，下一次调用即生效。」并自行消失；随后折一次走通，宿主全程未重启。三态截图留档在会话里（缺内核 / 安装中 / 已安装） |
| M-1（引擎路） | 通过 | v0.13.0 之后的引擎适配层：headless 真 profile resume 会话，探针经 `ctx.compaction.compactNow` 走真 `runMaintenance` 折一次；四件套落盘后平台校验器 `assertReleasedV4Relationships` 接受，surface 上的笔记是带 `sourceCommandId` 的 checkpoint；引擎注册行在真机日志可见 |
| M-9 | 通过（断网那一支；非 link 安装的「更新」分支仍未做，沿用 v0.11.0 口径） | v0.13.0，Karing TUN 在跑、系统代理本就关着（ProxyEnable=0，插件只走直连）：hosts 把 `api.github.com`、`gh-proxy.com`、`gh-proxy.net` 三个域名指到 127.0.0.1（直连与两个默认镜像全断——v0.13.0 已发布，任一镜像活着都会变成成功路径），`ipconfig /flushdns`，重启 dsh。琥珀条点「更新」后几秒内显示「连不上 GitHub，这次没能完成；网络通了再试一次」（127.0.0.1 秒拒，不等 12 秒超时），设置页错误行同一张表同一句话，按钮按原动词还回，全程不出现「v0.13.0 还没有发布」；M-18② 的过期态同屏在验：卡片报「内核过期，应为 v0.13.0」（本地构建 · target\release\adgc.exe，v0.12.0）、按钮「更新内核」。删 hosts 块并刷 DNS 后确认干净（HOSTS-CLEAN）。两张截图（提示条 + 设置页）留档在会话里 |
| M-1 | 通过 | v0.15.0（只改折叠提示词措辞）：headless 真会话（magpie 模型）读两份文档产生 8 条消息；driver resume 同一会话经 `ctx.compaction.compactNow` 真折一次（热路复用会话前缀，5,169 → 449 token，块 `ba3aaee2914`）；四件套顺序落盘（start → summary → 带 `surfaceOp: replace` 的 checkpoint 笔记 → end），平台校验器 `assertReleasedV4Relationships` 接受；折后再 resume 一次正常打开（无更多可折内容），会话可续。v0.15.3：宿主重载到 0.15.2 后本真实会话 `fold` 复验投影修复——`status:folded`、只含声明键（`extraKeys=[]`、无事务泄漏）、块 46→47、137,609→46,003 token、续接正常；同场 `recall` 撞出既有缺陷：47 块·50 命中×5 行、约 164 KB 页塞爆 16 位头 → 内核退出、报 `EXITED`（`ping` 自动重生），修复后 `search` 头仅 24 B、164 KB 走载荷、内核存活；0.15.3 活会话终验（宿主重载到 0.15.3 后本真实会话）：`fold` 复折一次——`status:folded`、块 `bcad42702c7`、124 条消息 103,562 → 794 token、48 块、`extraKeys=[]`、续接正常；`recall` 窄查（`kernel`，limit 5）total 5，大页（`fold`，limit 50 / context 10）50 命中、首条 10,743 字符整页经载荷完整返回，事后 `budget` 仍正常（48 块＝内核存活），载荷解码路径通过 |
| T-S22 真机（PTC 分块） | 通过（v0.16.0 之后 · 开发树新版模块，重启后本会话 · web profile 的自定义 PTC 预设 `adg-ptc`） | 本会话即 PTC（`run_code` 是唯一直接工具）。① 读 6 个真实大文件的 `run_code`：6 个 `console.log` 块（400,103 B ≈ 100k token）各自独立裁剪——依次 `… N lines elided …`（index.js 2035 行、client.js 1663 行、design.md 181 行、testing-guide.md 多段、slim.rs 817 行、plugin.test 359 行），各带自己的 `[use unfold <块号>]`（6 个互不相同：`bb62dc60dc0` / `b982d2fa1b7` / `b40f4dfa0d8` / `bce33bf75fa` / `ba527811ded` / `ba7cd61b211`；注：testing-guide.md 对应的 `bce33bf75fa` 与合计 400,103 B 均为写入本条之前的观测——本条落进 testing-guide.md 后该文件自身变大、块号随之改变，其余 5 块重跑可逐字复现），小程序头、`[TOTAL]` 行与返回 JSON 原样未动；`unfold bb62dc60dc0` 取回第 223–229 行原文与文件一致。② 返回值独立裁剪（旧模块漏此项）：小 log `only-a-tiny-log-line…` 原样，`return 'RET-START '+ `z`×30000+` RET-END`` 被字符级截成 `… 29658 chars elided (of 30018) …` 并给 `[use unfold bf0e64645d8]`；`unfold bf0e64645d8` 取回 30,018 字符（`RET-START`+30000×`z`+`RET-END`）逐字一致。③ 合计 400,103 B → 87,184 B（≈100k → ≈22k token），6 块各自落进 4096 token 门槛 |
| M-1（提示词措辞 · 取回句 recall 先行） | 通过（v0.17.0 候选 · 本机 Windows · 本会话 web/自定义 PTC 预设 adg-ptc · 2026-12-12） | 本会话经 `fold` 工具真折一次：turns 22–28、144 条、199,183 → 678 token、块 `b28d87f4d3f`、归档 9,490 行。同一会话日志内新旧对照——重载前两次折叠取回句为旧措辞「要原话就读回原文，要一个细节就先检索它。」（块 `b2954a4e2f0` / `bbb3ade5628`），重载后本次为「折叠块通常很大，别直接整块 unfold——先用 recall 检索定位到相关行，再用 unfold … from_line/to_line 只取那一段」，合并句亦改为「先 recall 定位、再 unfold 按行分段取」；`plugin/lib/fold.mjs` 磁盘源码仅含新句、无旧句；dsh-context 面板的 checkpoint 即此 note.text 全框 |
| M-19（软提醒 · delay） | 通过（真实会话 · v0.18.0 开发树 · 2026-12-12） | 本会话运行新插件时收到注入的真实软提醒「Soft reminder 1: context has grown by 100,601 tokens …, now 243,506 (23% of 1,048,576)」；模型判断大阶段未完成（约 90%）→ 调 `delay(90)`，插件回「recorded:true · next_threshold 116,726（now 105,053）」，即下一次软提醒被外推到 `grown×100/90≈116,726` 的阶段末尾（不提前 fold、不无视）。踩坑留档：overlay 把 `softGrowthRatio` 设为 `0.0002`（< 当时 schema 下限 `0.01`；2026-12-21 起下限为 0）会让**整个插件条目不激活**（平台 schema 校验，仅 warning「2 entries did not activate」）——真机调参必须用合法值（当时 `softGrowthRatio ≥ 0.01`）。其余分支（半强制触发后软静默、fold 后 soft 清空）由 `plugin.test` / `fold-e2e` 覆盖 |

## 变更时要求

| 改什么 | 必须补什么 |
| --- | --- |
| 规划规则 | `adgc-core` 的 `plan` 用例，外加一条 `fold-e2e` 端到端；动了保护区判定（v0.4.1 起由 `Tail` / `open_turn` 决定"折哪一段"）还要按 M-1 / M-12 的判据在真机重跑并留档——只做过临时验证不算 |
| 笔记区合并 | `adgc-core` 的 `plan` 用例（`merge_notes` 开关两态；现在有笔记即置真、无阈值）+ `prompt` 用例（含笔记措辞）+ `fold-e2e` 的「合并折仍被平台校验器接受」用例 |
| 提示词模板 | `adgc-core` 的 `prompt` 用例（冷热各一），外加 `fold-e2e` 的 focus 用例 |
| 用户命令入口（`/hotfold`、`/coldfold`） | `plugin.test` 的注册有无两条；`command.test` 的执行八条（四事件与回报、focus 透传与空输入、无可折为 success 带原因、无会话与摘要失败为 error（后者零事件）、单命令在飞锁、冷形状与跨命令共用锁） |
| 事件顺序或字段 | `fold-e2e` 的四事件断言，以及平台校验那条必须跑起来（不许跳过） |
| 配置键增删 | 默认值、schema、`client.js` 的 `FIELDS` 与中英词条，三处同改；T-C01 会自动抓到漏改 |
| 界面 / 远程方法（配置页之外的长驻 UI，如折叠状态条、会话台账统计条） | `client.test` 的「every dock polls through the one poller, so the hidden-page guard has one home」/「one NoticeRow is the only notice row, so the role, the live region and the I61 rule have one home」/「one REMOTE_SEATS row is the only place a namespace is written」/「a seat handle: get, subscribe, call; a failed answer is null, never a throw」/「the skill catalog reads through the adgcSkills seat once it attaches」/「a remote namespace has no second hand-written call path in client.js」/「every ConfigCard door gets the same adgcSkills seat」/槽位注册、三态文案、`newsNext` 去重、`FoldNewsView` 渲染、`statsLine` 读数与切会话、无读数时只剩 `▾` 仍开面板且不编造计数或副标题、页脚说明一句（中英同义）、统计条窄页让位（`statsRowFits` 阈值与视口变化翻转）、假时钟驱动的轮询/消失/悬停；`news.test` 与 `stats.test` 的存储与降级（含旧内核探测）；`plugin.test` 的削瘦入账与重载读回；`fold-e2e` 的"折后能读回记录"；design 的 FoldNews/SessionStats 不变量与 R22/R23 同步；带参数的 Remote 参数必须给 strict codec（`src-json` 只能用于 result），内核提示条（`missing`/`stale` + `download` 才出现；没装＝红「安装」、过期＝琥珀「更新」并报两份版本号；点它之前不取字节、6 秒自关、失败按原动词复原、叉掉即止）、否则整个包 `$mount` 失败、面板静默消失——真 GUI 抓过这一次 |
| 内核协议 | `kernel.test` 的帧与错误码用例，外加 `adgc selftest` |
| 增长基线 / 会话状态 | `plugin.test` 的重启续算、分叉不继承、子代理不继承；`fold-e2e` 的折后续算；`kernel.test` 的 `state` 往返；读失败不得覆盖已存基线 |
| 减重规则 | 见 [testing-guide-slimming](testing-guide-slimming.md) 的 Slim / ToolSpill 用例组，外加 `slim::tests` 的否决项 |
| 发版流程 / CI / 版本字段 | docs/releasing.md 的版本表、产物表与排障表跟着改；`node scripts/check-version.mjs` 必须仍 exit 0 |
| 压缩引擎（ctx.compaction） | `compaction-engine.test` 的 T-E01–T-E06；平台校验那条必须跑起来 |
| 更新 / 下载逻辑、内核版本与解析（哪一版、跑哪份） | `update.test` 的校验、拒绝、替换、失败三态用例与 T-D11 / T-D12；`client.test` 的 `kernelView` 与 `coreReasonText` 用例；`kernel.test` 的 `restart` 条；CI publish 的 tgz 资产；design 的 I44–I46 与 R25 同步；改解析顺序必然连带动 `stage.test`（R6：内核从工作区外跑）与真机 M-8 / M-9 |
