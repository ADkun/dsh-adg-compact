---
kind: knowledge
status: confirmed
topic: dsh-client-ui
sources: "2026-12-22 用户报告补回面板『页面下方多出一大段空白、弹窗跑到右下』；host 源码 C:/Users/adkun/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/ConversationRoot.module.css 的 .composerSeat 注释与规则（will-change: transform）；headless Chrome 实测 _tmp/portal-check/page.html（座位内 fixed → top 438 变 1070、pageGrew 417px；portal 到 body → top 438、pageGrew 0）"
updated: 2026-12-22
---

**结论**：DSH 的 composer 座位 `.composerSeat` 带 `will-change: transform`，因此它是 `position: fixed` 后代的 containing block。插件/扩展在 composer 里画的浮层必须用 `ReactDOM.createPortal` 挂到 `document.body`，否则 `fixed` 会变成相对座位的偏移：浮层跑到页面底部，还把整页撑高。

## 证据
- 规则：`ConversationRoot.module.css` 的 `.composerSeat { will-change: transform }`，注释原文写明『a transform hint … makes the seat the containing block for fixed-position descendants, so every fixed overlay inside the composer (tooltips, menus, panels) must portal to the document body』。
- 实测（headless Chrome，1400×900）：把一个 362×190 的 `position: fixed` 盒子放进同样带 `will-change: transform` 的座位里，按 `getBoundingClientRect` 算好的 top=438 落到了 1070，页面高度同时 +417px；同一盒子 append 到 `document.body` 后 top=438、页面高度不变。
- 同一个页面换成 `container-type: inline-size` 的祖宗并不复现——容器查询的 containment 与 `transform` 的 containing block 语义不是一回事，别拿 container-type 当替身测。

## 判断依据
- `position: fixed` 的 containing block 是视口，但任何 `transform`/`filter`/`will-change: transform` 的祖先都会把它改成自己。这是 CSS 规范行为，不是宿主 bug。
- 用 `absolute` 换不来安全：座位是 `overflow: visible` 的 sticky 盒子，`absolute` 一样以座位为基准、一样撑高页面。唯一稳的出口是 portal 到 body，这也正是宿主自己的约定。

## 边界
- 只看布局不谈 z-index：panel 到 body 后要自己保证层级压过座位（座位 z-index: 9）。
- 无 DOM 的环境（Node 单测）没有 body，portal 不可用，代码要留 `typeof document !== 'undefined' && document.body` 的退路。