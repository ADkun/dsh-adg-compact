---
kind: knowledge
status: confirmed
topic: dsh-client-ui
sources: "plugin/client.js 的 useRemotePoll（五条 dock：FoldNewsDock / SessionStatsDock / IdleWarningDock 1 秒，HealthDock / KernelDock 30 秒）；plugin/test/client.test.mjs 的「a hidden page skips the poll in every dock, and resumes once the page is shown」「the two thirty-second docks skip their poll while the page is hidden too」「every dock polls through the one poller, so the hidden-page guard has one home」；2026-12-23 提交 8beee38、9b7ba13 与收成 useRemotePoll 的提交"
updated: 2026-12-23
---

**结论**：客户端轮询在页面隐藏时跳过，守卫有两种形态——自恢复轮询可以在 tick 开头无条件跳过；靠挂载首读决定有没有话说的 dock 只能跳周期拍，挂载首读必须照跑。2026-12-23 起五条 dock 的轮询都走同一个 `useRemotePoll`（用 `mountReadAlways` 区分两种形态），守卫只此一处。

## 两种形态（都在 useRemotePoll 里）
- 自恢复（三条 1 秒 dock：折叠状态条、台账、闲置警告条）：`times: running ? Infinity : 2`（`times` 是这一轮的总读次，结束补一拍），不设 `mountReadAlways`——挂载首读就是第一拍，隐藏页也跳过。跳过这一拍不丢状态，下一拍再看，不补查。
- 首读建定时器（HealthDock 30 秒 `snapshot()`、KernelDock 30 秒 `status()`）：`mountReadAlways: true`；挂载首读照跑。健康条靠首读决定这一行有没有话说；内核条靠首读发现 gap 才继续（`times: gap || phase === 'failed' ? Infinity : 1`），首读被跳掉就永远没有定时器。

## 怎么判断属于哪种
看轮询的启动条件是否依赖第一次回答：不依赖的可以一律跳过；把定时器放在「第一次回答之后」的分支里（或 effect 的依赖里有由首读写入的状态）的，只能跳周期拍。

## 验证方式
假时钟 harness 里把 `document.visibilityState` 设成 `'hidden'` 再 `render`，断言 `latest` 计数不变、改回 `'visible'` 后下一拍 +1；首读建定时器那种先断言挂载后计数 ≥1 再比增量（内核条在 gap 建立后 effect 会重跑，挂载阶段可能读两次，别断言恰好 1）。结构用例「every dock polls through the one poller, so the hidden-page guard has one home」数 `visibilityState === "hidden"` 全文件只 1 次（在 useRemotePoll）、`useRemotePoll({` 5 次。
