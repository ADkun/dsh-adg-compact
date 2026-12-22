---
kind: knowledge
status: confirmed
topic: dsh-client-ui
sources: "plugin/client.js 的三条 1 秒 dock（FoldNewsDock / SessionStatsDock / IdleWarningDock）与两条 30 秒 dock（HealthDock / KernelDock）；plugin/test/client.test.mjs 的「a hidden page skips the poll in every dock, and resumes once the page is shown」与「the two thirty-second docks skip their poll while the page is hidden too」；2026-12-23 提交 8beee38 与 9b7ba13"
updated: 2026-12-23
---

**结论**：客户端轮询在页面隐藏时跳过，守卫有两种形态——**自恢复轮询**（tick 末尾无条件重新排期）在 tick 开头无条件跳过即可；**靠首读建定时器的 dock** 只能跳周期拍，挂载首读必须照跑，否则隐藏页加载会让它永远不建定时器、永不出现。

## 两种形态
- 自恢复（三条 1 秒 dock：折叠状态条、台账、闲置警告条）：`tick()` 开头 `if (document.visibilityState === 'hidden') { schedule(); return; }`。跳过这一拍不丢状态，下一拍再看，不补查。
- 首读建定时器（HealthDock 30 秒 `snapshot()`、KernelDock 30 秒 `status()`）：`ask(fromPoll)`，只有 `fromPoll === true`（`setInterval` 那一拍）判隐藏；挂载的 `ask(false)` 照跑。健康条靠首读决定这一行有没有话说；内核条靠首读发现 gap 才 `setInterval`（`if (!gap && phase !== 'failed') return`），首读被跳掉就永远没有定时器。

## 怎么判断属于哪种
看轮询的启动条件是否依赖第一次回答：无条件 `setInterval` 的可以一律跳过；把 `setInterval` 放在「第一次回答之后」的分支里（或 effect 的依赖里有由首读写入的状态）的，只能跳周期拍。

## 验证方式
假时钟 harness 里把 `document.visibilityState` 设成 `'hidden'` 再 `render`，断言 `latest` 计数不变、改回 `'visible'` 后下一拍 +1；首读建定时器那种先断言挂载后计数 ≥1 再比增量（内核条在 gap 建立后 effect 会重跑，挂载阶段可能读两次，别断言恰好 1）。
