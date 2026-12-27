---
kind: finding
status: open
topic: release
sources:
  - scripts/verify-dsh-host.mjs（run 函数与第 92 行 npm install 调用）
  - 2026-12-27 v0.45.0 发版预检实跑复现：node scripts/verify-dsh-host.mjs --dsh 0.4.0-alpha.2 报 FAIL spawnSync npm.cmd EINVAL
updated: 2026-12-27
---

**结论**：`scripts/verify-dsh-host.mjs` 的 `run()` 没有把调用方传入的 `options.shell` 透传给 `spawnSync`，导致 Windows 上 `--dsh <version>` 模式在下载安装宿主那一步直接 `spawnSync npm.cmd EINVAL` 失败。

- 证据：第 92 行调用 `run(npm, [...], { shell: true, ... })`，其中 `npm` 在 win32 是 `npm.cmd`；但 `run()` 内构造 `spawnSync` 选项时只列了 `cwd / env / encoding / stdio / timeout / windowsHide`，漏了 `shell`，于是 `npm.cmd` 被无 shell 直接 spawn，触发 Node 在 Windows 的 EINVAL 拒绝。
- 影响与绕过：`--dsh-root <已安装 dsh 路径>` 参数会跳过 npm install 步骤，不走这一支；v0.45.0 发版验收因此改用了 bash 在系统临时目录手动建 `DSH_HOME` 跑通 M-1。修复只需在 `run()` 选项里补一行 `shell: Boolean(options.shell)`（补后需真机重跑一次该脚本确认）。
