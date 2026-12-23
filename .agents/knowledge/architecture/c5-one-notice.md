---
kind: decision
status: confirmed
topic: architecture
sources: "2026-12-22 架构评审候选 c5「一条提示条：一个轮询器、一个行组件」；plugin/client.js 的 useRemotePoll / NoticeRow；plugin/test/client.test.mjs 的「every dock polls through the one poller, so the hidden-page guard has one home」「one NoticeRow is the only notice row, so the role, the live region and the I61 rule have one home」；2026-12-23 提交"
updated: 2026-12-23
---

**结论**：c5「一条提示条」已完整落地——五条 dock 的轮询收进 `plugin/client.js` 的 `useRemotePoll`，四份行标记（role/live、图标、×、I61 点身规则）收进同一个 `NoticeRow`；两处规则各只一处，结构用例各守一条。

## 轮询器
- 五条 dock：三条 1 秒（FoldNewsDock / SessionStatsDock / IdleWarningDock，`times: running ? Infinity : 2`）；两条 30 秒（HealthDock `times: Infinity`、`mountReadAlways: true`；KernelDock `times: gap || phase === 'failed' ? Infinity : 1`、`mountReadAlways: true`）。
- 唯一语义差（低，可接受）：30 秒 dock 原用 setInterval 固定拍、慢读可重叠；现读完后排下一拍（one read in flight，周期 = everyMs + 读耗时），与 1 秒 dock 同构。

## 行组件
- NoticeRow 拥有 role=status / aria-live / 数据属性 / 标题 / row.style 合并 / 着色图标 / 文案（可带标题与 textStyle）/ 中间件（chip、elapsed）/ 可选动作按钮 / ×；I61 规则是 `row = props.action ? {} : props.row || {}`——无动作按钮的行整条可点，有按钮的行只留两个出口。
- 四个调用方 HealthAlertView / FoldNewsView / KernelBannerView / IdleWarningDock 只传 view 数据，不再各写一份行标记。
- 测试：`"aria-live": "polite"` 全文件 1 处、`NoticeRow(` 5 处（1 定义 + 4 调用）。

## 来源
- 2026-12-22 架构评审报告 c5（%TEMP%\architecture-review-20261222-1832.html）
- plugin/client.js；plugin/test/client.test.mjs；2026-12-23 提交
