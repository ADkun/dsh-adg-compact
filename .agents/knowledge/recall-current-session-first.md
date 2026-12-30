---
kind: decision
status: confirmed
topic: recall
sources: "用户确认 2026-12-30（设计审问第 1 轮 Q1-Q6，第 2 轮 Q7 选 B、Q8 是、Q9 选 A）；crates/adgc-store/src/lib.rs 的 search、Phase、parse_cursor 及检索测试；crates/adgc/src/server.rs 的 search_call；crates/adgc/src/selftest.rs 的 archive_search；plugin/index.js 的 recallTool；plugin/test/kernel.test.mjs 的 search puts the current session first, newest block first, and pages within it；docs/design.md 的 R21"
updated: 2026-12-30
---

**结论**：recall 改为当前会话优先，九条已定：① 当前会话与其他会话两段都按时间从新到旧，同块内行号从大到小，docs/design.md 的 R21 一并改写；② 当前会话按 `blocks.session_hash == session_key(当前 session.id)` 认定，不改表结构，内容寻址下共享块只认最后归档它的会话；③ `limit` 是整次调用的总条数预算，当前会话优先填满，剩余才给其他会话，翻页时先翻完当前会话再进其他会话；④ 当前会话按字面 `session.id` 算，子代理、父会话、fork 都算其他会话；⑤ 命中输出不加来源会话标记，字段不变；⑥ 作为 recall 默认行为始终开启，不加配置也不加参数；⑦ 旧格式游标不兼容：不识别就直接忽略、按新顺序从头搜，不做旧扫描路径；⑧ 无会话的全局检索也从新到旧，与 recall 方向一致；⑨ recall 工具描述写明当前会话优先与两段从新到旧，重出 TOOL_CONTRACTS 快照。