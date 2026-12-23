---
kind: decision
status: confirmed
topic: architecture
sources: "2026-12-22 架构评审候选 c2「一个 state 槽存储」；plugin/lib/slot-store.mjs 的 createSlotStore；plugin/index.js 五处构造；plugin/test/slot-store.test.mjs 的六个用例（含真实内核五槽集成）；2026-12-23"
updated: 2026-12-23
---

**结论**：c2「一个 state 槽存储」已落地——skills / stash / growth / stats / idle 五个会话状态槽的 state.get / put / list / delete wire 解码、JSON 或原文编解码收进 `plugin/lib/slot-store.mjs` 的 `createSlotStore`，「哪些槽可删」由 `clearable` 标志守住（当前只有 stash / skills 两处传 true）；index.js 五段手写 store 变成五行构造，槽名字面量从散落十二处降到构造处与 stats 能力探测一处。

## 接口
- `createSlotStore(kernel, slot, { text = false, clearable = false }) → { load, loadAll, save, clear }`。
- `load(session)` 接受 session 对象或 id；payload / header 二选一；缺失或坏 JSON 读作 null。`loadAll()` 一次 `state.list`，坏行跳过。
- `save` 默认 JSON，`text: true` 用于 growth 原文槽；`clear` 只对 stash / skills，其他槽在调用内核前抛错。
- 错误策略：内核错原样抛，由消费者决定「当没有」还是「重试」（stash 的瞬态读失败不能当成没有行）。

## 接线与行为差
- stats / idle 的 loadAll 读失败仍在 index 记日志并返回空表；idle 的 save 保留自带 try / catch 并记 'idle warning write skipped'；growth store 保留自带 try / catch（写失败返回 false，reminder 的 dirty 逻辑依赖它）。
- foldSpan、fold-door、slimmer 各多接一个 `store`，让顶层 helper 能写台账而不抓 apply 作用域。
- 逐字行为差：无功能差。可观测差两处：stats 写失败日志由 'stats write skipped' 收成 'fold stat skipped' / 'trim stat skipped'（都不阻断）；growth 缺失从 undefined 收成 null（reminder 的 readState 已显式同时接受 null / undefined）。loadAll 跳过空 session 行，与消费者原有过滤一致。
- 验证：plugin 595 通过、0 失败；check-doc-claims 通过（595 / 102 / 14）；check-docs ERROR 0（唯一 WARN 是既存 releasing.md 未归类）；两个零上下文对抗子代理均 PASS（行为等价 + 架构/文档审计，含真实内核五槽探针）。活体 127.0.0.1:3080 的 host 启动于 04:53，早于本改动（05:11–05:20），当前页面仍是旧代码；c2 无可见 UI 变化，需重启 dsh 后复验。

## 来源
- 2026-12-22 架构评审报告 c2（%TEMP%\architecture-review-20261222-1832.html）
- plugin/lib/slot-store.mjs、plugin/index.js、plugin/lib/fold-door.mjs、plugin/test/slot-store.test.mjs；2026-12-23
