---
kind: decision
status: confirmed
topic: idle-fold
sources: "用户 2026-12-16 /grill-me 第 1–3 轮答复 + 第二轮 7 问全同意 + /tdd 施工（本会话）；实现：plugin/lib/idle-fold.mjs、plugin/lib/idle-warning.mjs、plugin/index.js、plugin/client.js、docs/design-idle-fold.md；余量/变量口径由执行者定（用户授权）"
updated: 2026-12-16
---

用户确认的「闲置预热折叠」设计（第 1–3 轮）：

- 唤醒方式：主会话模型自己折——给该会话投一条英文合成消息开一轮（agent.followup），模型调 fold 工具，focus 由它写，走默认热路（复用缓存前缀）。
- 闲置计时：从上一轮 turn/end 起算到“现在”，running 不计时；每段闲置只触发一次；预热轮不重臂，除预热轮外任何 turn/start 才重新计时。
- 重启/错过：不补，逾期作废，按日志剩余时间重排。
- 范围：默认排除 subagent（session.header.origin === 'subagent'），配置里的「也预热子代理会话」复选项（默认不勾）可允许纳入。
- 配置：idleFoldMode = off/cold/warm（默认 off）+ 共用 idleFoldAfterMinutes（最小 1，不设默认，空着拦保存）；旧 coldCompactAfterMinutes > 0 迁成 cold 模式。
- 选项顺序（用户改）：关 → 闲置预热折叠 → 闲置唤醒冷折叠。组名「闲置折叠」。
- 模型：预热走热路（主会话模型）；summaryModel 只归冷折叠。
- 缓存命中率骤降（第 3 轮定稿）：billed = inputTokens+cacheReadTokens+cacheWriteTokens；actual = cacheReadTokens/billed×100%；mean5 = 此前最近 ≤5 条有 usage 的 API 请求的 cacheRate 算术平均（4→3→2→1 逐降，0 条不判）；期望 = (billed − 折叠提示词 tokens)/billed×100%（折叠提示词 tokens 用 meter 估那条追加消息）。同时比期望、mean5 低 ≥ 20 个百分点才报（10 改 20，留余量）；mean5=0 不判；算不出期望退回只比 mean5。
- 告警条：输入框上方 input.dock，按会话，无超时、只有点 × 才消失（写入会话持久状态）。
- 文案：去掉“避免过早触发折叠”；两条都说“确定”；唤醒消息为英文提示词。
- 到点无可折 / 失败：不重试，记日志，下一段活动再计时。

## 实现与验证（2026-12-16）

已按定稿落地并全量验证通过：配置与 UI（`plugin/lib/config.mjs`、`plugin/client.js` 的 idle 组与 `adgc-idle-warning` dock）、调度与判定（`plugin/lib/idle-fold.mjs`、`plugin/lib/idle-warning.mjs`、`plugin/index.js`）、archive 的 `session_idle` 槽（`crates/adgc-store`、`crates/adgc`）、文档（`docs/design-idle-fold.md`、`docs/testing-guide-idle-fold.md`、`docs/design.md` R32 等）。初版机检：Node 416 通过 / 0 失败，cargo 95，selftest 14，check-doc-claims OK，check-docs ERROR 0（仅既有 WARN）。

## 零上下文评审与修复（2026-12-16）

两路零上下文子代理（对抗评审、用户视角验收，报告在 `_tmp/review-idle-fold/report.txt`、`_tmp/accept-idle-fold/acceptance-report.txt`）报出 blocking/major，逐条复核后已修并补回归：

