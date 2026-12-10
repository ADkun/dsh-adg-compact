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

无。

## 已定待做

| 目标 | 验收判据 | 状态 | 关联 |
| --- | --- | --- | --- |
| 首个正式版 1.0 | ① `v1.0.0` 的 Release 附四平台二进制、插件 tgz 与 `SHA256SUMS.txt`，任一内核资产解压后 `adgc selftest` 14 项全过 ② M-4 在 Linux 与 macOS 各有一份真机留档 ③ 工具 schema、配置 17 键、归档块格式、`adgcUpdate` 四方法契约在 0.x 末次发布后无破坏性改动 | approved | docs/releasing.md |

### 工具输出暂存清理预案（暂不实现，与会话上下文压缩侧的清理合并设计）

`tool_spill` 只存可重算的工具输出原件，生命周期与折叠原文相反（前者可删，后者按 `R12` 永不删）。预案：① 只清 `tool_spill` 与其独立 payload 根，绝不触碰 `blocks`；② 触发维度候选——按龄 TTL、总量上限、会话结束即清、每会话保留最新 N 块，具体口径待与会话压缩侧清理统一后定；③ 清掉后其切口里的块号成为失效把手，模型退回「带范围重读 / 重跑命令」，这正是 spill「尽力而为缓存」契约的一部分，不算错误。

### 工具输出减重的行号边界（一处已知，暂不修）

0.4.1 起行内字符截断改为行内标记、必须暂存（ToolSpill·I21），整行 gap 的 `lines A–B` 不会再被字符截断撑大。仅剩一处会让行号相对原文件漂移，暂不修：`lossless` 把连续空行并成一条、把 ≥3 条相同的行折成一条（标 `repeated N times`；原「长度 ≥8」门槛已删，短行也会折，行号漂移面更大，仍暂不修），此后 gap 行号按清洗后的行计，相对原文件会偏。原先记录的“单行文档在 `json_cut` 内结构收缩后无可重读区间”已在 0.4.1 一并处理：这类收缩现标记为字符级并强制暂存（代价是每份大 JSON 的 read 多写一条 spill），可由 `unfold` 取回。

## 待决策

| 目标 | 验收判据 | 状态 | 关联 |
| --- | --- | --- | --- |
| 输入框下方状态条加一枚按会话累计的「折 x 裁 y 压 z」统计（暂不做，待拍板是否实现） | ① 落点：`conversation.composer.dock` 新条目，位于「用量」pill 与右侧上下文占用环之间；无值时整条不渲染，状态条与未加时一致（不占位、不抖） ② 形态：三项以空格分隔（不用「·」），字色复用 DSH 既有统计字色，不新增颜色 ③ 口径：折＝成功落地折叠次数（refused 不计）；裁＝被 slim 且确实变小的工具输出次数；压＝折所省＋裁所省 tokens（内核 `estimate_tokens` 同一把尺） ④ 条件显示：折仅 folds>0、裁仅 slim>0、压仅二者有其一，皆 0 则整条隐藏 ⑤ 单位自 k 起：k→M→B→T，一位小数，四舍五入满 1000 升一级 ⑥ 跨插件重载 / DSH 重启保留（累计值随会话持久化，复用 archive 的会话状态存储且不覆盖增长基线） ⑦ hover 明细给出折叠省 / 削瘦省拆分与裁的段数、有损段数 ⑧ 不改工具规范 value、不写会话日志事件、不影响 FoldNews 横幅与 ContextMeter | needs-decision | `package/lib/news-service.mjs` 的零参 Remote 范式；`package/index.js` 的 `foldSpan()` 与 `createSlimmer()`（累加点）；`package/client.js` 的 `conversation.input.dock` 注册（同型可参照） |


## 明确不做

| 目标 | 理由 |
| --- | --- |
| 请求级成本账（billion-context 的 `acp_cache`） | 2026-12-08 定案属范围外；`budget` 只回答占用、归档与保护窗口，不做逐请求计费。 |
| 按消息号 `mNNNNN` 寻址与引用 | 折叠区间由插件自己算，调用者只给 focus、不点名压哪段；消息号只剩"精确回指某一条"一半用途，而块号加行号已能精确取回原文（2026-12-08 定案）。 |
| 删除折叠历史块（物理清理过时历史） | 2026-12 定案不做：删 `blocks` 会推翻 R12 / I2（块只增不删、`unfold` 永远可取回）且不可逆，等于把「信息没看全还能取回原文」的兜底也删掉。消除「旧笔记误导」改用另一条路：点 3 让新笔记吞掉并丢弃被取代内容 + 点 4 打摘要时间 + `recall` 按块时间升序并带时间戳（最新在最后），模型一眼判新旧，无需删块。 |
| 分叉继承父会话的增长量 | 2026-12-09 定案不做：平台不向插件暴露用户分叉的父 id（`dsh-api-session-controller` 的 fork 只写 `isSeeded`/`cwd`/`agentPreset`，仅 `dsh-subagent` 写 `parentSession`），可行路径只剩用最后一张 checkpoint 的 `compactionId` 锚点反查父基线；要覆盖父从未折叠、折叠后被 unfold、window 变化、锚点写失败等一串边界，收益却有限——分叉时增长量归零本就保守且不失守（强制折叠看绝对占用、冷折叠看静默，都不依赖增长基线）。 |
| 偶发 too_small 归因（原怀疑"压力表滞后于刚落地的大工具结果"） | 2026-12-11 定案不做（已核实，非滞后）：adgtry 独立 profile 默认配置 6 次真机实测，`[adgc] plan` 报的会话总 token 比同一刻 `budget` 的 `tokens` 恒少 6,262–7,142（均 < `minFoldTokens` 8,000），且差距随内容增大反降（64k 内容差 6,262、3k 差 7,142）——与"大数据撑失真压力表"方向相反；此差距是固定请求开销（工具 schema / 系统提示，`totalTokens` 计入而逐条 node 求和不计入），非计量滞后。有大数据（≥17k）的 5 次折叠全部成功，唯一 too_small 发生在可折区≈2.1k 的极小会话、属真实拒绝。故无待处理的滞后；若将来真机再现且差距 ≥8,000，再按原判据复核。 |
