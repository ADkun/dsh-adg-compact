---
kind: decision
status: confirmed
topic: context-image
sources: "用户 2026-12-18 /grill-me 第 1 轮答复（Q1 B、Q2/Q3 是、Q5/Q6/Q9）与第 2 轮答复（Q10 甲、PTC 注入提示）；落地实现 plugin/lib/fold.mjs（imagePlaceholder/filePlaceholder/spanDocument/applyImageRefs/formatImageList、isActivity）、plugin/index.js（readablePath/spanDocument 接入/foldSpan/summarise）、crates/adgc-core/src/prompt.rs（BODY 图片规则）、plugin/test/fold.test.mjs、plugin/test/summarise.test.mjs、plugin/test/fold-e2e.test.mjs、docs/design-images.md、docs/testing-guide-images.md、docs/design-idle-fold.md；事实来源见 image-readable-path-resolution.md、image-in-context.md、ptc-image-injection.md"
updated: 2026-12-18
---

**结论**：图片方案定案并已落地（范围 B）：归档占位符带附件 id、尺寸与可读路径，笔记把摘要引用落成编号链接与图片列表（含归档行号与 path），冷摘要按 inputModalities 预检、图片/多模态错误只剥图重试一次；拿不到坐标照常折并标读不回，不钉住；平台 image/offload 接缝暂不做。

- Q1（范围）：取 B = A「找得回」+「摘要别因图失败」；C「接平台 image/offload 接缝」本轮不做，留待后续。
- Q2（占位符）：归档占位符带附件编号、类型、宽高、字节 + 可读路径（`attachments.imageHostPath(ref)` → `fs.processPathFromHostPath(host)`；宿主/服务缺失或路径解析不了时退回只有元数据）。不复制附件字节。
- Q3（不可恢复图片）：拿不到可恢复坐标（旧归档、宿主不给路径、未知媒体块）时照常折叠并在占位符里标注读不回；不采用 billion-context 式「钉住不折」。
- Q4 / Q7 / Q8（摘要选图 + 图片列表）：模型自治一一落地——折叠提示词（prompt.rs BODY）要求摘要模型在图片仍重要时说明它证明了什么，并用固定标记 `[image: sha256:<id>]` 内联引用（抄图旁 handle 或占位符里的 id；只引用本段里的图；可重读细节不写；没看到图不要编图内容，但可凭上下文/占位符引用）。插件解析标记，按 span 图片 id 匹配（完整 id 或唯一前缀 ≥8 位 hex；未知/歧义引用丢弃并记日志），有效标记在正文替换为 `[图1]`/`[image 1]`，并在笔记里加图片列表：序号 + 来源（用户消息 / 工具 <名> 结果 / PTC 注入）+ 同消息文字开头（≤40 字，超出加省略号，无文字写「无文字」）+ 归档行号 + path，不设数量上限；未被引用的图仍留在归档占位符里。
- Q9（标记格式与容错）：已定并落地——`[image: sha256:<id>]`，全 id 或唯一前缀 ≥8 hex 接受；未知标记删除并记日志；摘要不引用则笔记不出图片列表。
- Q10（列表直接写图片路径，甲）：已定——列表直接写折叠时解析好的可读路径（模型可直接 `read_image(path)`，不必先 unfold），同时写归档行号；无路径时退回 attachment id（`sha256:...`）与「无可读路径」。
- PTC：图片除 `run_code` 工具结果里的图片块外，还可能是 `user/message` 且 `source.kind = ptc-mode` 的注入（见 ptc-image-injection.md）；图片列表把后者来源记为「PTC 注入」，不冒充用户消息，冷路重放本就携带 `ptc-mode`。
- Q5（摘要带图失败后的重试）：取「按配置自动选」——设了 `summaryModel` 则改走冷形状 + 占位符重试一次；没设则原暖形状 + 占位符重试一次；冷形状失败同理换占位符再试一次；只对明确图片/多模态错误触发一次，全在 `compaction/start` 之前。费用事实：图片/多模态错误多为本地发送前拦截（0 token、不动缓存），只有上游 400 触网且通常不计费、不写缓存。
- Q6（占位符格式，已更新为带 id）：归档、摘要剥图共用同一套可扫文本：有路径 `[image png 1024x768 · sha256:<id> · path "…"]`；无路径 `[image png 1024x768 · attachment sha256:<id> (no readable path)]`；无附件 `[image (unreadable)]`；file 块 `[file <name> (<bytes> B) · path "…"]`（无路径退回名称与字节）。提示词要写清 id 是图旁/占位符里的 `sha256:<hex>`。
- 2026-12-18 修复三处一般发现（G1/G2/G3）：图片列表对 read_image 等工具结果的 `<path>…</path>` 取文件名（只改 snippet，不改归档行号/占位符/`[图N]`）；`isImageFailure` 去掉单凭 `content type` 与单独 `multimodal` 的兜底，文案在递归 visitor 中收集（嵌套 cause 也认），非图片 400 不重试，真实图片 400 仍重试一次；图片列表多图按 `<path>` 出现顺序逐图取名；`spanDocument` 注释写明依赖 planner 不拆 tool pair（测试 `a_boundary_never_splits_a_tool_call_from_its_result`）及 range 路的宿主配对检查。插件用例 463。
- 2026-12-18 修复 finding「纯图片用户消息不算闲置活动」：`isActivity` 对 `user/message` 改为有非空文字块或任一非文字内容块（图片/文件等）即算活动，`source.kind` 为 `dsh-rewind` 的 `user/message` 一律排除；中断轮里的纯图片用户消息不再被跳过。回归测试 `fold.test`「an image-only user message inside an interrupted turn is work」与边界用例「a file-only user message is work while blank text and rewind stay out」；插件用例 465。
- 落地状态（2026-12-18）：`fold.mjs` 有 `imagePlaceholder/filePlaceholder/spanDocument/applyImageRefs/formatImageList`；`index.js` 的 `apply(ctx)` 建 `readablePath('image'|'file')` 闭包并经 `foldDeps → runFold → foldSpan → spanDocument` 与 `summarise` 传递；`foldSpan` 解析摘要标记、把列表放进 note（summary 事件与替换消息一致），无路径/异常只退回无路径文案。冷路 `summarise` 发送前用 `llm.resolveModelInfo(...).inputModalities` 预检（不含 image 直接剥图）；收到明确图片/多模态错误仅重试一次（设了 summaryModel 改冷形状，否则暖形状/冷形状剥图重试），非图片错误与已预剥离请求不重试；全部在写 `compaction/start` 之前。用例：plugin 458、kernel 99、doc-claims/check-docs 过；真机 M-25 已由 Agent 验证通过（2026-12-18 重启后 web live 会话与独立 headless 复验：归档含 PTC 图占位符、unfold 可取回且路径可 read_image；headless 7 条→1 条、笔记含图片列表与 [图1]）；用户已验收（2026-12-18 回复「验证通过」）。
