---
kind: knowledge
status: confirmed
sources: "plugin/lib/instruction-diff.mjs 的 diffFor（chars(diff.text) * 2 >= chars(section.body)）；docs/design-instruction-diff.md「退回全文的九个时机」第 9 条；~/.dsh/sessions/--D-dsh-plugins-compaction-dsh-adg-compact--/session-f8334eda-a56e-4e57-acb4-4bc83dd41dcd/session.v4.jsonl.zstd 的 user/message（seq 422 / 1211 / 1514 / 1647，2026-12-16）；用户决定 2026-12-16"
updated: 2026-12-16
topic: prompt-cost
---

一句话：`.agents\AGENTS.md` 的更新整份发出，**不是路径没被覆盖**（ instruction diff 没有路径名单），是被「diff 不划算」的阈值挡下 —— `chars(diff.text) * 2 >= chars(section.body)`。

- 没有名单：`instructionChanges()` 只要求 `source.kind === 'agent-instructions'` 且 `form === 'instructions'`；路径全部取自 `source.changes[].path`。`.agents\AGENTS.md`（反斜杠）在 `source.changes` 里就是它，`splitSections()` 解得出、digest 也验得过（后两条要补 1 个尾换行才 match，`bodyProven` 的 trailing 正是干这个的）。
- 本会话 .agents 注入：seq 422（19:12，首见 `Additional instructions from:`，全量，应当）→ seq 1211（19:35）正文 881 字，c=3 的 diff 1218 字 → 1218×2 ≥ 881 → 全量 → seq 1514（19:59）1047 字，diff 796 → 796×2 ≥ 1047 → 全量 → seq 1647（20:04）1177 字，diff 1094 → 1094×2 ≥ 1177 → 全量。
- 同场根 AGENTS.md 的两次更新（seq 824、849）确实换成了 `The diff below is the only difference` —— 机制有效，只是文件大才划算。
- 降上下文重算：19:59 c=1 得 488（×2=976<1047 ✓）；20:04 c=0 得 497（×2=994<1177 ✓）；19:35 c=0 得 684（×2=1368≥881 ✗，仍全量）。
- 这是设计行为（「退回全文的九个时机」第 9 条）。

**2026-12-16 决定：不改。** 四档候选（去掉 ×2 / 上下文自适应 3→1→0 / 小文件一律不带上文 / 不改）摆出来之后，用户选「不改」：小文件发全文本来就比发差额便宜，现状最好。「把自动注入的文件范围扩大」这个需求一并放弃 —— 范围本来就是自动的（跟着 `source.changes[]` 走），没有名单可扩。
