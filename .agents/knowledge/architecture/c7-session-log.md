---
kind: decision
status: confirmed
topic: architecture
sources: "2026-12-22 架构评审候选 c7「会话日志读取成一道缝」；plugin/lib/session-log.mjs；plugin/lib/{skill-reinject,stash-reinject,idle-fold,fold,compaction-engine}.mjs；plugin/test/session-log.test.mjs；2026-12-23"
updated: 2026-12-23
---

**结论**：c7「会话日志读取成一道缝」已落地——`plugin/lib/session-log.mjs` 成为唯一读日志的叶子：eventAt 容错读取、event → message、最近 `compaction/summary`、`shadowedSeqs` 数值 hull、`kindOf` 与插件命名空间都在这里；skill-reinject / stash-reinject / idle-fold / fold / compaction-engine 全部改读它，不再各自写 try/catch 扫描。

## 接口
- `readEvent(session, seq) → { event, error }` 区分「空档」与「读失败」；`eventAt` 是只要事件的宽容版。
- `messageOfEvent(session, event)`、`surfaceMessages(session)`：统一 deriveEventMessage 的兜底与 surface 遍历。
- `latestSummaryEvent` / `latestSummarySeq` / `latestSummary`：最近 summary；后者要求 range 合法并带 `seqs` 与 `compactionId`。
- `shadowedSeqsOf` / `eventsInRange` / `shadowedEvents`：显式 seq 列表优先、数值 hull 扫描。
- `kindOf(source)` 与 `SELF_KIND`：来源种类与插件命名空间；skill-reinject 不再导出这两个名字，调用方从 session-log 取。

## 落地与行为差
- skill-reinject 删掉 4 个日志管道导出（`latestSummary` / `eventsInRange` / `SELF_KIND` / 本地 `kindOf`），保留 skill 识别与选择逻辑；poolFor 仍靠 `readEvent.error` 区分「读取抛错不能前进」。
- stash-reinject 的 latestSummarySeq 与 surface 遍历改走 session-log；idle-fold 的两处采样、fold 的四处扫描、compaction-engine 的悬挂 start 扫描都改用容错 eventAt。
- 逐字行为差：无。唯一源码形状差是 fold.mjs 从「纯依赖无关」变成只多一个 session-log import。

## 验证
- 新增 `session-log.test.mjs` 十例（读错误/空档、消息派生、surface、summary、range、hull、结构检查）。
- skill-reinject.test 的日志断言改从 session-log 导入；全套插件用例 617 通过。
