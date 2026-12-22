---
kind: decision
status: confirmed
topic: architecture
sources: "2026-12-22 架构评审候选 c5「一条提示条：一个轮询器、一个行组件」；plugin/client.js 的 useRemotePoll；plugin/test/client.test.mjs「every dock polls through the one poller, so the hidden-page guard has one home」；2026-12-23 提交"
updated: 2026-12-23
---

**结论**：c5「一条提示条」的轮询器一半已落地——五条 dock 的轮询收进 `plugin/client.js` 的 `useRemotePoll`（opts: read / onTable / everyMs / times / enabled / mountReadAlways / deps）；另一半 NoticeRow（四份行标记收成一个行组件）未做，留待下一轮。

## 已做
- 五条 dock 都走 `useRemotePoll`：三条 1 秒（FoldNewsDock / SessionStatsDock / IdleWarningDock，`times: running ? Infinity : 2`）；两条 30 秒（HealthDock `times: Infinity`、`mountReadAlways: true`；KernelDock `times: gap || phase === 'failed' ? Infinity : 1`、`mountReadAlways: true`）。
- 守卫只此一处：全文件 `visibilityState === "hidden"` 1 次（在 useRemotePoll 里）、`useRemotePoll({` 5 次，由 client.test 的结构用例「every dock polls through the one poller, so the hidden-page guard has one home」守住。
- 唯一语义差（低，可接受）：30 秒 dock 原用 setInterval 固定拍、慢读可重叠；现读完后排下一拍（one read in flight，周期 = everyMs + 读耗时），与 1 秒 dock 同构。

## 未做（下一轮）
- NoticeRow：四份行标记（HealthAlertView / FoldNewsView / KernelBannerView / IdleWarningDock）与「有动作的行不点身关」的 if 尚未收成一个行组件；`useRowDismiss` / `rowClickLands` / `rowHandlers` 已在（I61 的交互规则一处）。
