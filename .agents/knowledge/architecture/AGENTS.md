# knowledge / architecture

5 条 · 2026-12-23 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| tentative | 2026-12-22 架构评审给出 8 个深化候选，首选「一道折叠门」（index.js 里五扇折叠门各拼一套 16 参数、三个互不知情的锁与三遍 reminder.reset）；79edee0 是对 0.30.1 的整批回滚（暖折叠缓存回归），c2「Remote 服务接缝」没碰折叠路径，可单独重做。 | `architecture-review-20261222.md` |
| confirmed | c2「一个 state 槽存储」已落地——skills / stash / growth / stats / idle 五个会话状态槽的 state.get / put / list / delete wire 解码、JSON 或原文编解码收进 `plugin/lib/slot-store.mjs` 的 `createSlotStore`，「哪些槽可删」由 `clearable` 标志守住（当前只有 stash / skills 两处传 true）；index.js 五段手写 store 变成五行构造，槽名字面量从散落十二处降到构造处与 stats 能力探测一处。 | `c2-one-slot-store.md` |
| confirmed | c5「一条提示条」已完整落地——五条 dock 的轮询收进 `plugin/client.js` 的 `useRemotePoll`，四份行标记（role/live、图标、×、I61 点身规则）收进同一个 `NoticeRow`；两处规则各只一处，结构用例各守一条。 | `c5-one-notice.md` |
| confirmed | c4「客户端一个命名空间只写一次」已落地——八个 Remote 命名空间各在 `plugin/client.js` 的 `REMOTE_SEATS` 一行，descriptor（含 strict codec）、ctx.inject 与 seams.remotes 记账、seat handle（get/subscribe/call）都由这张表派生。 | `client-remote-seats.md` |
| confirmed | c1「一道折叠门」已落地——新建 `plugin/lib/fold-door.mjs` 的 `createFoldDoor(...)`，返回 `{ fold(session, options) }`；门拥有按会话一把锁、`foldSpan` 的 16 参装配、`folded` 时一次 `reminder.reset`、按门给参数的闲置预热上报；`foldSpan` 与 `summarise` 留在 index.js 不动措辞与 surface 规划；唯一行为变化是强制折叠与冷折叠撞上在跑的折叠时跳过。 | `fold-door.md` |