- **旧 `coldCompactAfterMinutes` 迁移在真实宿主走不到**：schemastery 的 `idleFoldMode` 有 `.default('off')`，`~standard.validate` 会把缺省物化成 getter `'off'`，`idleMode()` 直接返回，走不到 legacy 分支。修法：config 描述符加 `noSchemaDefault`，`buildSchema` 对 idleFoldMode 不加 `.default`（`buildConfig` 仍默认 off），并加真实 schemastery 回归测试（`config.test`）。
- **expected 的 promptTokens 用错对象**：afterFold 曾用 `attempt.promptTokens`（预热消息的 `estimateMessage`，约 40），应用 runFold 已算好的 `result.promptTokens`（`trailingAsk(rules,directive)`）。已改并删掉 createIdleFold 的 estimateMessage 依赖，加回归。
- **可选分钟填 0 绕过必填闸门**：`sameField` 把 `'0'` 与 stored 0 判同而跳过 min1 校验，保存只写 mode。已让 optional 低于 min 的输入不判 same，client.test 补断言。
- **重启后新开 resume 会话没有计时器**：apply 时的一次 `agents.list()` 通常为空。已加 `ctx.on('agent/created')` → `idleFold.reconcile([payload.agent])` 并加 plugin.test 用例。
- minor 已修：`expire` 再查 `idleFoldIncludeSubagents`；>2^31-1ms 的 setTimeout 溢出分块（`MAX_TIMER_MS`）；`normalizeWarning({})` 丢；「三条状态条」改四条；R24 与 AGENTS 清单补 `session_idle`。未修（已接受）：`pendingPreheat` 是 bool，理论上 followup 排队后被抢先的普通 turn 会误标预热轮。

第一轮修复后（复验前）：Node **420** 通过 / 0 失败、cargo 95、selftest 14、check-doc-claims/check-docs(ERROR 0, WARN 12)/readme-pair/gen-icon/release-order 均过。

复验（agent-4，零上下文）确认五项修复成立、无新阻断，又报 1 条一般 + 1 条轻微，均已修：noSchemaDefault 让未显式配置的 snapshot 缺 idleFoldMode → 设置页模式下拉空白（client.current() 现在回退 field.default，并让 legacy cold 显示 cold+该分钟）；T-C05 还写「六槽位八座位/输入框上方三条」→ 改 6 槽位 9 座位 / 四条。各补 client 回归，**最终 Node 421 通过 / 0 失败**，check-doc-claims 421。
真机隔离 `_tmp/idle-accept`（3099，不碰 3080）：设置页 idle 组三选一与文案已验；发 5917 字长文 → turn/end 后 1 分钟出现 idle-preheat 英文合成 user 消息（session 事件 `user/message` source.form=idle-preheat）并开预热轮、模型自己调 fold；第一次 fold 因 8,677 仍差 1,311 被拒（只 log 不重试）；再发一条普通消息开新一段 → 1 分钟后再次触发并 fold 成功（15 messages 8,677→150 tokens，archive block bea9e917ea8；actual 约 99%，不报警）。

复验补漏（同源残留，均按建议修）：idle 提示分支和 save 的 chosenMode/mode 改走 current()（legacy cold 现在会显示它的警告提示）；current() 的缺值分支直接返回显示单位的 field.default、不再过 norm（缺 percent 键时显示 10 而不是 1000）。client.test 的 legacy 用例补了 cold hint 与 softGrowthRatio=10 断言；agent-4 最终回「复核通过、无新阻断」。最终总闸仍 421。

## 第二轮：预热轮 fold 后硬停（2026-12-16 /grill-me）

用户实测 session-a58aec5f-4593-4e5c-a38e-f77ddabd7683：idle-preheat 1 分钟后 fold 成功，模型却继续跑 11 步、11 次 tool/call、约 88s 才 turn/end，重读工作区并准备重发答案。日志表明不是提示被折掉：`compaction/summary.shadowedRange` 是 8–376，`user/message` seq384 的 idle-preheat 仍在；seq442 的推理引用了 “do nothing else” 后仍说该补最终答复。

