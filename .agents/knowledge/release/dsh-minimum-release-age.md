---
kind: knowledge
status: confirmed
sources: "dsh-plugin-manager/src/types.ts（installed bundle version 的注释：pnpm 的 minimumReleaseAge 会让它比最新 Release 旧）；2026-12-16 本机干净 profile 实测：relcheck026 / relcheck026b 裸名 add 落 0.25.3，relcheck026c @0.26.0 与 relcheck026d 稳定名 URL 落 0.26.0"
updated: 2026-12-16
topic: release
---

刚发布的版本会先在 pnpm 的 `minimumReleaseAge` 保护窗口里；新 profile 不带版本地 `dsh plugin add dsh-adg-compact` 仍解析到上一个稳定版。这不是发布失败，也不能拿它判 npm 没有新版本。

- 2026-12-16 v0.26.0 发布后两次新 profile 实测：裸名 `add dsh-adg-compact` 的 dependency 写成 `^0.25.3`、安装版本 0.25.3；`add dsh-adg-compact@0.26.0` 与 `add https://github.com/ADkun/dsh-adg-compact/releases/latest/download/dsh-adg-compact.tgz` 都装到 0.26.0，`--dump-config` 正常、无需 `allowBuilds`。
- pnpm 会把被选中的版本写进 profile 的 `minimumReleaseAgeExclude`（0.25.3 或 0.26.0），所以输出里那句 exclusion 不是“装了旧版”的唯一证据，装完要看 `node_modules/dsh-adg-compact/package.json` 的 `version`。
- 判断发布是否成功：先看 npm `dist-tags.latest` 与 Release 资产；新用户验收用精确版本或稳定名 URL，普通裸名等保护窗口过去后再核一次。
- 关联：`dsh-plugin-manager/src/types.ts` 的注释明确 `version` “can make it older than the newest release”；这是 DSH 的供应链保护，不是本插件可绕过的发布问题。
