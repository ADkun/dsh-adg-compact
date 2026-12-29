# findings / skill-reinject

3 条 · 2026-12-29 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | 面板的补回名单只扫折叠 span，所以「刚用过、还没被折叠」的 skill 不在名单里——它要等被折走才出现，而那一拍折叠已经把正文补回来了，人再屏蔽只能管到下一轮。名单该按「本会话加载过的全部」取，不是「被折叠拿走过的」。 | `panel-pool-misses-uncollapsed-skill.md` |
| confirmed | skill 重注入曾按「每步对账、无 fold 也补」执行（v0.48.0 起），在场判定只认 `<skill_content name="…">` 标签或注入 source。PTC 模式里模型在 `run_code` 内调用 `tools.skill(...)` 后只打印裸正文（工具返回值的 `content` 字段，不含 `<skill_content>` 包装）时，`tool/result` 里没有标签，`tool/ptc-dispatch` 本身又不是 surface 节点，`presentSkillNames` 认不出 → 下一步 `agent/pre-step` 立刻再补一份带框定的完整副本，和刚加载的正文重复，表现为「一调用 skill 就触发重注入」，即使会话从没 fold 过。 | `ptc-raw-body-immediate-reinject.md` |
| confirmed | R33 重注入 bug——plugin/lib/skill-reinject.mjs 曾把 compaction/summary 的 shadowedRange.{start,end} 当数值 seq 区间扫，但这对端点是按 surface 位置排序的（一次落地的替换把新 seq 的笔记放在较旧位置，start 可大于 end、框不住全部被折走的 seq），于是漏掉 seq 落在 start 之外、确被该 fold 拿走的 surface skill。真实折叠暴露：第 2 次 fold（124 条，summary adgc-75998…，shadowedRange 702..945）折走了 seq 376/377 的 tdd、execute-framework 两个 /skill 调用，却被完全漏补（eventsInRange(702,945) 抽出 0 个 skill；取 shadowedSeqs 的 min..max=375..945 才抽出这两个）。又因 tool/ptc-dispatch 这类嵌套事件不在 shadowedSeqs 里、必须靠数值 hull 扫区间才带得上，正解是「取 shadowedSeqs 的 min..max 扫区间内全部原始事件」——既补 surface seq 低于 start 的 skill，也带嵌套的 PTC 事件；shadowedRange 仅在 summary 缺 shadowedSeqs 时作数值 hull 兜底。修复后 495 用例全过、真机内核 E2E 双路通过、真实日志回放 fold#2 正确抽出 tdd/execute-framework。 | `skill-reinject-shadowedrange-miss.md` |
