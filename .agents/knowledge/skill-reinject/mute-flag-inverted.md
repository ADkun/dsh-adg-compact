---
kind: knowledge
status: confirmed
topic: skill-reinject
sources: "2026-12-22 用户实测『点已勾选项没反应』；plugin/client.js 的 toggleRow 旧实现把 event.target.checked 直接当 muted 传；plugin/test/client.test.mjs 旧断言写的 ['sess-1','grill-me',false] 与 ['',true] 正是反的；真浏览器复现（_tmp/pv/page.html，真 react 18 + 真 DOM）"
updated: 2026-12-22
---

**结论**：面板的勾选框表达的是「仍在补回」，store 的字段是 `muted`，两者相反。旧代码把 `checked` 原样传进 `mute(sessionId, name, muted)`，于是「取消勾选」发的是 `muted:false`——对一个本来没屏蔽的名字解除屏蔽，store 没有变化，回答的 plan 还是同一行，界面看起来就是点了没反应。改成 `muted = !checked`。

## 证据
- 症状：只发生在「已勾选项」上；勾一个未屏蔽的行反而是对的（`checked:true → muted:true` 恰巧成立），所以第一轮手测没抓到。
- 复现：真 react 18 + 真 DOM 里点一下已勾选行，旧代码发出 `['a','poteto-mode',false]`，plan 回到 `already`，`checked` 仍是 true；改后发出 `true`，行的 state 变 `blocked`、`checked` 变 false，再点回来又是 `already`。
- 单测为什么没拦住：旧用例断言 `['sess-1','grill-me', false]`（取消勾选）与 `['sess-1','grill-me', true]`（重新勾选）——把 bug 写成了期望值。断言的价值取决于它是从需求推出来的，还是从实现抄下来的。

## 判断依据
- 两个概念各有一个名字：UI 的 `checked`＝「还在补回」，域的 `muted`＝「屏蔽」。跨这条边界必须显式取反，并在代码里写清，否则下一个读代码的人还会再翻一次。
- 这类「布尔反向」无法靠类型系统发现（都是 boolean），只能靠一条从用户动作出发的用例：**取消勾选 → 该行变成『已屏蔽』**，断言的是界面上看得见的结果，不是传参值。

## 边界
- 无屏蔽时 `set()` 会因为「没有变化」直接返回 true，所以错误的方向永远是静默的——这也是它看起来像控件坏了而不是报错的原因。