用户确认的修法：只停 idle-preheat 预热轮；用宿主 `ToolRunContext.concludeTurn()` 硬停（不依赖模型、也不新增常驻提示词）；deferred 也 stop；抛错走后一次 `agent/pre-step` 的 {kind:reject}（turn/end blocked）；`preheatTurn` 改按 claimed 的 message.id 认；停后无新 assistant 消息、成功轮 turn/end completed。用户另要求：预热通知只保留 `call the fold tool once now with a focus you choose, and do nothing else.` 这一句（去掉 idle 分钟/缓存过期前缀）。

实现：`plugin/lib/idle-fold.mjs` 的 `pendingPreheatId`、`confirmPreheat`、`isPreheatTurn`、`preheatSpent`、afterFold/afterFoldError 的已确认 preheatTurn 守卫；`plugin/index.js` 的 pre-step 确认/拒绝与 fold 工具成功返回后 `exec.concludeTurn()`；`plugin/lib/fold.mjs` 的 `renderIdlePreheat()` 一句英文；`docs/design-idle-fold.md` I8/I9 与 T-ID13；`docs/design.md` R32、`AGENTS.md` 摘要、`docs/testing-guide.md` M-24。测试：`plugin.test` 加 confirm→conclude、普通 fold 对照、throw→reject 两例；`idle-fold.test` 加 message-id/spent 一例。最终 Node **424** 通过，cargo 95，selftest 14，check-doc-claims OK，check-docs ERROR 0。

复审（agent-5，零上下文）通过：无阻断、无严重；确认 concludeTurn 的 host 契约与 PTC 嵌套转发、confirm/reject、afterFold 守卫、提示词与文件一致。两个非阻断观察：makePreheatMessage 的无用 minutes 参数已删；concluded 后若还有 next-step inbox 工作，下一 pre-step 仍由 preheatSpent reject(blocked)，已写进 I8 边界。

## 警告条真机反馈修复（2026-12-16）

用户实测：警告条横跨整个输入区（比输入框宽很多），点 × 没反应、不能退出。

- **点 × 无效的根因**：宿主 Gateway 的 descriptor 把 `adgcIdle/dismiss` 的 wire 字段认作 `sessionId`，客户端 contribution 声明成 `session`。请求实际到达：HTTP 200，但响应体是 `gateway/arguments-invalid: missing "sessionId"; unexpected "session"`，`dismissClick` 又把失败吞成 false，所以界面无任何反馈、记录仍 `dismissed:false`。不是按钮事件没触发，也不是持久化写失败。
- **修法**：客户端 descriptor 的 `name`/`wire` 改 `sessionId`；`IdleService.dismiss` 与内部 store 的参数名同步为 `sessionId`，保证宿主从实现读到的 SRC 签名一致。补两条断言：客户端 descriptor 的 wire 必须等于宿主 `dismiss.toString()` 的首参数；`IdleService` 首参数必须是 `sessionId`。
- **宽度**：警告条改用折叠 toast 的 `n.root` 宽度 idiom（`100% − composer-side-clearance×2 − composer-dock-inset×2`，maxWidth 同源），并复用 `n.icon`/`n.text`/`n.close`；不再作为普通 block 拉满 composer stack。
- **真机验收**：另起 3098 的 DSH（同 home，不碰 3080），打开 session-66cf8e0a-fb02-40bd-8184-631714664a02，警告 896px 宽、输入卡 912px（同一 8px inset），文案单行完整；点真实 × 后 warning 行立即消失，SQLite `session_idle.dismissed` 变 true。机检：Node 424 通过、cargo 95、selftest 14、check-doc-claims/readme-pair/gen-icon/release-order 全过，check-docs ERROR 0 WARN 12。
- **异常收口**：store 先 await save，只有 saved!==false 才改内存；客户端只认 `answer.ok===true && answer.value===true`。写盘失败时警告保留、可再点 ×，不会出现“先隐藏、刷新又回来”。补了 save 返回 false 不置 dismissed 的单测；复审 agent-6 复核通过。

## 第三轮：预热折叠的两种发起方式（2026-12-16 /grill-me + /tdd）

用户提：现在的 warm 预热要花两次 API 调用（前台一轮 + 摘要请求），做成可选两种发起方式（旧为默认）。

