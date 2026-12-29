---
kind: finding
status: confirmed
topic: slim
sources: "plugin/index.js 的 slimRunCode / runCodeLogs（0.49.2）、plugin/test/plugin.test.mjs；@deepseek-ai/dsh-tool-registry-ptc@0.4.1-alpha.1 src/ptc.ts 的 renderRunOutput 与 logs 抽取；本会话 session-6ccbfa2f… 的 seq 760 tool/result（49,930 字符，无 [unfold 把手）；2026-12-30 临时 DSH_HOME 0.4.1-alpha.1 真机；0.4.0-alpha.2 同名包逐字节对比"
updated: 2026-12-30
---

**结论**：PTC 的 `run_code` 结果文本是 `logs` 各 text 块以 `join('')` 首尾相接（每个 console.log 条目自带尾换行，宿主 renderRunOutput 不再补分隔符），而 `slimRunCode` 用 `logs.join('\n')` 做 `contentText.startsWith(joined)` 的哨兵 → 永远对不上 → 静默 return null：`tools/post-execute` 不报错，run_code 结果一个字节也不减重。0.4.0-alpha.2 就有；0.4.1-alpha.1 把 Web/桌面/sdk-preset/headless 默认改成 PTC 后，它成了默认路径上的沉默失效。同族第二处：`runCodeLogs` 还要求 `content.length === 1`，而宿主把 details（sandbox 提示 / outputTruncated 说明）另起一个 text 块附在 logs 后，命中这些路径也直接跳过。

## 证据

- `@deepseek-ai/dsh-tool-registry-ptc` 0.4.1-alpha.1 的 `renderRunOutput`：`remaining.push(block.text)` 后 `appendText(remaining.join(''))`（join('')，不是 '\n'）；`logs` 来自 `result.output.flatMap(block => block.type === 'text' ? [block.text] : [])`。
- `dsh-ptc-runtime-node` 的 console.log 条目自带 '\n'（bootstrap.ts `logs.push(pending.join(' ') + '\n')`），所以模型看到的文本 `logs.join('')` 本身可读，不存在应插入的分隔符。
- 实测（本会话 session-6ccbfa2f… seq 760）：run_code 的 tool/result 49,930 字符，无 `[unfold` 把手（`slimThresholdTokens` 默认 8192）。用同一数据跑 mount 后的 slim：content=`logs.join('\n')` 时 cut=true，content=`logs.join('')` 时 changed=false（修复前）。
- 0.4.0-alpha.2 的 dsh-tool-registry-ptc / dsh-ptc-runtime-node 与 0.4.1-alpha.1 相同：缺陷不是这次升级引入，是这次升级把它推到默认路径。

## 修复（0.49.2 开发树，2026-12-30）

- `slimRunCode`：`joined` 取 `logs.join('')`（仍兼容旧夹具的 `logs.join('\n')`），重建时按命中的分隔符 join；details 块（`sandbox.enforcement === 'partial'` / `sandbox.denied` / `outputTruncated` / ephemeral notice）在 logs 之后、不带前导 \n，也照旧原样保留。
- `runCodeLogs`：`content.length === 1` → 允许 ≥1 个全 text 块；`slim` 的 `contentText` 改用 `content.map(b => b.text).join('')`。
- 新增两条回归用例（680 通过，原 678）：host 帧（`logs.join('')`）触发裁剪、details 块原样保留。
- 文档：`docs/design-slimming.md` 的 PTC 节、`docs/testing-guide-slimming.md` T-S22 同步。
