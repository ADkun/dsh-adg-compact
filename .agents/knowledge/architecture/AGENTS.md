# knowledge / architecture

3 条 · 2026-12-23 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| tentative | 2026-12-22 架构评审给出 8 个深化候选，首选「一道折叠门」（index.js 里五扇折叠门各拼一套 16 参数、三个互不知情的锁与三遍 reminder.reset）；79edee0 是对 0.30.1 的整批回滚（暖折叠缓存回归），c2「Remote 服务接缝」没碰折叠路径，可单独重做。 | `architecture-review-20261222.md` |
| confirmed | c5「一条提示条」的轮询器一半已落地——五条 dock 的轮询收进 `plugin/client.js` 的 `useRemotePoll`（opts: read / onTable / everyMs / times / enabled / mountReadAlways / deps）；另一半 NoticeRow（四份行标记收成一个行组件）未做，留待下一轮。 | `c5-poller-half.md` |
| confirmed | c1「一道折叠门」已落地——新建 `plugin/lib/fold-door.mjs` 的 `createFoldDoor(...)`，返回 `{ fold(session, options) }`；门拥有按会话一把锁、`foldSpan` 的 16 参装配、`folded` 时一次 `reminder.reset`、按门给参数的闲置预热上报；`foldSpan` 与 `summarise` 留在 index.js 不动措辞与 surface 规划；唯一行为变化是强制折叠与冷折叠撞上在跑的折叠时跳过。 | `fold-door.md` |
