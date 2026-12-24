---
kind: knowledge
status: confirmed
topic: dsh-client-ui
sources: "client.test 的 no merged style clears a part of a border shorthand（2026-12-24 加）；真页面实测 2026-12-24（127.0.0.1:3080 插件配置页）：Ctrl+点选中 chip 后按 Esc，chip.style.cssText 里 border-color 整根消失、computed border-color 变 rgb(255,255,255)（原本 rgba(255,255,255,0.2)）；同页把内联 color 改成红再删 border-color，边框仍是白，所以不是 currentColor；headless Chrome 单独测试里浅色方案下清空 border-color 得 rgb(0,0,0)。代码在 plugin/client.js 的 s.chip / s.chipSel"
updated: 2026-12-24
---

**结论**：React 的内联样式经 CSSOM 落地：样式对象里先写 `border` 简写、再单独写 `borderColor`，等 `borderColor` 被撤掉时浏览器不会回到简写里的颜色，而是把颜色留空、回退到 UA 给 button 的默认边框色（暗色配色下是白色 rgb(255,255,255)，浅色下是黑色）。

细节：

- 机制：写 `border` 时浏览器把简写拆成四边长写，简写本身不再存在；随后 `borderColor` 覆盖 4 根颜色长写；React 撤掉 `borderColor` 时颜色长写被清空，`<button>` 落到 UA 的 ButtonBorder（跟着 color-scheme 走）。真页面上 `color` 被改成红色、边框仍白，所以不是 currentColor。
- 现象：名单 chip 的选中态用 `borderColor: var(--dsw-alias-state-business-primary)` 盖在 `border: 1px solid var(--dsw-alias-border-l4)` 上，Esc 取消选中后边框变白。
- 改法：底色写成三根长写（borderWidth / borderStyle / borderColor），选中只换 borderColor；或选中态改用 boxShadow 内描边，完全不碰 border。
- 同文件里凡是 `Object.assign({}, 基样式, 覆盖)` 的地方都吃同一条规则：覆盖设的长写也必须是基样式的键，否则覆盖消失时那根长写被清空。提示条与横幅原先靠 `n.root` 的 `border` 简写 + 覆盖里 `borderColor` / `borderLeftWidth` / `borderLeftColor`，已改成基样式写全长写（borderWidth / borderStyle / borderColor / borderLeftColor 等）。
- 机检兜底：`client.test` 的「no merged style clears a part of a border shorthand」扫 `plugin/client.js` 全部 `Object.assign({}, …)` 样式合并点，基样式用 border / background 简写而覆盖只设同族长写的会被点名（改前能抓到 s.chip + s.chipSel 那处与 n.root 三处）。