- **新增配置** `idleFoldWarmTrigger`（`choice`：`session` | `direct`，默认 `session`，group `idle`，插在 `idleFoldAfterMinutes` 之后）。`session`＝旧行为（`agent.followup` 投英文合成 user 消息、模型自己调 fold、自己挑 focus）；`direct`＝插件自己跑与 `/hotfold` 空输入相同的那次折叠（无 focus、不写消息、不开轮、`turn: null`、一次请求而非两次）。
- **为什么不扩 `idleFoldMode`**：R32 的「三选一、顺序固定」、`config.test` 组序、`coldCompactAfterMinutes` 迁移全建在它的字面值上；「什么时候折」与「谁来发起」是正交两维。
- **实现**：`plugin/lib/idle-fold.mjs` 加 `trigger()` 与 `expire()` 的直发分支（`await foldNow(session)`），`afterFold`/`afterFoldError` 的门从「是预热轮」改成「这一段闲置有一次 attempt」（`attempt.direct === true` 也判）；`plugin/index.js` 把命令的 `folding` 锁提到 `foldDeps` 层，`foldNow` 先 `has` → `{busy:true}` 再 `add`，与 `/hotfold`、`/coldfold` 共用一把；`runFold` 自己回调 afterFold/afterFoldError，直发分支只在跳过与失败时补日志。
- **旧机器原样保留**：`renderIdlePreheat`、`confirmPreheat`、`concludeTurn()` 硬停、抛错后 `agent/pre-step` reject 全部只在 `session` 支生效；`direct` 支不写合成消息、不开轮。
- **不变**：每段闲置一次（重臂只发生在 `turn/end`，折叠自己追加的 `compaction/*` 与 `user/message` 都不是轮回边界）；不补逾期；`minFoldTokens` 粗筛；子代理门；缓存骤降判定（20 点、mean5、expected 口径不变）。
- **验证**：Node **432** 通过 / 0 失败（新增 8 条：`idle-fold.test` 5、`plugin.test` 3），check-doc-claims OK、check-docs ERROR 0、readme-pair / gen-icon / release-order 通过；Rust 未动（cargo 95、selftest 14 不受影响）。
- **对抗评审后的修复**（agent-1 报 1 严重 / 7 一般 / 6 建议）：S-1 `turn/start`、`turn/end` 会在直发折叠飞行中清掉 `state.attempt` → 缓存警告静默丢失；改为 turn 事件不清 direct attempt（`attempt.direct !== true` 才清）。G-6 别人的 fold 结果可消费 direct attempt → `afterFold`/`afterFoldError` 加 `fromDirect` 位（只有直发自己的报告才算），`runFold` 对直发传 `idleReport:false` 由 `foldNow` 自己调 `afterFold(session, result, true)`。另改：I10 的「等价/耗的额度都相同」加限定（protectMessages ≥ 1 时 session 支区间会多一条）、锁的措辞改成只有 direct 与两条命令共用、design.md 27→28 键、design-idle-fold「不发模型调用」与「一条消息都不写」两处纠正、README 两句、英文标签补 default、补一条 settled 对话的直发四件套 `turn:null` 用例。
- 顺带修：`.agents/knowledge/release/` 两条既有死链（`npm-publish.md` 的 `dsh-minimum-release-age.md`、`release-channels-and-rc.md` 的 `../../docs/releasing.md`）。
- **用户视角验收**（agent-2，独立探针 39/39 通过）：默认零变化、direct 只发 1 次摘要且 `followups=0`、四件套 `turn:null`、锁双向互斥、每段一次、逾期不补。它另报 I10 方向写反（**session 折的条数比 direct 多一条**，不是少；`protectMessages` 0/1/2 实测量化）、T-C20 仍写 27 键、`cordis.patch.yml` 注释与 `idleFoldModeHint` 仍说「只由主会话模型折」、dk 卡 stale —— 已全部改正并刷新受影响的 dk 卡。
