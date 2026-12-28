# knowledge / reminders

3 条 · 2026-12-28 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | 已定（2026-12-21 /grill-me 全答）—— ① `delayRefusal('over-ceiling')` 的 detail 改为：说明 delay 不成功，说清阈值仍是配置的那个数没变、与原估算差多少，给出可填范围，并提醒可以用 `may` 把工作切分并重新 delay；全文见下。② 阈值规则同时改：`T2` 算出来 > 0 就永远是半强制点，`T1` 只能更早不能把 T2 挤没；`T1=0` 或 `T1≥T2` 时软提醒不生效，到 T2 第一声就是半强制；`softGrowthRatio=0` 即关（下限 0.01→0，softFirstThreshold 见 0 返 0）；无软提醒的周期没有 delay，首条半强制叫 `Reminder 1 (half-forced)`、不写 second。 | `delay-refusal-wording.md` |
| confirmed | 半强制阈值（`halfForcedRatio` / `halfForcedCeiling`）是 `folding` 组的普通配置。2026-12-21 /grill-me 改定：`T2` 算出来 > 0 就永远是半强制点，`T1` 只能更早不能把 T2 挤没——`T1>0` 且 `T1<T2` 时先软后 T2 半强制；`T1=0`（`softGrowthRatio=0` 即关）或 `T1≥T2` 时软提醒不生效，到 T2 第一声就是半强制（`Reminder 1 (half-forced)`）。`delay` 只能把第二档往前拉，落点须严格低于 `T2` 与强制折叠/压缩引擎阈值中的最小者；落点低于 `T2` 时以落点为该周期的半强制点。 | `half-forced-rung.md` |
| confirmed | `release` 的提示从重注入框定句与 fold 工具描述搬进三档提醒——整段 stash 句之后点名在效 skill 并指向 `fold` 的 `release`，旧两处拷贝删掉。 | `release-clause-in-reminders.md` |
