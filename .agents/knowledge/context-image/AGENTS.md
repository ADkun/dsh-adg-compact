# knowledge / context-image

5 条 · 2026-12-18 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | 两家热门 DSH 压缩插件对图片的共同路线是「摘要默认给模型看图，用占位符留存附件元数据，能恢复才折、不能恢复就不折」；对我们可复用的是归档占位符带附件元数据、摘要遇多模态失败剥图重试，以及接平台 image/offload 接口；默认只发占位符与改影子计价不可照抄。 | `compaction-plugins-image-handling.md` |
| confirmed | 图片方案定案并已落地（范围 B）：归档占位符带附件 id、尺寸与可读路径，笔记把摘要引用落成编号链接与图片列表（含归档行号与 path），冷摘要按 inputModalities 预检、图片/多模态错误只剥图重试一次；拿不到坐标照常折并标读不回，不钉住；平台 image/offload 接缝暂不做。 | `image-fix-scope-decisions.md` |
| confirmed | 插件对上下文中的 `image` 块计价与摘要默认都带图，含图工具结果不削减；折叠已新增图片支持（归档保留附件 id/尺寸/可读路径，摘要引用落成编号链接与图片列表，图片/多模态失败剥图重试一次，见 image-fix-scope-decisions.md 与 docs/design-images.md）。 | `image-in-context.md` |
| confirmed | 插件在折叠时能同步拿到图片的「模型可读路径」——`ctx.get('attachments').imageHostPath(ref)` 取宿主对象路径，再经 `ctx.get('fs').processPathFromHostPath(host)` 映射成执行环境路径；`read_image` 可读该无扩展名对象文件，沙箱只拦写不拦读。 | `image-readable-path-resolution.md` |
| confirmed | PTC 模式下图片有两种到达模型的形态——`run_code` 程序 `inspect`/返回的图片进入 `run_code` 的 `tool/result` 内容；无法绑定到程序值或被 spill-policy 保留时，DSH 额外注入一条 `source.kind = 'ptc-mode'` 的 `user/message` 携带图片块。 | `ptc-image-injection.md` |
