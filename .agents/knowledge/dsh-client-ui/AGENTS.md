# knowledge / dsh-client-ui

2 条 · 2026-12-23 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | DSH 的 composer 座位 `.composerSeat` 带 `will-change: transform`，因此它是 `position: fixed` 后代的 containing block。插件/扩展在 composer 里画的浮层必须用 `ReactDOM.createPortal` 挂到 `document.body`，否则 `fixed` 会变成相对座位的偏移：浮层跑到页面底部，还把整页撑高。 | `composer-seat-fixed-portal.md` |
| confirmed | 客户端轮询在页面隐藏时跳过，守卫有两种形态——自恢复轮询可以在 tick 开头无条件跳过；靠挂载首读决定有没有话说的 dock 只能跳周期拍，挂载首读必须照跑。2026-12-23 起五条 dock 的轮询都走同一个 `useRemotePoll`（用 `mountReadAlways` 区分两种形态），守卫只此一处。 | `hidden-page-poll-guard.md` |
