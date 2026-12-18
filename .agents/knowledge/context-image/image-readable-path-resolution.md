---
kind: knowledge
status: confirmed
topic: context-image
sources: "已装 DSH 0.2.2-rc.5 源码：dsh-attachment/src/index.ts（AttachmentStore.imageHostPath/readImage）、dsh-fs/src/index.ts（processPathFromHostPath）、dsh-llm/src/content.ts（resolveImageAttachmentAccess）、dsh-fs-local/src/index.ts、dsh-fs-sandbox/src/index.ts、dsh-tool-fs/src/read-image.ts、dsh-attachment-local/src/store.ts；plugin/index.js（ctx.get 用法、foldDeps 构造）；2026-12-18 核对"
updated: 2026-12-18
---

**结论**：插件在折叠时能同步拿到图片的「模型可读路径」——`ctx.get('attachments').imageHostPath(ref)` 取宿主对象路径，再经 `ctx.get('fs').processPathFromHostPath(host)` 映射成执行环境路径；`read_image` 可读该无扩展名对象文件，沙箱只拦写不拦读。

- 映射与宿主一致：`resolveImageAttachmentAccess(attachments, mapHostPath, ref)` 就是这两步；宿主四处调用都传 `hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath)`（dsh-llm-deepseek / dsh-llm-pi-ai / dsh-spill-policy / dsh-tool-registry-ptc）。两方法同步；插件不必引入 `@deepseek-ai/dsh-llm`，内联 4 行即可。
- 不要自己拼附件路径：dsh-attachment-local 的对象路径是 `<DSH_HOME>/attachments/v1/objects/<sha256 前 2 位>/<sha256>`（取 attachmentId 去掉 `sha256:`），但 `resolveDshHome` 受 attachment-local 的 `dshHome` 配置影响，而插件自己的 `dshHome()` 不读它——以 `imageHostPath` 为准。
- `read_image` 接受无扩展名图片文件（按魔数嗅探），读路径不受工作区限制（sandbox 只管写）；前提是当前路由声明了 image 输入、attachments 已挂载。
- 已落地：`apply(ctx)` 的 `readablePath('image'|'file', ref)` 闭包（try/catch 兜住无效 ref，服务缺失返回 undefined）经 `foldDeps → runFold → foldSpan → spanDocument` 与 `summarise` 传入；image 用 `imageHostPath`，file 用 `fileHostPath`；不传时退回无路径文案，保持纯函数可测。
- 未证实：远程 execHost 下映射出的路径是否可读（宿主各处也一律走本地 ctx.fs）。