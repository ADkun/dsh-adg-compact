---
kind: finding
status: open
topic: fold-plan
sources: "plugin/index.js:1131-1139 (foldSpan 的 plan 调用)、:2326-2331 (budgetTool 的 plan 调用)；plugin/lib/plan.mjs:23-42 (foldVerdict)；crates/adgc-core/src/plan.rs:287-294 (merge_notes 默认 false)；2026-12-22 架构评审"
updated: 2026-12-22
---

**结论**：`budget` 与 `fold` 问内核的 plan 问题已经不一样：foldSpan 发 `relax` 与 `merge_notes`，budgetTool 两个都不发，表面上有笔记时内核会给两者算出不同区间——`budget` 报的「现在折能收走多少」可能不是 `fold` 会折的那段。

## 证据
- foldSpan（index.js:1131-1139）：`{ protect_messages, min_fold_tokens, relax, merge_notes: mergeNotes, ...planTail(session) }`，其中 `mergeNotes = nodes.some(n => n.checkpoint)`。
- budgetTool（index.js:2326-2331）：`{ protect_messages, min_fold_tokens, ...planTail(session) }`，没有 `relax`、没有 `merge_notes`。
- 内核侧（plan.rs:287-294）：`merge_notes` 缺省 false，笔记区不参与合并规划。
- `lib/plan.mjs` 只收走了裁决（`foldVerdict`），请求字段仍由两个调用方手拼；plan.mjs 建来正是为了「两个读裁决的人不漂移」。

## 处置
评审候选 c6：plan.mjs 连请求一起拥有（`askPlan({kernel, cfg, session, nodes, relax, mergeNotes, signal})`），两个调用方不再知道内核字段名与 payload 通道。
