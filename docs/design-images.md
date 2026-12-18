---
title: 图片与文件附件（归档与笔记）设计
owner: adg
status: current
last_reviewed: 2026-12-18
---

# 图片与文件附件（归档与笔记）

折叠不再把图片/文件只写成类型名：归档保留可复核的坐标，摘要模型按需引回，拿不到坐标也照常折。不变量与红线见 [design](design.md)，用例与真机判据见 [testing-guide-images](testing-guide-images.md)。

- 归档占位符：图片写成 `[image <type> <w>x<h> · <attachmentId> · path "<readable>"]`；拿不到可读路径写成 `[image <type> <w>x<h> · attachment <id> (no readable path)]`；没有附件引用写 `[image (unreadable)]`。文件块写成 `[file <name> (<bytes> B) · path "<readable>"]`，无路径退回名称与字节。路径由 `ctx.get('attachments').imageHostPath` / `fileHostPath` 经 `ctx.get('fs').processPathFromHostPath` 解析成模型可读路径；服务缺失或异常只退回无路径文案，不阻止折叠。附件字节不复制，原件仍留在 DSH 附件库。
- 摘要提示词（`crates/adgc-core/src/prompt.rs` 的 BODY）要求：图片仍是状态、决定或缺陷的证据时说明它证明了什么，并内联引用为 `[image: sha256:<id>]`（抄图旁 handle 或占位符里的 id）；只引用本段里的图，可重看的细节不写，没看到图不编内容。
- 笔记落地：解析摘要里的 `[image: <id>]` 标记，接受完整 attachment id 或至少 8 位的唯一前缀；未知/歧义标记删除并记日志。正文替换为 `[图N]` / `[image N]`，笔记附「图片（摘要引用）」列表：序号、归档行号、来源（用户消息 / 工具结果 / PTC 注入）、同消息文字开头（工具结果的 `<path>…</path>` 按出现顺序取文件名作为对应图片的开头；最多 40 字，超出加省略号，无文字写「无文字」）、可读 path（无路径退回 attachment id）。没有引用则列表不出现；未被引用的图片仍留在归档占位符里。
- 摘要失败降级：冷路构造前用 `llm.resolveModelInfo(...).inputModalities` 预检，不含 `image` 就直接把图片换成占位符；请求遇到明确图片/多模态错误（`UNSUPPORTED_CONTENT` / `IMAGE_OFFLOAD_REQUIRED`，或文案含 image/vision/image_url/multimodal 且 status 为 400/422、code 为 `INVALID_REQUEST`、文案含 unsupported/not support）只重试一次：暖路没设 `summaryModel` 保持暖形状 + 占位符重试，其余（设了 `summaryModel` 或本来就是冷路）走冷形状 + 占位符重试；非图片的 400（如只含 `content type`）不重试；全在写 `compaction/start` 之前（不触 R1/R2/I15）。
- PTC 模式：图片有两种到达路径——`run_code` 工具结果里的图片块（`tool/result`），或无法绑定到程序值/被 spill-policy 保留时 DSH 额外注入的 `user/message`（`source.kind = ptc-mode`）。冷路重放本就保留 `ptc-mode`（`CARRIED_USER_KINDS`），图片列表来源记「PTC 注入」而不是用户消息。
- 不做：不绑定平台 `image/offload` 接缝、不复制附件字节、不生成缩略图、不把图片渲染进笔记。
