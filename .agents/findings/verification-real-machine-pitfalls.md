---
kind: finding
status: open
topic: verification
sources:
  - 2026-12-19 adgtry 独立实例：session 190fa6a5 首折后读 client.js+index.js 再 fold，返回 "Error: the summariser returned nothing; the conversation was not changed"，日志零新事件（正确失败）
  - 2026-12-19 adgtry：profile 配 archive=_tmp/adgtry-archive 收不到本次块，本次折叠块（b95cb909e1f 等）实际落在 ~/.dsh/state/dsh-adg-compact/archive（默认 state 归档）
updated: 2026-12-19
---

**结论**：独立实机验证暴露两条过程坑——(1) 一次读超大文件后折叠，摘要在激进低配下可能返回空、折叠如实整次放弃（零写入），短会话验证宜读中小文件；(2) DSH 托管下折叠块实际写入默认 state 归档而非 profile 配的 archive，用 adgc get 验证块或核对 session_state 时要找对库。

- **P1 摘要空返回**：adgtry session 190fa6a5，先 fold 一次（块 b48e3316356）后，再 read plugin/client.js + plugin/index.js 并 fold#2 → "the summariser returned nothing; the conversation was not changed"；start 前后零事件、无孤儿块（R2/I14 正确）。改用两个小文件（cut-markers.mjs + fold-run.mjs）重试即成功（块 b4a7053f2c2）。判据：激进低配（minFoldTokens 200 / slim 300）+ 单步超大工具结果时复现。
- **P2 归档落点**：profile（adgtry）`config.archive` 指 `_tmp/adgtry-archive`，但 2026-12-19 本次折叠块只在 `~/.dsh/state/dsh-adg-compact/archive/sessions.sqlite` 命中、adgtry-archive 未更新。DSH 托管运行用 state 归档（与 R6 发行副本落 ~/.dsh/state 一致），据此定位块/核对状态别找错库。待定：是否需在 profile 侧澄清该配置对托管运行无效。
