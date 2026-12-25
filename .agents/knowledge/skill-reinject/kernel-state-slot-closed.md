---
kind: knowledge
status: confirmed
topic: skill-reinject
sources: "crates/adgc/src/server.rs 的 state_slot / state_get_call / state_put_call / state_delete_call；crates/adgc-store/src/lib.rs 的 schema 建表块、get_stash/put_stash/delete_stash、list_state、cleanup 的孤儿循环；插件侧复现：plugin/index.js 的 muteStore 调 state.put slot:'skills'"
updated: 2026-12-22
---

**结论**：内核的会话 state 槽是闭集（growth / stats / idle / stash），`state.get` / `put` / `delete` / `list` 带一个没登记的 `slot` 会被 `state_slot()` 当场拒掉（`slot must be growth, stats, idle or stash`），插件的写入静默变成「只在内存里活着」。新增一个槽要一次改全六处，漏一处就等于没做：

- adgc-store 的 schema 建表块加表（`CREATE TABLE IF NOT EXISTS` 在每次打开时跑，老归档无需迁移，`SCHEMA_VERSION` 不必动）；
- 对应的 `get_x` / `put_x` / `delete_x` 三个方法（照 `get_stash` 一组写：put 先 `touch_session`，delete 返回是否真删到行）；
- `list_state` 的闭集映射加一条 `"x" => ("session_x", "x_json")`，否则 list 报 `unknown state slot`；
- `cleanup` 的孤儿会话循环里加一句 DELETE，否则删会话后留一行死重量（既不计数也不报错）；
- server.rs 的 `state_slot()` allowlist；
- server.rs 的 `state_get_call` / `state_put_call` / `state_delete_call` 三个分支（delete 只放行「消费即删行」的槽；growth/stats/idle 是原地改写，不能被误删）。