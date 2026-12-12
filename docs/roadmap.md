---
title: dsh-adg-compact 上下文折叠 路线图
owner: adg
status: current
last_reviewed: 2026-12-11
---

# 路线图

这里只写"打算成真什么、怎么算成真"。已经成立的事实以 [design.md](./design.md) 为准（怎么装、怎么用见 [README](../README.md)），代码是底层真相源。
条目状态词表：approved / in-progress / needs-decision（表头 frontmatter 的 `status` 是文档状态，另用 draft / current / deprecated）。条目实现后从此处删除：结论并入 design.md，验收方式并入 testing-guide.md。

## 在办

| 目标 | 验收判据 | 状态 | 关联 |
| --- | --- | --- | --- |
| 收录进 dsh-market，插件页直接点击安装 | 市场索引收录本插件，点条目里的 tgz 安装后正常启用（v0.21.0 起条目 `tarball` 指向 `releases/latest/download/dsh-adg-compact.tgz`）。已在全新 profile 里验过安装与挂载，只剩维护者合并 | in-progress | PR #22665、README 的安装表、docs/releasing.md |

## 已定待做

| 目标 | 验收判据 | 状态 | 关联 |
| --- | --- | --- | --- |
| 首个正式版 1.0 | ① `v1.0.0` 的 Release 附四平台二进制、插件 tgz 与 `SHA256SUMS.txt`，任一内核资产解压后 `adgc selftest` 14 项全过 ② M-4 在 Linux 与 macOS 各有一份真机留档 ③ 工具 schema、配置键、归档块格式、`adgcUpdate` 四方法契约在 0.x 末次发布后无破坏性改动 | approved | docs/releasing.md |
| 全面复盘统计页（跨会话 / 跨时间的折叠与减重总览） | 一个只读页面按时间与会话聚合折了几次、裁了几次、省多少 token 并可导出；数据全部取自既有 `session_stats` / `blocks`，不新增写入路径 | needs-decision | — |



## 待决策

| 目标 | 验收判据 | 状态 | 关联 |
| --- | --- | --- | --- |
| 内核与 JS 的职责边界重排：内核只产结构化事实（切了什么），面向模型的呈现/措辞/取回一律由 JS 渲染 | 切口标记「描述符化 + JS 渲染」是已落地的首例；逐项排查仍在内核里生成「面向模型文本」的位置并评估迁移，每迁一处都要有对应单测且 `slim` 字节契约不变 | needs-decision | docs/design-slimming.md |

## 明确不做

| 目标 | 理由 |
| --- | --- |
| 请求级成本账（billion-context 的 `acp_cache`） | 2026-12-08 定案属范围外；`budget` 只回答占用、归档与保护窗口，不做逐请求计费。 |
| 按消息号 `mNNNNN` 寻址与引用 | 折叠区间由插件自己算，调用者只给 focus、不点名压哪段；消息号只剩"精确回指某一条"一半用途，而块号加行号已能精确取回原文（2026-12-08 定案）。 |
| 删除折叠历史块（物理清理过时历史） | 2026-12 定案不做：删 `blocks` 会推翻 R12 / I2（块只增不删、`unfold` 永远可取回）且不可逆，等于把「信息没看全还能取回原文」的兜底也删掉。消除「旧笔记误导」改用另一条路：点 3 让新笔记吞掉并丢弃被取代内容 + 点 4 打摘要时间 + `recall` 按块时间升序并带时间戳（最新在最后），模型一眼判新旧，无需删块。会话被永久删除后整卷归档随之清理属例外，见 design 的 R24——此条只反对清理仍存在会话的过时块。 |
| 分叉继承父会话的增长量 | 2026-12-09 定案不做：平台不向插件暴露用户分叉的父 id（`dsh-api-session-controller` 的 fork 只写 `isSeeded`/`cwd`/`agentPreset`，仅 `dsh-subagent` 写 `parentSession`），可行路径只剩用最后一张 checkpoint 的 `compactionId` 锚点反查父基线；要覆盖父从未折叠、折叠后被 unfold、window 变化、锚点写失败等一串边界，收益却有限——分叉时增长量归零本就保守且不失守（强制折叠看绝对占用、冷折叠看静默，都不依赖增长基线）。 |
| 偶发 too_small 归因（原怀疑"压力表滞后于刚落地的大工具结果"） | 2026-12-11 定案不做（已核实，非滞后）：adgtry 独立 profile 默认配置 6 次真机实测，`[adgc] plan` 报的会话总 token 比同一刻 `budget` 的 `tokens` 恒少 6,262–7,142（均 < `minFoldTokens` 8,000），且差距随内容增大反降（64k 内容差 6,262、3k 差 7,142）——与"大数据撑失真压力表"方向相反；此差距是固定请求开销（工具 schema / 系统提示，`totalTokens` 计入而逐条 node 求和不计入），非计量滞后。有大数据（≥17k）的 5 次折叠全部成功，唯一 too_small 发生在可折区≈2.1k 的极小会话、属真实拒绝。故无待处理的滞后；若将来真机再现且差距 ≥8,000，再按原判据复核。 |
