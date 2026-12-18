---
kind: knowledge
status: confirmed
topic: context-image
sources: "GitHub 仓库与源码（2026-12-18 浅克隆）：billion-context master @ dc40c7d2（src/image-note.ts imagePlaceholdersForSummary、src/image-restore.ts、src/decompress-shared.ts resolveImageRestore、src/stream.ts、kernel/src/protected.ts hasUnrecoverableMediaPayload、kernel/src/media-refs.ts、src/agent/dsh-compaction-disable.ts）；dsh-compaction-weave main @ 082ebaac v0.8.23（lib/meter.js formatStrippedImagePlaceholder、lib/summary.js supportsImage/attemptStripImages、lib/image-budget.js inspectMessagesImages、lib/attachments.js preserveAttachments、lib/history.js、lib/tools.js history_read、lib/engine/span-commit.js、lib/engine.js）；完整报告 _tmp/research-compaction-image/report.md；本机已装 DSH 0.2.2-rc.5 源码（dsh-compaction-basic region.ts recover / compaction/summary-error、dsh-compaction-image-offload、dsh-llm LlmError/inputModalities）"
updated: 2026-12-18
---

**结论**：两家热门 DSH 压缩插件对图片的共同路线是「摘要默认给模型看图，用占位符留存附件元数据，能恢复才折、不能恢复就不折」；对我们可复用的是归档占位符带附件元数据、摘要遇多模态失败剥图重试，以及接平台 image/offload 接口；默认只发占位符与改影子计价不可照抄。

## 竞品做法（2026-12-18 核对源码）

- **billion-context**（通用上下文压缩代理，DSH 上禁用 compaction-basic 自己接管；master @ dc40c7d2，约 9.5k★ / npm ~340 万/月）：摘要输入不发像素，改发带消息引用的占位符（`imagePlaceholdersForSummary` → `[image: png 1024x768 · m00042]`），折叠后追加 `[folded images: … — decompress({ imageRef }) restores pixels]`；内联 base64 图片落盘 `<state>/retrieve/img/<session>/`，靠 `decompress({imageRef})` 还原文件。DSH 这类不透明 `{type:'image',attachment}`（无 base64、无可重取句柄）被判不可恢复，整条消息钉住不折（`hasUnrecoverableMediaPayload`）；有持久句柄的 URL/file id 可折并把句柄写进摘要。另有出站缩图 + `acp_read_original_image` 工具；图片按像素/字节自计价。
- **dsh-compaction-weave**（DSH 原生压缩引擎；main @ 082ebaac / v0.8.23，约 149★ / npm 1.85 万/月）：摘要默认原样带图（暖前缀保缓存）；仅在模型 `supportsImage === false`、图片超预算（>10MB / ≥16 张 / ≥20 张且长边 >2000px，`inspectMessagesImages`）或遇到 `UNSUPPORTED_CONTENT` / `IMAGE_OFFLOAD_REQUIRED` / 多模态 400 时剥成带完整元数据的占位符（`formatStrippedImagePlaceholder`：attachmentId、mediaType、尺寸、字节、seq）并重试一次。归档保存完整 blocks 并把附件字节复制到自己的 `attachments/<sha256>.blob` 并校验摘要；`history_read` 默认只给元数据、显式 `rawBase64` 才给 base64。可见图片按 16MiB/24 张/保留 6 张滞回走平台 `image/offload`，回退只 mask `tool/result`，明文禁止对 `user/message` 做 `surfaceOp: replace`；`IMAGE_OFFLOAD_REQUIRED` 可自行 offload 重试 ≤2 次后再剥离重试，并在 `compaction/summary-error` 放行给平台 image-offload。
- **其他扫描**（npm `dsh compaction` 18 个包）：主流是「摘要原样带图 + 平台 image/offload 兜底」；`dsh-better-compact` 可选把摘要渲染成灰度 PNG（默认关）；`dsh-compaction-vcc`/`instant` 把图片渲染成 `[image]` 标签且无恢复路径；`dsh-compaction-tower` 用路由真实计价（与本仓库 R3 相反）。

## 可复用判断（未实施，待用户决定）

- **必须 / 低成本**：
  1. `plugin/lib/fold.mjs` 的 `renderBlocks` 给图片占位符带上附件元数据（`attachment.attachmentId`/`mediaType`/`width`/`height`/`bytes`，可选 name）；`file` 块同类处理（`[file]` 也丢了引用）。让 `unfold`/`recall` 给出可辨识的恢复坐标，并更新 `fold.test` 等断言。
  2. `plugin/index.js` 的 `summarise`：摘要调用遇到图片/多模态错误（`UNSUPPORTED_CONTENT` / `IMAGE_OFFLOAD_REQUIRED` / upstream multimodal 400）时把图片块替换为元数据占位符重试一次；暖折叠只在失败后降级（默认路径必须原样保缓存）。重试发生在 `compaction/start` 之前，不触 R1/R2/I15。
  3. 冷折叠路径（无暖前缀）用 `llm.resolveModelInfo(provider, model).inputModalities` 预检：不含 `image` 就直接用占位符构造摘要请求；暖路径不做此改写。
- **值得 / 中等成本**：
  4. 摘要失败时先走平台 `compaction/summary-error` 瀑布（本机已装 DSH 有该事件，平台 `dsh-compaction-image-offload` 监听它写 `image/offload` 事件），让平台原生图片省略机制接管后重试，再考虑本地剥离；不改规范 `value`（R4/R11），不自行 `surfaceOp: replace` 用户消息。
  5. 折叠笔记尾追加「本段含 N 张图，归档里的 [image …] 行带附件 id/路径」，让后续读者知道有图且可循迹；注意别让「笔记更小」判定因几十 token 误伤小折叠。
- **不值得 / 不做**：
  - 默认只发占位符（billion-context 式）——破坏 `warmPrefix` 前缀缓存复用与 `/hotfold` 收益；只在冷路径或失败降级时用。
  - 出站缩图 / 新增原图取回工具——超出折叠插件职责与五工具红线。
  - 像 dsh-compaction-tower 那样把影子计价改成路由真实价——违背 R3（一张图差近 950 token）。
  - 把附件字节复制进自家归档（weave 式）——DSH 附件库 `<DSH_HOME>/attachments/v1/objects/...` 永不自动删除且有 `ImageAttachmentRef`，只需保留引用，不必重复存储；大工程后置。
  - 摘要渲染成 PNG（dsh-better-compact）——不可 recall/不可展开、每轮付视觉 token。