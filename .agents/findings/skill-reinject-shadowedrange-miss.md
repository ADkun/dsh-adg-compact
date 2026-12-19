---
kind: finding
status: confirmed
topic: skill-reinject
sources: "真实会话日志 ~/.dsh/sessions/--D-dsh-plugins-compaction-dsh-adg-compact--/session-5c19d88e-6831-4cf1-ae12-c6721488b6e7/session.v4.jsonl.zstd（解压副本 _tmp/session-inspect/session.jsonl）；compaction/summary adgc-75998ce7d361444f841a（seq 965，shadowedRange={start:702,end:945}，shadowedSeqs min=375 且含 376/377）与 adgc-9ffcd21f95ee4337bd6d（seq 983）；plugin/lib/compaction-engine.mjs 注释（range 按 surface 位置排序）；修复在 plugin/lib/skill-reinject.mjs 的 shadowedEvents；真机验收 2026-12-19 重载新构建后本会话 fold（summary adgc-d7eca386f824403da2e5，seq 1451）于下一步 pre-step 补回 3 skill（seq 1464–1466，会话日志解压副本 _tmp/fold-verify/session.jsonl）"
updated: 2026-12-19
---

**结论**：R33 重注入 bug——plugin/lib/skill-reinject.mjs 曾把 compaction/summary 的 shadowedRange.{start,end} 当数值 seq 区间扫，但这对端点是按 surface 位置排序的（一次落地的替换把新 seq 的笔记放在较旧位置，start 可大于 end、框不住全部被折走的 seq），于是漏掉 seq 落在 start 之外、确被该 fold 拿走的 surface skill。真实折叠暴露：第 2 次 fold（124 条，summary adgc-75998…，shadowedRange 702..945）折走了 seq 376/377 的 tdd、execute-framework 两个 /skill 调用，却被完全漏补（eventsInRange(702,945) 抽出 0 个 skill；取 shadowedSeqs 的 min..max=375..945 才抽出这两个）。又因 tool/ptc-dispatch 这类嵌套事件不在 shadowedSeqs 里、必须靠数值 hull 扫区间才带得上，正解是「取 shadowedSeqs 的 min..max 扫区间内全部原始事件」——既补 surface seq 低于 start 的 skill，也带嵌套的 PTC 事件；shadowedRange 仅在 summary 缺 shadowedSeqs 时作数值 hull 兜底。修复后 495 用例全过、真机内核 E2E 双路通过、真实日志回放 fold#2 正确抽出 tdd/execute-framework。

## 证据
- 真实日志 seq 965 summary：shadowedRange={start:702,end:945}，shadowedSeqs 124 项、min=375、含 376/377；eventsInRange(702,945) 抽 0 个 skill，eventsInRange(375,945) 抽到 tdd、execute-framework。
- 真实日志 seq 983 summary：shadowedRange={start:955,end:977}，shadowedSeqs 12 项含 957（unslop），区间恰好覆盖，故第二次 fold 正常补回 unslop+grill-me——这解释「第二次才注入」。
- plugin/lib/compaction-engine.mjs 里 compactRegion 注释明说 range 是按 surface 位置、不是数值 seq 排序。
- 真机验收（M-26，2026-12-19，重载新构建后）：本会话 fold 得 summary adgc-d7eca386f824403da2e5（seq 1451，shadowedRange={start:966,end:1430}，shadowedSeqs 111 项、min=954、max=1430）；紧接的下一 pre-step（step/start seq 1457 之后）补回 3 条 user/message，seq 1464/1465/1466 = unslop / grill-me / execute-framework，均 source.kind=dsh-adg-compact、form=skill-reinvoke、category=user，正文为原始 `<skill_content>`。证实重载后 R33 真机生效（此前 seq 958/996/997 亦有同类注入，行为一致）。
- 边界（如实）：本次三个 skill 均取自数值区间内的 seq（996/997/1083，且都在 shadowedSeqs 中）；唯一低于 start 的 shadowedSeqs 项是 seq 954（用户 `/unslop` 消息本身，非 skill）。所以「skill 的 seq 落在 start 之外仍被 hull 捞回」这一支这次真折没有单独逼出，仍以 skill-reinject.test 的「a skill below the position-ordered range is still found by the shadowedSeqs hull」用例为准。
