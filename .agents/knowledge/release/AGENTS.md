# knowledge / release

5 条 · 2026-12-28 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | 发版前先 `git fetch origin` 并看远端 tag（`git ls-remote --tags origin` 或 `git tag --sort=-v:refname`），版本号取远端已发布最高 +1；撞号时不重打同名 tag，rebase 到 `origin/main` 后把本次版本改成下一个号并重写 CHANGELOG 节。 | `concurrent-release-collision.md` |
| confirmed | 刚发布的版本会先在 pnpm 的 `minimumReleaseAge` 保护窗口里；新 profile 不带版本地 `dsh plugin add dsh-adg-compact` 仍解析到上一个稳定版。这不是发布失败，也不能拿它判 npm 没有新版本。 | `dsh-minimum-release-age.md` |
| confirmed | dsh-adg-compact 从 0.25.3 起发 npm 包：包名 `dsh-adg-compact`，首个版本 0.25.3（2026-12-16 由本机已登录的 npm 账号 adkun 发布）。这是 dsh-market 卡片显示版本号的前置条件。 | `npm-publish.md` |
| confirmed | rc 只活在「按 Tag 精确取」这条路上 —— 「检查更新」看不见它，内核下载却看得见，**前提是那个 Tag 底下真有 Release**。 | `release-channels-and-rc.md` |
| confirmed | 跑 `node scripts/verify-release.mjs <版本>` 前撤掉仓库为 cargo 设的 `TMP`／`TEMP`（它们指进 `_tmp/cctemp`，脚本拒绝在工作区内的下载临时目录），用 `env -u TMP -u TEMP node scripts/verify-release.mjs <版本>`，与跑内核用例时的要求正好相反。 | `verify-release-needs-system-temp.md` |
