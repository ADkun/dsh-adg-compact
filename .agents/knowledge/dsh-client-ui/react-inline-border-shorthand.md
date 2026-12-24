---
kind: knowledge
status: confirmed
topic: dsh-client-ui
sources: "真页面实测 2026-12-24（127.0.0.1:3080 的插件配置页）：Ctrl+点选中 chip 后按 Esc，chip.style.cssText 出现 border-top-style: ; border-top-width: 1px; …，computed border-color 变 rgb(255,255,255)（原本 rgba(255,255,255,0.2)）; plugin/client.js 的 s.chip 与 s.chipSel"
updated: 2026-12-24
---

**结论**：React 的内联样式经 CSSOM 落地：样式对象里先写 `border` 简写、再单独写 `borderColor`，等 `borderColor` 被撤掉时浏览器不会回到简写里的颜色，而是把颜色留空、回退成 currentColor（深色界面上就是白色）。

细节：

- 机制：写 `border` 时浏览器把简写拆成 12 根长写，简写本身不再存在；随后 `borderColor` 覆盖 4 根颜色长写；React 撤掉 `borderColor` 时把这 4 根清空，颜色回初始值 currentColor。
- 现象：名单 chip 的选中态用 `borderColor: var(--dsw-alias-state-business-primary)` 盖在 `border: 1px solid var(--dsw-alias-border-l4)` 上，Esc 取消选中后边框变白。
- 改法：底色写成三根长写（borderWidth / borderStyle / borderColor），选中只换 borderColor；或选中态改用 boxShadow 内描边，完全不碰 border。
- 同文件另两处 `Object.assign({}, n.root, n.alert, { borderColor: tint })`（提示条）目前安全：tint 恒在，不会被撤掉；哪天改成按状态去掉 tint 就会踩同一个坑。
