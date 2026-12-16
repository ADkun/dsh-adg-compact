---
kind: knowledge
status: confirmed
sources: "plugin/lib/update.mjs 的 fetchRelease / checkUpdate / downloadCore；plugin/lib/net.mjs 的 extractZipEntry；.github/workflows/release.yml 的 publish job；GitHub REST（/releases/latest 只返回非预发布、非草稿；/releases/tags/<tag> 精确取）；registry.npmjs.org 的版本端点；2026-12-16 本机实测"
updated: 2026-12-16
topic: release
---

一句话：rc 只活在「按 Tag 精确取」这条路上 —— 「检查更新」看不见它，内核下载却看得见，**前提是那个 Tag 底下真有 Release**。

## 两条路，两个端点

- 检查更新：`fetchRelease()` 不给版本 → `GET /releases/latest`。GitHub 这个端点只回最新的非预发布、非草稿 → 只有正式版。发行侧配合着：`release.yml` 对带连字符的 tag 一律 `--prerelease`，注释写明不占 latest。
- 取具体版本：`fetchRelease({ version })` → `GET /releases/tags/v<version>`，任意 Tag 都行，rc 也在内。`downloadCore`（内核）与 `installUpdate`（插件 tgz）都走这条。

## rc 的内核能下，因为版本不走 latest

`downloadCore` 的第一步是 `currentVersion(packageDir)`——读插件**自己的** `package.json`，不是问 GitHub 谁最新。所以 npm 装的是 0.25.4-rc.2，它就去要 `v0.25.4-rc.2` 和资产 `adgc-0.25.4-rc.2-<triple>.zip`。插件与内核永远同版本，结构上不会错配。zip 内层目录带版本号也不碍事：`extractZipEntry` 同时比整名与 basename。

2026-12-16 本机实测（node 直接调用插件自己的函数，落 `_tmp/`）：tag `v0.25.4-rc.2` → prerelease=true、draft=false；资产 `adgc-0.25.4-rc.2-x86_64-pc-windows-msvc.zip` 1,517,819 字节，sha256 `ba87bfd0…` 与 GitHub 给的 digest 逐位相同（校验通过）；取出 `adgc.exe` 3,096,576 字节，跑 `--version` 自报 `adgc 0.25.4-rc.2`。

在 rc 上点「更新插件」也不会被降级：`checkUpdate` 拿正式版 0.25.3 与 0.25.4-rc.2 比，semver 里正式版高于同号预发布 → `hasUpdate=false` → `installUpdate` 直接原样返回，不动文件。

## 唯一的下不到，是「有包没 Release」

npm 上有没有包、GitHub 上有没有 Release，是两件独立的事（2026-12-16 起发版次序改成**先建 Release、再发 npm**：反着的次序一失败就留下这种版本，理由与机检在 [releasing](../../../docs/releasing.md)）。Tag 在但 Release 没建成时，`downloadCore` 报 `no-release`：「release vX is not published yet」，提示条只会说装不上。反之 rc.1 是反方向的例子——那次在 npm publish 就红了（`dist/x.tgz` 少了 `./`），所以既没包也没 Release，今天两个端点上都是 404，不构成孤儿。

## 看 UI 时的两个坑

- GitHub 侧栏的 Releases 只挂「最新正式版」，所以侧栏看不到 rc；进 `/releases` 页，第一条就是 `v0.25.4-rc.2`，带 Pre-release 徽章。Tag 页与 Release 是两个视图，不是一回事。
- 「有 Tag」不等于「有 Release」，判断能不能下要看 Release 那条 job 绿没绿，别看 Tag。
