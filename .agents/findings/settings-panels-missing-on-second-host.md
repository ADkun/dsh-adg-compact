---
kind: finding
status: open
sources:
  - 2026-12-18 实测：`dsh web --no-open --port 3099`（同一 DSH_HOME、插件为 `link:` 到本仓库）里打开 dsh-adg-compact 的设置页，页面有「更新与内核」卡与配置表单，但「健康检查」卡与清理面板都不在——`document.body.innerText` 里 `健康检查` / `清理` 均为 false，等 3 秒复看仍 false
  - 2026-12-18 实测：`plugin/client.js` 的 `settings.section` 注册是 `inject: () => ({ cfg, ctx, updateRemote, cleanupRemote: cleanupHandle, healthRemote: healthHandle, findings })`，两个 handle 为 undefined 时 SettingsPage 直接不画那两块（它里面那两处三元）
  - 2026-12-18 实测：该主机的 `_tmp/verify-ui/host.log` 里没有 health / cleanup 相关报错行
updated: 2026-12-18
topic: verification
---

**结论**：真机上打开设置页只看到「更新与内核」与配置表单，`adgcHealth` / `adgcCleanup` 两个客户端命名空间没解析到，健康检查卡与清理面板整块不画；这与「输入框上方那条健康窄条只在 adgcHealth.snapshot() 有值时才出现」是同一个根，两边会一起哑。

- **证据**：`settings.section` 的 inject 里两个 handle 已接线，组件也按它们有无来画（`props.cleanupRemote ? h(CleanupCard…) : null`、`props.healthRemote ? h(HealthCard…) : null`），所以缺的是浏览器侧拿到的命名空间，不是组件。
- **未定**：这台第二主机与用户主机的差别没查明（同一 DSH_HOME、同一 link 插件；`adgcUpdate` 反而正常解析，能看到插件 0.28.0 与内核 0.28.0）。用户主机（3080）不许拿来做实验，所以没在那台上复核。
- **影响**：用户没法从 GUI 跑一次完整健康检查，也看不到清理入口；R30 的「设置区打开就跑完整检查」在这条链路上落空。
- **下一步**：先确认宿主对 `ctx.provide` 的命名空间是否要求同一个进程内的模型，再决定是插件侧改接线方式还是报告的。与本轮「点条身即关」的改动无关（未动 settings 注册）。