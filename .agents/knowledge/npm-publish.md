---
kind: decision
status: confirmed
sources: "npm registry dsh-adg-compact (2026-12-16); docs/releasing.md; .github/workflows/release.yml"
updated: 2026-12-16
---

dsh-adg-compact 从 0.25.3 起发 npm 包：包名 `dsh-adg-compact`，首个版本 0.25.3（2026-12-16 由本机已登录的 npm 账号 adkun 发布）。这是 dsh-market 卡片显示版本号的前置条件。

- 发布内容：`npm pack ./plugin`（先 `cp LICENSE plugin/LICENSE`；25 个文件、158,878 字节、shasum `dc9fe02e…`，与 Release 的 `dsh-adg-compact-0.25.3.tgz` 同字节）；`dist-tags.latest` = 0.25.3。
- 后续每次发版由 `.github/workflows/release.yml` 的 publish job 在打包后 `npm publish dist/dsh-adg-compact-<version>.tgz`（正式版 `latest`，带 `-` 的预发布 `--tag next`），需仓库 secret `NPM_TOKEN`；重跑先 `npm view` 判断已在则跳过。
- 首次发布时 npm 先回 202 并挂了一个 `0.0.0-stage` 占位版本，约 5 分钟后 0.25.3 才成为 latest（`time['0.25.3']` 17:04:25Z，PUT 17:59:13Z）；别拿第一次 `npm view` 的 404／占位当失败。
