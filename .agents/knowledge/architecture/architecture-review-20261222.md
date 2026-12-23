---
kind: knowledge
status: tentative
topic: architecture
sources: "2026-12-22 架构评审（/improve-codebase-architecture）：三个只读子代理勘察 plugin/index.js、plugin/client.js、plugin/lib 服务模块，主线程复核关键断言；报告落在 OS 临时目录 architecture-review-20261222-1832.html；历史对照 git 7dcfca4 与 79edee0"
updated: 2026-12-23
---

**结论**：2026-12-22 架构评审给出 8 个深化候选，首选「一道折叠门」（index.js 里五扇折叠门各拼一套 16 参数、三个互不知情的锁与三遍 reminder.reset）；79edee0 是对 0.30.1 的整批回滚（暖折叠缓存回归），c2「Remote 服务接缝」没碰折叠路径，可单独重做。

## 候选（按强度）
- Strong：c1 一道折叠门（index.js:975-991 / 1103 / 1061-1092 / 2629-2702 / 629-644 / 648/693/694 / 818）；c2 一个 state 槽存储（index.js:517-534 / 551-573 / 580-594 / 2499-2531 / 2539-2563）；c3 Remote 服务接缝（8 个服务模块 + index.js:358-545 的 7 个 onResult 闭包）；c4 客户端一个命名空间只写一次（client.js:22-203 / 3602-3636 / 3648-3678 / 3698-3737）；c5 一条提示条（client.js:2770-2790 / 3257-3278 / 3524-3538）。
- Worth exploring：c6 plan 的请求归 plan.mjs（index.js:1131-1139 对 2326-2331）；c7 会话日志读取成一道缝（skill-reinject / stash-reinject / idle-fold / fold 各抄一份 eventAt 扫描与 kindOf / SELF_KIND）；c8 健康清单的期望与探针合成一份（health.mjs:71 / 167 / 622-645）。

## 边界
- 不重提 fold.mjs 拆 barrel（7dcfca4 的 c3，79edee0 已回滚）。
- docs/roadmap.md「待决策」里「内核只产结构化事实、JS 渲染面向模型文本」未重开。
- 仓库没有 glossary.md，也没有 docs/adr/；命名概念若要沉淀需新建 glossary.md（用户选定候选后再做）。

## 实施状态（2026-12-23）
- 已落地 6/8：c1 一道折叠门（c553e32）、c2 一个 state 槽存储（2c7f3c8）、c4 客户端一个命名空间只写一次（b64de33）、c5 一条提示条（fcd1d0e + a5ec368）、c6 plan 请求归 plan.mjs（ae592e4）、c8 健康清单期望与探针合成一份（753f6ef）。
- 未开工 2/8：c3 Remote 服务接缝、c7 会话日志读取成一道缝。证据：plugin/lib 无 remote-service.mjs；plugin/index.js 仍有 7 处 onResult 包装；skill-reinject.mjs 与 stash-reinject.mjs 各有一份 kindOf / SELF_KIND，fold.mjs、idle-fold.mjs、compaction-engine.mjs、skill-reinject.mjs 各扫一份 eventAt。
