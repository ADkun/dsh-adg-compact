---
kind: decision
status: confirmed
sources: "npm registry dsh-adg-compact；npmjs.com 包设置（Trusted Publisher 已建，2026-12-16）；docs/npm 受信发布文档；.github/workflows/release.yml；docs/releasing.md"
updated: 2026-12-16
topic: release
---

dsh-adg-compact 从 0.25.3 起发 npm 包：包名 `dsh-adg-compact`，首个版本 0.25.3（2026-12-16 由本机已登录的 npm 账号 adkun 发布）。这是 dsh-market 卡片显示版本号的前置条件。

- 发布内容：`npm pack ./plugin`（先 `cp LICENSE plugin/LICENSE`；25 个文件、158,878 字节、shasum `dc9fe02e…`，与 Release 的 `dsh-adg-compact-0.25.3.tgz` 同字节）；`dist-tags.latest` = 0.25.3。
- 后续每次发版由 `.github/workflows/release.yml` 的 publish job 在打包后 `npm publish "./dist/dsh-adg-compact-<version>.tgz"`（正式版 `latest`，带 `-` 的预发布 `--tag next`；**路径必须带 `./`**，不带的话 npm 把 `dist/x.tgz` 读成 GitHub 短名 `user/repo` 去 `git ls-remote`，v0.25.4-rc.1 就这么红过一次）；重跑先 `npm view` 判断已在则跳过。
- 凭据走 **npm 受信发布者（OIDC）**，不存密钥：包设置里已建 GitHub Actions 连接 = `ADkun` / `dsh-adg-compact` / `release.yml`，勾了允许 `npm publish`（`npm dist-tag` 没勾）。workflow 的 publish job 因此要 `id-token: write`，并升到 node 24（受信发布要 npm ≥ 11.5.1）。改 workflow 文件名就得同步改 npm 那一项。
- 该账号已开两步验证：只有 WebAuthn 安全密钥一种方式，已登记「Windows Hello (release box)」；恢复码在用户密码管理器里（只显示一次）。后果：账号/包设置的改动要过一次 Hello，本地手动 `npm publish` 也走同一把密钥（CLI 支持 WebAuthn，但要在浏览器里确认），所以发布统一交给 CI 更省事。
- 首次发布时 npm 先回 202 并挂了一个 `0.0.0-stage` 占位版本，约 5 分钟后 0.25.3 才成为 latest（`time['0.25.3']` 17:04:25Z）；别拿第一次 `npm view` 的 404／占位当失败。
- 2026-12-16 复核：`npm view` 报 `latest=0.25.3`、`dist.unpackedSize` 510,501、`repository.directory=plugin`、`engines.dsh` 与本地一致。
- 受信发布已真跑一次：`v0.25.4-rc.2`（2026-12-16，无运行时代码变化的预发布）。OIDC 换票通过，npm 打出 `Signed provenance statement` 与 sigstore 透明日志条目，`next` = 0.25.4-rc.2、`latest` 仍 0.25.3；`dist.shasum` `9d5e08b2…` 与挂在 Release 的那份 tgz 的 sha1 逐位相同（25 个文件、158,918 字节、解包 510,552）。
- 0.26.0 正式版（2026-12-16）：`latest` = 0.26.0，`next` 仍 0.25.4-rc.2；27 个文件、解包 561,474 字节、shasum `66bf7af6…`（与 Release 的 `dsh-adg-compact-0.26.0.tgz` sha1 逐位相同），`repository.url` 回指本仓库。发布后裸名安装受 pnpm `minimumReleaseAge` 影响，见 [dsh-minimum-release-age](../dsh-minimum-release-age.md)。
- 读侧有延迟：写入口 `curl 'https://registry.npmjs.org/dsh-adg-compact?write=true'` 在 18:17:54Z 已有 0.25.4-rc.2，普通读副本几分钟后才出现，其间 `npm view` 一直 E404——别拿第一眼 404 判失败，也别因此重发。
