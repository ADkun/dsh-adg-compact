---
kind: finding
status: open
topic: health
sources: "plugin/lib/health.mjs:71 (CONTRACTS.hostServices)、:167 (CHECKS.services.expect)、:622-645 (checkServices)、:731-742 (finish 探针次序)；全仓 grep hostServices 只有定义一行；2026-12-22 架构评审（子代理勘察 + 主线程复核）"
updated: 2026-12-22
---

**结论**：R30 的「清单唯一来源」在 health.mjs 内部已经漂了：`CONTRACTS.hostServices` 全仓没有读者，真正的检查是 `checkServices` 里五段手写 `typeof`，而 `CHECKS.services.expect` 第三次复述方法表时漏掉了代码里确实在查的 `llm.resolveModelInfo`。

## 证据
- `CONTRACTS.hostServices`（health.mjs:71）在 `plugin/` 下只有这一行定义，探针、报告、客户端词条都不读它。
- `checkServices`（health.mjs:622-645）手工取 `tokenMeter` / `llm` / `pluginManager`，判 `measure` / `contextPressure` / `stream` / `resolveModelInfo` / `listBundles`；其中 `resolveModelInfo` 标为 optional missing，不进 `bad`。
- `CHECKS.services.expect`（health.mjs:167）只写「tokenMeter 有 measure 与 contextPressure；llm 有 stream；pluginManager 有 listBundles」，没有 `resolveModelInfo`。
- 同类硬编码还有 tools（:122 列六个名字）、events（:131 列三个）、commands（:140 列两个）、clientSlots（:185 写死「6 个槽位、9 个座位」与五个 id），而 remotes（:149）与 clientRemotes（:194）已经是从 CONTRACTS 插值的。
- `finish()`（:731-742）另写一份 9 项探针次序，靠 health.test.mjs:543 的断言与 CHECKS 对齐。

## 处置
评审候选 c8：hostServices 改成行表 `{name, methods:[{name, required}]}`，checkServices 按表循环同时产出 parts 文本与判定；expect 文本从 CONTRACTS 插值；探针次序由同一张表决定。CONTRACTS 仍是独立字面量（R30 不变）。
