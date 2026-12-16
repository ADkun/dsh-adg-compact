---
kind: knowledge
status: confirmed
sources: "dsh-market 1.88.3 lib/catalogs.js + lib/sources.js（读 https://awesome-dsh-plugin.com/plugins.json）；awesome-dsh-plugin scripts/probe-npm.mjs + .github/workflows/build-site.yml；线上 plugins.json 与 registry.npmjs.org/dsh-adg-compact（2026-12-16 01:24）"
updated: 2026-12-16
topic: dsh-market
---

dsh-market 插件卡片的 `version` 来自目录条目的 `npm` / `version` 字段，源头是 awesome-dsh-plugin 的 npm 探针：读仓库 `plugin/package.json` 的 `name`，到 npm registry 查同名包并核对 `repository` 回指本仓库，写 `data/npm-map.json`（`npm`、`version`、`publishedAt`、`enginesDsh`），build-site 再写进 `plugins.json`。

- 没有 npm 包时条目的 `npm: null`、`version: null`，卡面就不显示版本号；列表构建不从 `tarball` 解出版本（除非钉死 tag，而钉死会让 `release-updates.js` 的更新判定解不出）。
- 条目有 `npm` 后，dsh-market 的 `installTargetFor` 优先以 npm 名安装（`dsh plugin --profile web add dsh-adg-compact`）；`catalogReleaseSourceOf` 在 `entry.npm` 非空时返回 null，原 URL 更新判定让位，更新检查改看 registry 的 `latest`。
- 目录只由 build-site 这一条流水线产出：cron `23 2 * * *` UTC 的定时跑是唯一会 `PROBE_ALL` 全量重探、并把目录与更新说明发到 npm 的运行；push 触发的构建只探本 push 改动过的条目，所以「YAML 没改」不会带出新版本号。
- 2026-12-16 01:24 实测：线上 `plugins.json`（15,714 条）本插件条目仍是 `npm: null`、`version: null`；同时按探针逻辑手跑链路（raw `HEAD/plugin/package.json` → `dsh-adg-compact` → registry `latest` 0.25.3 → `repository.url` 含 `adkun/dsh-adg-compact` → linked true）全部通过，`publishedAt` 2026-12-15T17:04:25Z，`enginesDsh` 正常。也就是说只差 build-site 那一跑，下一轮定时跑（02:23 UTC）后卡面才有 0.25.3。
- 想提前刷新得用 workflow_dispatch 的 `target_repo`（maintainer 权限）。本账号 ADkun 在该仓库是 pull-only（`permissions.push: false`），dispatch 不了，只能等定时跑。
