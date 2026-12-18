---
kind: finding
status: open
topic: context-image
sources: "plugin/lib/fold.mjs 的 ACTIVITY / isActivity；调用点 idleMinutes 的 interrupted 分支；2026-12-18 代码核对"
updated: 2026-12-18
---

**结论**：`isActivity` 对 `user/message` 要求至少一个非空 `text` 块，因此纯图片用户消息（无文字）不被算作闲置活动；`idleMinutes` 在上一轮中断时回溯最后活动时刻会跳过它，可能把静默时长测得偏长，让冷折叠比应有得更早触发（或从「上一刻还在干活」误判为很久没动）。

位置与证据：`plugin/lib/fold.mjs` 的 `isActivity`（`content.some(block => block.type === 'text' && ...trim() !== '')`）；调用点 `idleMinutes` 的 interrupted 分支（只认 `isActivity` 为真的上一事件）。排除 rewind 空消息已有单独的 `source.kind` 判断（`dsh-rewind`），所以按图片块也算活动不会误收 rewind 占位消息。