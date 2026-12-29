---
title: 工具输出减重用例与验证
owner: adg
status: current
last_reviewed: 2026-12-18
---

# 工具结果减重：用例与验证

Slim / ToolSpill / 台账的用例总表。方法与真相见 [design-slimming](design-slimming.md)；不变量与红线（R10 / R20、ToolSpill I18–I21）见 [design](design.md)。返回 [testing-guide](testing-guide.md)。

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-S01 | Slim | 宽结果被削、头尾保留、其余字段原样 | — | `plugin.test`「slims a large text result and keeps the rest of the decision」 |
| T-S02 | Slim | 小结果、失败结果、`skill` 加载的整份指令、本插件自己的输出不动 | R10 | `plugin.test`「leaves small results, failures, the skill loader and its own output alone」/「a failed command keeps its output, and a search result is never cut」 |
| T-S03 | Slim | 门槛以 token 计，调大就放行更多 | — | `plugin.test`「the threshold is in tokens, and a bigger setting lets more through」 |
| T-S04 | Slim | 多块结果逐块判断，只削宽的那些 | — | `plugin.test`「a multi-block result keeps its blocks and only shortens the wide ones」 |
| T-S05 | Slim | 报错、非零退出、检索类不削；进度条与 ANSI 无损；坏 UTF-8 不 panic | R10 | `adgc` 的 `slim::tests` 多条 |
| T-S06 | Slim 观测层 | 每次裁剪切口写英文前缀 + 机器描述符（`L:first:last:tokens`（原文行号，经 origin 映射）/ `B:tokens` / `C:line:from:to:total`（原文行号＋省略字符区间＋总字数） / `I:count` / `S:chars`），由 JS 渲染成最终标记 | — | `adgc` 的 `slim::tests::marker_names_the_line_range`、`char_cut_keeps_line_numbers_true` |
| T-S07 | Slim 观测层 | 单一超长行无内部分行时按字符留头 260 / 尾 100，`C` 标记带原文行号与归一化行的省略字符区间 `[260, total-100)`（`unfold` 对暂存原文同规则归一化后按页取回，与所见一致） | — | `adgc` 的 `slim::tests::one_huge_line_is_char_truncated`、`char_cut_marker_names_the_recoverable_char_range`、`char_cut_marker_names_the_original_line` |
| T-S08 | Slim 形状 | diff 保留每个 `diff --git` 与 `@@` 头；表格被识别，超门槛时按头尾裁到 ≤ 门槛（保表头） | — | `adgc` 的 `slim::tests::diff_keeps_every_hunk_header`、`shape::tests::detects_table`、`table_shape_lands_under_the_threshold` |
| T-S09 | ToolSpill | 大输出被削后原文进 `tool_spill`，`unfold` 按块号字节级取回 | I18 / I20 | `plugin.test`「a lossy bash result spills its original and unfold reads it back」 |
| T-S10 | ToolSpill | 免暂存清单内的工具（默认 read/glob）**整行裁剪**只裁剪不落盘；`recall` 与 `stats` 看不见 spill | I19 | `plugin.test`「a read result is trimmed but never spilled」；`kernel.test`「a spilled tool result stays out of stats and search」 |
| T-S11 | ToolSpill | 行内字符截断不可由更窄重读恢复，故**一律落盘**（即便工具在免暂存清单）；落盘不可得时原样输出整行，绝不呈现不可取回的有损文本 | ToolSpill·I21 | `plugin.test`「a read result with one huge line is archived, so the cut line reads back whole」/「a character cut with nowhere to archive it is handed back whole」；`adgc` 的 `slim::tests::a_char_cut_is_marked_for_archiving` |
| T-S12 | Slim 观测层 | 行内字符标记不增删行，切口行范围只引用真实行号 | — | `adgc` 的 `slim::tests::char_cut_keeps_line_numbers_true` |
| T-S13 | Slim | lossy 尽量保留到门槛：大日志保住中间 ERROR，结果不超门槛也不塌成残片（碎片 >32 段退连续头尾） | R20 | `adgc` 的 `slim::tests::a_big_log_keeps_its_middle_error_and_lands_near_the_budget` |
| T-S14 | Slim | ≥3 条相同短行也折成一条（无长度门槛） | R20 | `adgc` 的 `slim::tests::repeated_short_lines_collapse_without_a_length_floor` |
| T-S15 | Slim 形状 | 代码形状（800 小函数）在默认门槛下 after ≤ 门槛（保骨架/错误行，必要时退 generic 头尾） | R20 | `adgc` 的 `slim::tests::code_shape_lands_under_the_threshold` |
| T-S16 | Slim 形状 | 表格 2000 行超门槛后裁到 ≤ 门槛且保留大半表体（非塌成残片） | R20 | `adgc` 的 `slim::tests::table_shape_lands_under_the_threshold` |
| T-S17 | Slim | 宽 JSON 对象转储（4000 键 pretty）超门槛后按字符兜底到 ≤ 门槛，不被结构性收缩原样放过 | R20 | `adgc` 的 `slim::tests::a_wide_pretty_json_dump_lands_under_the_threshold` |
| T-S18 | Slim | 超大 `[stderr]` 尾段也被压到 ≤ 门槛（不再无界追加）；错误/告警密集的尾段同样退连续头尾到 ≤ 门槛 | R20 | `adgc` 的 `slim::tests::a_huge_stderr_tail_is_bounded`、`an_error_dense_stderr_tail_is_bounded` |
| T-S19 | Slim | 门槛边缘(夹具 8192)的表被裁到 ≤ 门槛，不退成 mode=none 原样 | R20 | `adgc` 的 `slim::tests::a_table_over_the_threshold_is_trimmed_not_returned_whole` |
| T-S20 | Slim → 台账 | 削瘦被记进台账（次数 / 省下的 token / 段数；裁省按平台 `estimateMessage` 计，与横幅、占用环同源）；小到不用削的结果不记；同一归档重载后仍读得回 | SessionStats·I37 / ·I38 / ·I39 | `plugin.test`「a trim lands in the ledger the composer strip reads」/「a result too small to cut is not counted」/「a reloaded plugin reads its counters back out of the archive」 |
| T-S21 | ToolSpill → 清理 | 删本地已删会话整卷（blocks / tool_spill / state / stats / sessions）与超龄 spill，保留仍存在会话的块与新鲜暂存；live 集未知时只按龄清、不清孤儿 | R24 | `adgc-store` 的 `cleanup_tests::purges_deleted_sessions_and_aged_spills_but_keeps_live` / `unknown_live_set_only_trims_by_age` |
| T-S22 | Slim·PTC | run_code 每个 log 块与 logs 之后的文本各为独立单元裁（宿主把 logs 的 text 块首尾相接 `join('')`，不加分隔符）：超门槛者各自落独立块、可按块号取回；details 块（sandbox 提示等）原样保留不裁；程序 `value` 原样不动；各单元都不超门槛则整段原样（不退回整段一刀）；单一超长行（C 型）在 PTC 下给「行+字符区间」把手，`unfold` 按页取回原文，不再陷入取回→再削闭环 | R4 / R20 | `plugin.test`「a run_code result is trimmed chunk by chunk, and its value is left whole」/「a host-framed run_code result (text blocks concatenated, no separator) is trimmed chunk by chunk」/「a host-framed run_code details block rides beside the trimmed logs verbatim」/「a run_code of many small chunks is left whole, never cut as one blob」/「a run_code return value is trimmed like a log chunk, and unfold reads it back」/「a run_code return is trimmed but a sandbox notice in the tail is kept」/「a run_code with no logs still trims a huge return value」/「a character cut names a char range that pages the original back, never a dead end」/「a paged char slice fits under the threshold, so inspecting it is not cut again」 |
| T-S23 | Slim 接缝 | JS↔内核 slim 的字节契约：item 的 `len`=单元 UTF-8 字节数、payload 按序拼接、`none` 不占字节；解码按 outcomes 顺序消费，`id` 与索引不符 / `len` 越界 / 数量或 `mode` 不符 / 末尾余字节即抛 | — | `slim-protocol.test`（8 例：编码字节数/多字节、none 穿插、char_cut 透传、id 乱序、len 越界、数量/未知 mode、trailing 余字节） |
| T-S24 | Slim→JS 渲染 | 描述符被 JS 就地渲染成内联取回把手：已暂存+`L`→`[unfold <block> from_line A to_line B]`（行号经 origin 映射回原文，切片逐行精确）；已暂存+`C`→`[unfold <block> from_line L char_from A char_to B]`（行内字符区间，按页取回）；已暂存+`B`→`[unfold <block> from_line 1]`（整块入口，`unfold` 按页给）；已暂存+`I`/`S`（结构收缩）→整篇只在首个省略处给一个 `[unfold <block> from_line 1]`、其余省略处留 `…`（行内 `… (N chars)`/`… N more items` 已示意）；免暂存工具→`read` 在包封三行与第一条 `N: ` 行原样在场时换算成文件行号与 `[re-read with offset=A]`（不写 limit）；包封被切口挪走或量不出偏移的 read、别的工具、无块号 `I`/`S` 一律 `[re-run narrower]`；末尾不再追加提示 | R20 | `plugin.test`「a lossy bash result spills its original and unfold reads it back」「a read result is trimmed but never spilled」「a spilled from_line/to_line handle cuts the stored original exactly, despite lossless line folding」「a read hint names the file lines to re-read, not the result text lines the kernel counted」「a read cut that removed the envelope or the first numbered line falls back to re-run narrower」「a numbered-looking result from a tool that is not read still says re-run narrower」「a read result that is spilled keeps its unfold handle verbatim」 |
| T-S25 | Slim 入口 | `slimSkipTools` 命中的工具（不分大小写）整条结果原样透传；同一结果不命中时会被削。本插件六工具、`skill`、报错与非零退出、检索类、非文本结果仍先被拦下 | R10 | `plugin.test`「a tool the config exempts from slimming is handed over exactly as produced」 |
| T-S26 | Slim/PTC 收敛 | 单行结构化 JSON（`I`/`S` 结构收缩）在 PTC 下不再「整块 retrieve→再削」死循环：`unfold` 整块取回受 `unfoldPageChars` 约束（单行字符页+`next_char`、多行行页+`next_line`），一页放回 `run_code` 低于门槛不再被削；无块可取（且非可重读工具）一律退回原文 | R4 / R11 | `plugin.test`「a single-line JSON document that is structurally shrunk pages back to the exact original under PTC」 |
