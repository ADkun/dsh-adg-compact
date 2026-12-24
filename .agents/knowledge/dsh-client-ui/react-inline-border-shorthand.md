---
kind: knowledge
status: confirmed
topic: dsh-client-ui
sources: "真页面实测 2026-12-24（127.0.0.1:3080 插件配置页）：Ctrl+点选中 chip 后按 Esc，chip.style.cssText 里 border-color 整根消失、computed border-color 变 rgb(255,255,255)（原本 rgba(255,255,255,0.2)）；同页把内联 color 改成红再删 border-color，边框仍是白，所以不是 currentColor；headless Chrome 单独测试里浅色方案下清空 border-color 得 rgb(0,0,0)。代码在 plugin/client.js 的 s.chip / s.chipSel"
updated: 2026-12-24
---

**结论**：React 的内联样式经 CSSOM 落地：样式对象里先写 `border` 简写、再单独写 `borderColor`，等 `borderColor` 被撤掉时浏览器不会回到简写里的颜色，而是把颜色留空、回退到 UA 给 button 的默认边框色（暗色配色下是白色 rgb(255,255,255)，浅色下是黑色）。

细节：

- 机制：写 `border` 时浏览器把简写拆成四边长写，简写本身不再存在；随后 `borderColor` 覆盖 4 根颜色长写；React 撤掉 `borderColor` 时颜色长写被清空，`<button>` 落到 UA 的 ButtonBorder（跟着 color-scheme 走）。真页面上 `color` 被改成红色、边框仍白，所以不是 currentColor。
- 现象：名单 chip 的选中态用 `borderColor: var(--dsw-alias-state-business-primary)` 盖在 `border: 1px solid var(--dsw-alias-border-l4)` 上，Esc 取消选中后边框变白。
- 改法：底色写成三根长写（borderWidth / borderStyle / borderColor），选中只换 borderColor；或选中态改用 boxShadow 内描边，完全不碰 border。
- 同文件另有四处同形组合：`Object.assign({}, n.root, n.alert, { borderColor: tint })`（提示条两处）与 `borderLeftColor: tint` / `borderLeftColor: 常量`（横幅两处）。tint 都是恒存在的字符串，React 每次都重新写入颜色长写，不会出现「撤掉长写」，目前安全；哪天改成按状态去掉 tint 就会踩同一个坑。
