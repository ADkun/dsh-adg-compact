---
kind: finding
status: open
topic: idle-fold
sources: "plugin/client.js:2254 (HealthDock 的 setInterval(ask, HEALTH_POLL_MS))、:3061 (KernelDock 的 setInterval(ask, KERNEL_POLL_MS))、:2779/:3266/:3530 (三条 1 秒轮询已有 visibilityState === 'hidden' 守卫)；2026-12-23 idle dock 守卫的对抗验证子代理发现"
updated: 2026-12-23
---

**结论**：`plugin/client.js` 还有两个打宿主的定时器没有隐藏页守卫——`HealthDock`（`HEALTH_POLL_MS`，30 秒一拍 `snapshot()`）与 `KernelDock`（`KERNEL_POLL_MS`，30 秒一拍 `status()`）在页面隐藏时照旧轮询；三条 1 秒轮询（折叠状态条 / 台账 / 闲置警告条）已在 `visibilityState === 'hidden'` 时跳过。

## 证据
- `plugin/client.js` 的 `setInterval` 只有两处是周期打宿主：`HealthDock` 的 `ask`（`HEALTH_POLL_MS`）与 `KernelDock` 的 `ask`（`KERNEL_POLL_MS`）；两处都没有 `document.visibilityState === 'hidden'` 判断，也不在 `visibilitychange` 上恢复。
- 同文件另外三条 1 秒轮询在 `tick` 开头都有 `if (typeof document !== "undefined" && document.visibilityState === "hidden") { schedule(); return; }`（折叠状态条、台账、闲置警告条）。
- 其余 `setTimeout` 都是一次性的（悬停 4 秒、状态条 6 秒自隐、折叠记录过期、入场 16ms），不是轮询。

## 影响
每次 30 秒一拍，频率是 1 秒那三条的 1/30，且只在窄条出现时跑（`HealthDock` 只在核心项失效时出现、`KernelDock` 在提示条出现时）；页面在后台时多打两次只读 Remote，量级小，属同类缺口。

## 处置
两条 `ask` 开头加同一句隐藏页判断，与三条 1 秒轮询对齐；更根本的收口是把「按拍轮询 + 隐藏页跳过 + 可停」收成一个 hook（原 c5 候选 `useSessionTable`），但那条已归 c5，本次不重开。
