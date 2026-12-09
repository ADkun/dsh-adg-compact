---
title: dsh-adg-compact 上下文折叠 路线图
owner: adg
status: current
last_reviewed: 2026-12-09
---

# 路线图

这里只写"打算成真什么、怎么算成真"。已经成立的事实以 [design.md](./design.md) 为准（怎么装、怎么用见 [README](../README.md)），代码是底层真相源。
条目状态词表：approved / in-progress / needs-decision（表头 frontmatter 的 `status` 是文档状态，另用 draft / current / deprecated）。条目实现后从此处删除：结论并入 design.md，验收方式并入 testing-guide.md。

## 在办

无。

## 已定待做

| 目标 | 验收判据 | 状态 | 关联 |
| --- | --- | --- | --- |
| 首个正式版 1.0 | ① `v1.0.0` 的 Release 附四平台二进制、插件 tgz 与 `SHA256SUMS.txt`，任一内核资产解压后 `adgc selftest` 14 项全过 ② M-4 在 Linux 与 macOS 各有一份真机留档 ③ 工具 schema、配置 16 键、归档块格式、`adgcUpdate` 四方法契约在 0.x 末次发布后无破坏性改动 | approved | docs/releasing.md |

## 待决策

| 目标 | 验收判据 | 状态 | 关联 |
| --- | --- | --- | --- |
| 分叉继承父会话的增长量 | ① 现状：平台不向插件暴露用户分叉的父 id（`dsh-api-session-controller` 的 fork 只写 `isSeeded`/`cwd`/`agentPreset`；仅 `dsh-subagent` 写 `parentSession`），故本版分叉从自身 token 起算 ② 若要做，可用「父事件前缀指纹」或最后一张 checkpoint 的 `compactionId` 反查父基线 ③ 判据：从父当前尾分支时子会话首步 grown 继承父值并跨阈值提醒；从更早轮分支安全降级为不继承；不误伤子代理 | needs-decision | `package/index.js` 的 `ensureGrowthState`；`crates/adgc-store` 的 `session_state` |
| 二级折叠：让已经折出来的笔记自己也能被再折一次 | ① 触发条件可算：笔记区占窗口 > 25% 且笔记本数 ≥ 8 才动手，其余情况一次都不许触发（笔记区 = 所有 checkpoint 消息的 token 之和，笔记数 = checkpoint 消息条数，窗口 = `budget` 报出的 `tokens`）② 二级笔记头写明它吞掉的轮区间与块号清单，`unfold` 凭其中任一 id 仍能取回原始字节 ③ 折后会话仍被平台的 `assertReleasedV4Relationships` 接受（与 `fold-e2e` 既有契约测试同一条判据）④ 一次二级折叠至多写一对 `compaction/start` + `compaction/end` 与一条 `surfaceOp: replace`，其成本由触发条件摊在 ≥ 8 张笔记上 | needs-decision | design.md 的 FoldPlan 一节；`crates/adgc-core/src/plan.rs` 的 `compute()` |
| 偶发 too_small：确认"压力表滞后于刚落地的大工具结果"而不是规划器算错 | ① `ADGC_DEBUG=1` 下 `[adgc] plan` 那行报出的会话总 token，比同一时刻 `budget` 返回的 `tokens` 少至少 `minFoldTokens` ② 同形状重跑时这处差额消失。两条同时成立才算数；该日志在 `ADGC_DEBUG=1` 时同时打到 stderr，平时只进宿主的 debug 日志 | needs-decision | `package/index.js` 的 `foldSpan()` 与 `budget` 工具；`package/lib/fold.mjs` 的 `describeReason()` |

二级折叠为什么现在不做（一句话）：每次折叠只动最后一张笔记之后，缓存失效点只前进、不后退，已折部分永不重付——这是 `compute()` 把起点钉在最后一张笔记之后换来的；重折旧笔记才会让失效点倒退，把已经付过的前缀再打碎重付一遍。真机印象（未留档）：笔记约为被折原文的 0.25%–4%，最长一次会话 12 张笔记，尚未撞到 25%。

## 明确不做

| 目标 | 理由 |
| --- | --- |
| 请求级成本账（billion-context 的 `acp_cache`） | 2026-12-08 定案属范围外；`budget` 只回答占用、归档与保护窗口，不做逐请求计费。 |
| 按消息号 `mNNNNN` 寻址与引用 | 折叠区间由插件自己算，调用者只给 focus、不点名压哪段；消息号只剩"精确回指某一条"一半用途，而块号加行号已能精确取回原文（2026-12-08 定案）。 |