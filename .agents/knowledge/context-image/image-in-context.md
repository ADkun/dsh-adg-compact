---
kind: knowledge
status: confirmed
topic: context-image
sources: "plugin/lib/fold.mjs（readSurface / flat / spanText / renderBlocks / ACTIVITY / isActivity、planNodes）；plugin/index.js（warmPrefix / replayMessage / summarise / summarize 的 cold 分支 / createSlimmer / allText / foldSpan 的 archive.put）；plugin/lib/instruction-diff.mjs（instructionChanges）；DSH 文档 docs/subsystems/compaction.zh.md、docs/subsystems/llm-streaming.zh.md、dsh-token-meter 的 route-pricing.ts / estimate.ts、dsh-compaction-image-offload README；2026-12-18 代码与已装 DSH 文档核对"
updated: 2026-12-18
---

**结论**：插件对上下文中的 `image` 块计价与摘要默认都带图，含图工具结果不削减；折叠已新增图片支持（归档保留附件 id/尺寸/可读路径，摘要引用落成编号链接与图片列表，图片/多模态失败剥图重试一次，见 image-fix-scope-decisions.md 与 docs/design-images.md）。

逐条事实：

- **计价与选段**：`readSurface` 用 `meter.measure(session)` 的 `tokens`（平台按路由视觉 token 计价，见 `route-pricing.ts` 的 `priceSurface`）与 `heuristicTokens`（只算图片引用的结构 JSON）；`plan` 用 `tokens` 选段，`shadowedTokenCount` 按 R3 用 `heuristicTokens`。无 meter 时的兜底 `estimate`/`flat` 只看 text 与 tool-call，图片块按 0 字符算：一条纯图片消息会被估成 1 token，`bytes` 为 0。
- **摘要请求**：暖折叠的 `warmPrefix` 原样复用会话消息前缀（含图片块，且经 `session.deriveEventMessage` 带上了 `image/offload` 投影），与主会话请求一致、能命中缓存；冷折叠的 `replayMessage` 只剥 `reasoning`，图片块默认原样发给摘要模型。现在插件在冷路发送前按 `inputModalities` 预检、遇明确图片/多模态错误（`UNSUPPORTED_CONTENT` / `IMAGE_OFFLOAD_REQUIRED` / 上游多模态 400）剥成占位符重试一次（设了 summaryModel 走冷形状，否则保持暖形状）；仍不接平台 `compaction/summary-error` 瀑布与 `image/offload` 接缝。
- **归档 / unfold / recall**：`spanDocument`（`spanText` 为其文本）把图片渲染成带 mediaType/尺寸/attachment id/可读 path 的占位符，file 块带名称/字节/path；没有路径退回 attachment id 或 unreadable。图片原件仍在 DSH 附件库；归档不复制字节。`unfold` / `recall` 可定位占位符，模型用 path 直接 `read_image`。
- **工具结果削减**：`createSlimmer` 在 `allText(content)` 为假时整条原样放行——只要结果里有一个非 text 块（`read_image`、截图、PTC 带图输出），不裁不 spill；图文混合结果因此不做瘦身。
- **指令文件 diff**：`instructionChanges` 要求消息所有块都是 `text`，否则整条消息原样放行，带图片的注入不会走 diff。
- **闲置判断**：`image/offload` 在 `ACTIVITY` 里，算工作痕迹；`isActivity` 对 `user/message` 先按 `source.kind` 排除 `dsh-rewind`，其余有非空文字块或任一非文字内容块（图片、文件等）即算活动——纯图片消息不再被跳过（2026-12-18 修复，见 image-fix-scope-decisions.md）。
## 折叠的影响面与找回途径（2026-12-18）

- **哪些图会被折进去**：`plan.rs` 的 `compute_inner` / `goal_index` 保护未结束轮的目标消息（默认 `protectMessages=0`，可配置保留最新 N 条消息），但同轮 goal 之后的工作（`after` 区间，例如长单轮里的截图结果）和已结束轮的旧消息都能进入 span；折叠后这些图片不再出现在模型请求里，只剩摘要笔记。
- **摘要看得到图，但不保证留住细节**：暖折叠前缀与冷折叠 span 都保留 `image` 块，适配器序列化时给模型附图片句柄（含附件 id 与可读路径）；但 `prompt.fold` 只要求保留约束、决策、状态与仍有效的路径，并略去可从磁盘或工具再读的东西，没有要求描述图片——视觉细节是否进笔记取决于摘要模型。
- **原件还在**：DSH 附件库 `<DSH_HOME>/attachments/v1/objects/<sha256-prefix>/<sha256>` 永不自动删除，会话日志保留含 `ImageAttachmentRef` 的原始事件；知道路径时 `read_image` 可重新读图（接受无扩展名图片文件，按 magic bytes 判型）。插件现已通过 `attachments.imageHostPath` + `fs.processPathFromHostPath` 把可读路径写进归档占位符与笔记图片列表（原归档占位符丢附件引用的 finding 已解决并删除）。
- **缓解**：调用 fold 时用 `focus` 写下必须保留的视觉事实；折叠前把图片路径与要点写进文件（折叠提醒本身也建议先保存重要工作）；调大 `protectMessages`；把折叠点放在阶段结束处；平台 `image/offload` 占位的只读路径同样不会进插件归档（`renderBlocks` 对 offloaded 图片仍输出 `[image]`）。