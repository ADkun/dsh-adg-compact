---
title: 图片与附件用例与验证
owner: adg
status: current
last_reviewed: 2026-12-18
---

# 图片与附件：用例与验证

方法与真相见 [design-images](design-images.md)；返回 [testing-guide](testing-guide.md)。

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-IMG01 | 归档占位符 | 图片/文件保留身份、尺寸与可读路径；无路径退回 id/名称，无附件标 unreadable；PTC 注入不冒充用户消息 | — | `fold.test`「images and files keep their identity and readable path in the archived transcript」/「the span document records where each image sits and what it was next to」/「a PTC-injected image is labelled as PTC, not a user message」 |
| T-IMG02 | 摘要引用 | 摘要的 `[image: id]` 标记解析成 `[图N]`/`[image N]` 与图片列表（序号、归档行号、来源、开头 40 字并识别工具结果 `<path>` 文件名（多图按出现顺序配对）、path；未知标记删除）；未引用图仍在归档；提示词写明引图规则 | — | `fold.test`「summary image citations become numbered links and a list, and unknown ones are dropped」/「a read_image result names the file it read in the image list」/「two images in one tool result each take their own path file name」；`fold-e2e`「a folded image keeps a readable path in the archive and the note maps its citation to that line」；`adgc-core` 的 `prompt::tests::the_rules_say_how_to_cite_an_image_they_saw` |
| T-IMG03 | 摘要失败降级 | 冷路按 `inputModalities` 预检：不支持图片直接发占位符；图片/多模态错误只重试一次（暖路没设 `summaryModel` 保持暖形状，其余改冷形状），非图片错误（含碰巧带 `content type` 的 400）与已预剥离请求不重试；真实图片 400 仍重试 | — | `summarise.test`「a cold summary on a text-only route replaces images with placeholders before sending」/「a warm summary that hits an image limitation retries once with placeholders and keeps the warm shape」/「a warm summary with a chosen summary model retries an image failure cold with placeholders」/「a cold summary that hits a multimodal error retries once with placeholders」/「a non-image summary error is not retried」/「a non-image 400 is not treated as an image failure」/「an image rejection nested in a cause is still retried once」/「a real image rejection with 400 still retries once with placeholders」/「a cold request already stripped by the modality precheck is not retried again」 |

## 人工验证

| 项 | 判据 | 负责 |
| --- | --- | --- |
| M-25 | 真机折一段含图会话：归档占位符带 id 与可读路径；摘要引用图片时笔记出现对应 `[图N]` 与图片列表（归档行号 + 来源 + 开头文字 + path），`unfold` 到该行后路径可直接 `read_image`；未引用图仍在归档；PTC 读图（`run_code` 结果或 `ptc-mode` 注入）同样可找回；模型不支持图片/多模态失败时只重试一次并成功落盘 | 发版人 |

## 本次留档（2026-12-18 · Windows · 独立 headless 实例）

配置：headless profile + overlay 挂开发树 `plugin/index.js`（`binary` 指 `target/release/adgc.exe`、独立 `archive`、`protectMessages 0`、`minFoldTokens 100`、`summaryEffort low`，会话路由 `magpie/group/never-stuck`）。run1 用 `read_image` 读 `plugin/assets/icon-180.png`（180×180 webp）；run2 `--session-id` 续接调 `fold`：7 条 → 1 条笔记，6,192 → 149 token，块 `b716d958df1`。归档占位符为 `[image webp 180x180 · sha256:563afdeb… · path "C:\Users\<user>\.dsh\attachments\v1\objects\56\563afdeb…"]`；笔记前置图片列表（归档行号 169、工具 read_image 结果、path），正文含 `[图1]`；日志 `compaction/start` / `compaction/summary` / `compaction/end` 各一，续接会话正常回复；`unfold` 取该归档行得到同一占位符，路径直接 `read_image` 返回 180×180。

PTC 侧：本机 web PTC 会话里 `run_code` 调 `read_image` 后，日志记 `tool/ptc-dispatch` 与带 image attachment 的 `tool/result`；`source.kind='ptc-mode'` 的注入形状由 `fold.test` 的 PTC 用例覆盖。摘要图片错误降级（预检、一次重试与 400 判定）由 `summarise.test` 的九条图片相关用例覆盖。

重启后复验（2026-12-18 14:00 后）：重启加载新插件的 web 会话里调用 `fold`，归档 `bf6f0339ad6` 把 PTC `read_image` 结果保存为带可读路径的 `[image webp 180x180 · sha256:563afdeb… · path "…"]`；用加载中的 `unfold` 取归档行号 3857 返回同一占位符，路径可直接 `read_image`（180×180）。另以全新独立 headless 实例重跑 M-25：7 条 → 1 条笔记，6,195 → 157 token，块 `b29d183274d`；笔记含图片列表（归档行号 169）与 `[图1]`，`unfold` 与续接正常；门禁复跑为 458/99/14，文档机检 0 ERROR。

修复三处一般发现后复验（2026-12-18 15:05 后，独立 headless + archive `_tmp/verify-live-fix`，最终版代码）：`read_image` 读 `icon-180.png` → `fold` 把第 1 轮 7 条折成 1 条笔记（6,185 → 129 token，块 `b5505180a92`）；图片列表显示 `工具 read_image 结果「icon-180.png」` 与 `[图1]`，归档行号 169；`unfold` 归档行号 169 取回占位符并用其中 path `read_image` 读回 180×180 webp；同会话续接正常，压缩事件顺序为 `compaction/start` → `compaction/summary` → 替换消息 → `compaction/end`。门禁：插件 463、内核 99、自检 14，文档机检 0 ERROR。
