---
kind: decision
status: confirmed
topic: architecture
sources: "2026-12-22 架构评审候选 c4「客户端：一个命名空间只写一次」；plugin/client.js 的 REMOTE_SEATS / createRemoteSeat；plugin/test/client.test.mjs 的「one REMOTE_SEATS row is the only place a namespace is written」「a seat handle: get, subscribe, call; a failed answer is null, never a throw」「every client-remote contract is actually injected by apply (the adgcSkills-seam regression)」「the skill catalog reads through the adgcSkills seat once it attaches」「a remote namespace has no second hand-written call path in client.js」「every ConfigCard door gets the same adgcSkills seat」；2026-12-23 提交"
updated: 2026-12-23
---

**结论**：c4「客户端一个命名空间只写一次」已落地——八个 Remote 命名空间各在 `plugin/client.js` 的 `REMOTE_SEATS` 一行，descriptor（含 strict codec）、ctx.inject 与 seams.remotes 记账、seat handle（get/subscribe/call）都由这张表派生。

## 一行
- `REMOTE_SEATS` 每个命名空间一行：方法名、可选的 descriptor id、参数（`remoteParam` 一份 codec 同时作 codec/strictCodec）与 answer 的 unwrap。
- 派生：`REMOTE_CONTRIBUTION.descriptors`；八次 `ctx.inject(["remote." + name])` 与 `seams.remotes[name]` 的 true/false；`createRemoteSeat` 的 handle（`get` / `subscribe` / `call` 与每个方法的直接调用）。
- `seat.call(method, ...args)` 吸收存在检查、try/catch 与 `{ok,value}` 信封，失败一律 null。三个 handle 工厂、七个调用包装、八段 inject 各只剩一行或一个循环。
- 消费面：UpdateCard / CleanupCard / HealthCard / HealthDock / KernelDock 拿 seat 当 handle；FoldNewsDock / SessionStatsDock / IdleWarningDock 拿 seat 上生成的方法；useSkillCatalog 也拿 adgcSkills seat（subscribe 后读 seat.list），不再有手写 ctx.get / ctx.inject 的第二条路径。
- 测试：`client.test` 新增「one REMOTE_SEATS row is the only place a namespace is written」「a seat handle: get, subscribe, call; a failed answer is null, never a throw」；原「every client-remote contract is actually injected by apply (the adgcSkills-seam regression)」补 exact-once 与 seam 赋值/清理断言。插件用例 595→600。

## 来源
- 2026-12-22 架构评审报告 c4（%TEMP%\architecture-review-20261222-1832.html）
- plugin/client.js；plugin/test/client.test.mjs；2026-12-23 提交
