---
kind: knowledge
status: confirmed
topic: context-image
sources: "已装 DSH 0.2.2-rc.5 源码：dsh-tool-registry-ptc/src/ptc.ts（renderRunOutput、usesProgramImage、programImage、deferContext、spill-policy 的 additionalContexts）、dsh-tool-registry-ptc/src/program-images.ts、dsh-spill-policy/src/index.ts、dsh-session-format-v3-to-v4/src/sources.ts；plugin/index.js 的 CARRIED_USER_KINDS、plugin/lib/fold.mjs 的 imageOriginLabel；plugin/test/fold.test.mjs；2026-12-18 源码核对与本会话 read_image 实测（tool/ptc-dispatch content 类型 text,image）"
updated: 2026-12-18
---

**结论**：PTC 模式下图片有两种到达模型的形态——`run_code` 程序 `inspect`/返回的图片进入 `run_code` 的 `tool/result` 内容；无法绑定到程序值或被 spill-policy 保留时，DSH 额外注入一条 `source.kind = 'ptc-mode'` 的 `user/message` 携带图片块。
- 程序内 `read_image`/`cua` 属于 program-image 工具（`usesProgramImage`）：嵌套调用返回程序值 `PtcImage`；只有程序 `inspect` 或返回它时，`renderRunOutput` 才把图片块放进 `run_code` 结果（`tool/result`，消息里与日志文本按发生顺序排列）。实测只取 `read_image` 元数据不 `inspect` 图时，`tool/ptc-dispatch` 日志有 `text,image` 而 `run_code` 结果仍是 text。
- 另一条：非 program-image 工具的图片无法用 `substituteProgramImages` 绑成程序值（`unboundImages`）时，`ptc.ts` 用 `exec.deferContext(createUserMessage({ content: result.content, source: { kind: 'ptc-mode' } }))` 注入；spill-policy 在嵌套 dispatch 保留内容并移走图片时也追加同样 source 的 user message（`dsh-spill-policy/src/index.ts`）。旧日志来源名 `tools-code-mode`/`tools-ptc` 迁移为 `ptc-mode`。
- 插件处理：`CARRIED_USER_KINDS` 已包含 `ptc-mode`（冷路重放保留，注释明确是 PTC 步骤正在看的图）；`spanDocument` 从节点 `source` 记来源，图片列表 `imageOriginLabel` 把 `ptc-mode` 标为「PTC 注入」而非用户消息，文字开头片段取该消息的 text 块（没有则「无文字」）。`tool/result` 里的 `run_code` 图片仍归「工具 run_code 结果」。
