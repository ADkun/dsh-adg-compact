---
kind: finding
status: resolved
sources: "dsh-market catalog-served 快照 2026.1215.35449（dsh-market 1.88.3 lib/catalogs.js）; docs/releasing.md 2026-12-14 版"
updated: 2026-12-16
topic: dsh-market
---

dsh-market 的 dsh-adg-compact 条目 `npm: null`、`version: null`，卡片不显示版本号。根因是没有 npm 包：列表构建只从 npm 或钉死 tag 的 tarball 取版本，而 docs/releasing.md 原文写「插件不发 npm 包」。

已处置（2026-12-16）：`dsh-adg-compact@0.25.3` 发布到 npm，docs/releasing.md 与 release 工作流改写为 npm 发布流程。待办：awesome-dsh-plugin 下一轮 nightly probe 把 `npm: dsh-adg-compact`、`version: 0.25.3` 写进 plugins.json 后复核。