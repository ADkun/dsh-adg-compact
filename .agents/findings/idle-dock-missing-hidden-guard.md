---
kind: finding
status: open
topic: idle-fold
sources: "plugin/client.js:3524-3538 (IdleWarningDock 轮询器) 对照 :2779 (FoldNewsDock) 与 :3266 (SessionStatsDock)；2026-12-22 架构评审"
updated: 2026-12-22
---

**结论**：三条 dock 的会话轮询器各写一份，已经漂了：`document.visibilityState === 'hidden'` 的跳过只在 FoldNewsDock 与 SessionStatsDock 里，闲置告警 dock 的轮询器没有这道守卫。

## 证据
- `plugin/client.js:2779` 与 `:3266` 各有一行 `if (typeof document !== "undefined" && document.visibilityState === "hidden") { schedule(); return; }`。
- `IdleWarningDock` 的轮询器（client.js:3524-3538）没有这行，tick 直接 `await latest()`。
- 三份轮询器的其余形状一致：1 秒 `setTimeout`、切会话重置、`running` 时续排、停下后补一次。

## 处置
评审候选 c5：一个 `useSessionTable`（纯 `pollStep` + 一个 effect）拥有节奏、补查、隐藏页跳过、活性与切会话重置；`NoticeRow` 拥有 role/aria/图标/× 与 I61 规则。
