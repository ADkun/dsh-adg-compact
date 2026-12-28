---
kind: decision
status: confirmed
topic: architecture
sources: "2026-12-22 架构评审候选 c3「Remote 服务接缝」；plugin/lib/remote-service.mjs 的 defineRemoteService；八个服务模块的 register 导出；plugin/index.js 的 health.onProvide；plugin/test/remote-service.test.mjs；2026-12-23"
updated: 2026-12-23
---

**结论**：c3「Remote 服务接缝」已落地——八个 Remote 服务只剩自己的 class 与方法表，冻结描述符、typertRemote、ctx.provide 守卫、失败日志与 health 记账全部由 `plugin/lib/remote-service.mjs` 的 `defineRemoteService({ key, Service, methods, build })` 一处拥有；index.js 的七段 onResult 闭包收成 `health.onProvide(KEY)`，health 自己也走同一条。

## 接口
- `defineRemoteService({ key, Service, methods, build })` 返回 `register(ctx, options) → disposer`，与原先每个 `registerXService` 同形。
- `methods` 是 wire 方法名数组，helper 生成 `@deepseek-ai/dsh-typert-protocol/remote-methods`（version 1，全部 direct）并钉在原型上。
- `build(options, ctx)` 只在需要额外依赖时使用（update 要 ctx，health 要 ctx + initial）；缺省 `new Service(options)`。
- `ctx.provide` 缺失、provide 抛错、build 抛错都只 report 一次；日志仍按服务名（`adgcSkillMute → "skill mute"`）输出 `<label> service not registered: …`。

## 落地
- 八个模块：health / update / news / stats / cleanup / skills / idle / skill-release；每个只留 class 与方法表，末尾是 `export const registerXService = defineRemoteService(...)`。
- `health.mjs` 新增 `onProvide(key)`；index.js 八个服务（含 health）都用它，不再手写 7 段相同闭包。
- 行为不变：每个服务的 descriptor 仍 version 1、direct；`typertRemote` 仍冻结且 serviceKey = namespace = key；ctx.provide 失败仍是空 disposer + report。

## 验证
- 新增 `remote-service.test.mjs` 五例：描述符/typertRemote、无 Gateway、provide 失败、build 的 ctx/options、八个服务模块都只走这条 seam（结构检查）。
- 全套插件用例 600 → 617 通过；服务相关既有用例（news/stats/update/health/idle-warning/skill-mute/client）全绿。
