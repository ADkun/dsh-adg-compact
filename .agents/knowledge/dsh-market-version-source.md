---
kind: knowledge
status: confirmed
sources: "dsh-market 1.88.3 lib/catalogs.js + lib/sources.js; awesome-dsh-plugin scripts/probe-npm.mjs + scripts/build-site.mjs; registry.npmjs.org/dsh-adg-compact (2026-12-16)"
updated: 2026-12-16
---

dsh-market 插件卡片的 `version` 来自目录条目的 `npm` / `version` 字段，源头是 awesome-dsh-plugin 的 npm 探针：读仓库 `plugin/package.json` 的 `name`，到 npm registry 查同名包并核对 `repository` 回指本仓库，写 `data/npm-map.json`（`npm`、`version`、`publishedAt`、`enginesDsh`），build-site 再写进 `plugins.json`。

- 没有 npm 包时条目的 `npm: null`、`version: null`，卡面就不显示版本号；列表构建不从 `tarball` 解出版本（除非钉死 tag，而钉死会让 `release-updates.js` 的更新判定解不出）。
- 条目有 `npm` 后，dsh-market 的 `installTargetFor` 优先以 npm 名安装（`dsh plugin --profile web add dsh-adg-compact`）；`catalogReleaseSourceOf` 在 `entry.npm` 非空时返回 null，原 URL 更新判定让位，更新检查改看 registry 的 `latest`。
- 探针随 build-site 每晚 02:23 UTC 跑（schedule 会 PROBE_ALL 全量重探），也可以用 workflow_dispatch 的 `target_repo` 做单条刷新（要 maintainer 权限）。2026-12-16 的目录快照（2026.1215.35449）还是 `npm: null`，等下一轮。
