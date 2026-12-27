# findings / reminders

2 条 · 2026-12-27 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| open | 设置页半强制那两个键只说「占窗口 %」和「token 上限」，没像软提醒那样点明「增长量占窗口的比例」——而阶梯是用 grown（当前 token − 基线）比的；用户正是照标签问出「半强制是增长阈值还是占用的绝对阈值」。 | `half-forced-knob-copy-omits-growth-basis.md` |
| open | 软提醒只说 `call delay with how much of it is done (1-100%)`，不提这一拍真正可填的完成度范围；模型填超界后被 over-ceiling 拒掉，才在失败回复里看到范围——建议把可填范围直接写进软提醒，并说明范围不够就把阶段切细。 | `soft-reminder-omits-delay-range.md` |
