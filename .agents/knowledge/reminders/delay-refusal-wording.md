---
kind: decision
status: confirmed
topic: reminders
sources: "用户 2026-12-21 /grill-me 首问；plugin/lib/fold.mjs 的 delayRefusal('over-ceiling') delayRefusal('over-ceiling')；plugin/index.js 的 delay 工具描述 delay 工具描述；plugin/test/reminder.test.mjs 的 over-ceiling 用例；plugin/test/plugin.test.mjs 的 over-ceiling 集成用例；docs/design-reminders.md 的 I53 段；docs/testing-guide.md 的 T-S02"
updated: 2026-12-21
---

**结论**：已定（2026-12-21 /grill-me 全答）—— ① `delayRefusal('over-ceiling')` 的 detail 改为：说明 delay 不成功，说清阈值仍是配置的那个数没变、与原估算差多少，给出可填范围，并提醒可以用 `may` 把工作切分并重新 delay；全文见下。② 阈值规则同时改：`T2` 算出来 > 0 就永远是半强制点，`T1` 只能更早不能把 T2 挤没；`T1=0` 或 `T1≥T2` 时软提醒不生效，到 T2 第一声就是半强制；`softGrowthRatio=0` 即关（下限 0.01→0，softFirstThreshold 见 0 返 0）；无软提醒的周期没有 delay，首条半强制叫 `Reminder 1 (half-forced)`、不写 second。

- 现行文案（plugin/lib/fold.mjs 的 delayRefusal('over-ceiling')）末尾两句：「so report M%-99% of the big stage done (100% means the stage is finished - call fold instead); anything lower projects a longer stage. Split the work into a smaller stage and call delay again.」
- 另一个同义的模型可见承诺：plugin/index.js 的 delay 工具描述 的 delay 工具描述「…with the smallest share that fits, so split an oversized stage and retry.」
- 相关断言：plugin/test/reminder.test.mjs 的 over-ceiling 用例、plugin/test/plugin.test.mjs 的 over-ceiling 集成用例；文档：AGENTS.md R27、docs/design-reminders.md 的 I53 段、docs/testing-guide.md 的 T-S02。
- 2026-12-21 第 1 轮答：Q1 是、Q4 是。Q2/Q3 改口径：要说明 delay 不成功，说明现在下一次提醒何时到、与原估算差多少，给出范围，并提醒「你可以把工作切分并重新 delay」；Q5 同此。
- 第 2 轮待答：现在几点提醒用 `nextTarget(state, window)` 还是别数、差值怎么算、新 detail 与 delay 工具描述的字面。
- 第 2 轮答：Q6 要看图重述（第 3 轮出）；Q7 删 `({grown} grown on a {baseline} baseline)` 与 `(grown ~{nextGrown})` 两处括注；Q8 可以；`can` 还是 `may` 待定。
- 第 3 轮答：Q9 用 `may`；Q10 可（新 detail 全文、两处括注已删）。Q6 没懂，用户重说口径：半强制阈值设 40，模型推算值 > 40 就仍以 40 为半强制阈值不变，并给出提醒。
- 第 4 轮答：Q6 例子对。追问半强制阈值设 0（不启用）：第二档没消失，落回 T1 + step（nextTarget 的 else 支：notices=1 时 halfForcedRung 为 0 就 first + step）；window 未知且 T2 未设时无天花板，over-ceiling 不会发生。
- 第 5 轮答：Q11 可；用户追问「rung>T1 才认它是一档？」并要求允许：软提醒 0（不启用）只启半强制、软提醒 >= 半强制时软不生效直接半强制。现行不支持：softGrowthRatio min 0.01、softFirstThreshold 有 minFoldTokens 地板、halfForcedRung 的 rung>first 把 T2<=T1 当未设→T1+step。待答 Q12–Q14（改规则、0 怎么设、delay/文案）。
- 第 6 轮答：Q12 是、Q13 是、Q14 是 —— 全部定稿。
- 定稿 detail：Delay not recorded: projecting that share would put the next reminder at ~{landing} tokens - past the ~{thresholdAbs}-token ceiling ({ceilingText}). You are at ~{currentAbs} tokens in context. The next reminder will instead come at ~{nextAbs} tokens in context, ~{diff} tokens earlier than the ~{landing} tokens your share projected. A share of {minPercent}%-99% would still fit below the ceiling; 100% means the stage is finished - call fold instead. You may split the work into a smaller stage and call delay again.
- 定稿 delay 工具描述：The projected end cannot pass the half-forced reminder threshold or the forced-fold / compaction-engine threshold, whichever comes first. A share that would project beyond it is refused: the reply says when the next reminder will now come, how much earlier that is, and the smallest share that still fits. You may split the work into a smaller stage and call delay again.
- 定稿阈值改动：`softGrowthRatio`　min 0.01→0（0=关，`softFirstThreshold` 见 0 直接返 0，不套 minFoldTokens 地板）；`halfForcedRung` 去掉 `rung > first ? rung : 0` 门槛（T2>0 即半强制点）；`T1=0` 或 `T1≥T2` 时 `advance` 第一声直接 `Reminder 1 (half-forced)`，之后 step 由 T2 起算；无软提醒周期 `delay` 拒绝且现行 too-early 文案不能再用。
- 已实施（2026-12-21）：plugin/lib/reminder.mjs、fold.mjs、config.mjs、plugin/index.js、client.js、3 个测试与 4 份权威文档已改；node --test 538 通过、check-doc-claims / gen-config-fields --check 通过。
