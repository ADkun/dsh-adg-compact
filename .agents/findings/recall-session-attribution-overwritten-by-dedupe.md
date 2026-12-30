---
kind: finding
status: confirmed
topic: recall
sources: "crates/adgc-store/src/lib.rs 的 insert_block（INSERT OR REPLACE）与 blocks 表结构；crates/adgc/src/server.rs 的 search_call；plugin/index.js 的 recallTool 与 fold 的 archive.put；plugin/test/kernel.test.mjs 的 the same bytes are one block, whoever sends them"
updated: 2026-12-30
---

**结论**：`blocks` 按内容寻址，同一段原文跨会话只存一行，`insert_block` 的 `INSERT OR REPLACE` 会用后写入会话覆盖该行的 `session_hash` 并刷新 `created_at`。按 `blocks.session_hash` 判定「当前会话」的 recall 排序会把在别的会话再次归档过的同一段原文判成其他会话，而且它看起来像刚归档的。

## 证据

- `crates/adgc-store/src/lib.rs` 的 `insert_block`：`INSERT OR REPLACE INTO blocks(block_id, session_hash, kind, created_at, ...)`，`block_id = block_id_for(bytes)` 只由内容决定。
- `plugin/test/kernel.test.mjs` 的「the same bytes are one block, whoever sends them」：同一段字节先后用 `s1`、`s2` 归档，只会有一行、块号相同。
- `plugin/index.js` 的 `archive.put` 传的是 `String(session.id)`；`recallTool` 的 `execute` 现在只调用 `sessionOf(exec)` 校验会话，没有把会话传给内核。

## 影响

- 若要实现「优先当前会话」，用 `session_hash` 是现成且不改表结构的做法；代价是共享块只认最后写入的会话。
- 要完整记录块与会话的归属，需要新表记成员关系；历史数据无法补记，只能从改动之后的写入开始记。
