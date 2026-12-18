---
kind: decision
status: confirmed
topic: architecture
sources:
  - 2026-12-19 本轮施工：node --test 484 通过 / 0 失败；cargo test --release 99 通过 / 0 失败（2+87+10）；adgc selftest 14 通过；check-doc-claims（plugin 484/kernel 99/selftest 14）与 check-docs 均 0 ERROR
  - 新增 plugin/lib/remote-service.mjs、plugin/lib/cut-markers.mjs、plugin/lib/fold-run.mjs、plugin/lib/fold-surface.mjs、plugin/lib/fold-transcript.mjs、plugin/lib/fold-wording.mjs；新增用例 plugin/test/cut-markers.test.mjs、plugin/test/fold-run.test.mjs
  - c4：fold.mjs 新增 DELAY_REFUSAL 共享常量、reminder.mjs 改用符号；c1：零上下文子代理对抗评审结论「无阻断无严重、行为逐字等价、可合入」，全量连跑多次 484/0
  - c3：fold.mjs（909 行）拆成 fold-surface/fold-transcript/fold-wording 三模块，fold.mjs 变约 18 行 barrel 再导出 25 个符号，消费方零改动；拆分后 node 484/0 复绿
  - 2026-12-19 实机验证：独立 adgtry headless 实例（每次全新进程，加载磁盘重构代码）验折叠 M-1 / 合并 M-12 / 工具 budget-recall-unfold / 图片 M-25；本会话 web 宿主（link 开发树）给出真实软提醒与 delay 回执（M-19 支）
  - 2026-12-19 重启宿主后 web 会话 GUI 复核：magpie 目标用户视角验插件设置页全分区 + /hotfold 与 /coldfold 指令菜单 + 底栏读数，全通过；node --test 复跑 484/0 通过
updated: 2026-12-19
---

**结论**：架构深化已落地五处「零行为变更」的纯重构——六 Remote 服务收敛到 defineRemoteService、切割描述符抽成受单测的 cut-markers.mjs、提醒拒绝原因建模为共享冻结常量 DELAY_REFUSAL、FoldRun 四事件括号抽成受测的 appendFourEvents、fold.mjs 按 surface/transcript/wording 拆成三模块（barrel 再导出）；并在真实 adgtry 独立实例上完成折叠/取回/合并/图片/复开的实机验证。仅 c6 no-prose 留作后续。

- **不变量**：用户红线——纯重构，不改/不废已有功能、不引入错误，全套测试保持全绿。
- **已完成 c2 服务接缝**：六个 service 原本各手写约 40 行 typertRemote + 原型描述符 + register 样板；抽到 defineRemoteService 一份，各文件只剩 class 加一次调用，净删约 110 行。导出名与签名不变，index.js 未改。
- **已完成 c5 切割描述符**：renderCutMarkers/structuredClause/cutClause 从入口 index.js 抽成纯模块 cut-markers.mjs，新增 12 条单测覆盖 L/B/C/I/S × 已暂存/skip/无块；输出逐字一致。
- **已完成 c4 提醒拒绝词汇**：reminder.mjs 原先用 11 个裸字面量调 fold.delayRefusal（后者按同名字面量 case 分派、不匹配静默落 default）；现收敛为 fold.mjs 导出的冻结常量 DELAY_REFUSAL，生产端与 case 共用符号，值逐字不变。
- **已完成 c1 FoldRun 括号**：foldSpan 中就地写死的四事件括号（compaction/start → summary → user/message(surfaceOp:replace) → end，含 I15「start 后失败补 error-end」「end 写失败只记日志不抛」）抽成 plugin/lib/fold-run.mjs 的 appendFourEvents；新增 plugin/test/fold-run.test.mjs 7 条（顺序 / start 失败零写入 / 两处失败补全字段 error-end / end 失败只记日志 / 双重失败仍抛原错 / 字段缺省）。其余计划-摘要-归档-收尾留在 foldSpan 原位（不搬闭包，避免无谓风险）。
- **已完成 c3 拆分**：plugin/lib/fold.mjs（909 行、25 导出）按职责拆为 fold-surface.mjs（readSurface/turnState/planTail/idleMinutes/planNodes/planPayload，约 405 行）、fold-transcript.mjs（span*/image*/file*，约 264 行）、fold-wording.mjs（render*/delay*/detectLanguage/newCompactionId/renderIdlePreheat，约 244 行）；fold.mjs 改为约 18 行 barrel，原样再导出 25 个公开符号，index/reminder/plan/测试零改动。唯一跨组耦合 safeJson 由 surface 导出、transcript 导入。按行区间脚本逐字搬迁（非手抄），拆后 full suite 484/0 复绿。
- **对外 API 说明（复审澄清）**：行为零变更；对外仅比 HEAD 多 1 个命名导出 `DELAY_REFUSAL`（c4 为 reminder 与 fold 共用符号所需的纯加法，无消费方破坏）。故「零行为变更」成立，但严格说是 API 上的一次**新增**（HEAD 24 → 现 25 导出），而非「零 API 变化」——交付口径以此为准。
- **c2 加固（复审记录）**：defineRemoteService 的 catch 内日志前加 `typeof log === 'function'` 判断（旧实现 log 缺失时会抛 TypeError）；生产所有调用点都传 log，无可观察行为差异，纯加固。
- **为什么分这几刀**：零回归下先做可机器验证的机械切片；c1 触及核心契约（R1/I13–I17），已用零上下文子代理对抗评审把关（无阻断/无严重）。
- **验证线**：node 484 / cargo 99 / selftest 14 全绿；check-doc-claims（plugin 484/kernel 99/selftest 14）、check-docs 0 ERROR；用例数 465→477→483→484 一路同步（AGENTS.md 与 testing-guide）。

## 实机验证（2026-12-19 · 独立 adgtry headless 实例，加载重构后磁盘代码）

每次 headless 都是全新进程，加载磁盘上重构后的模块，故为重构代码的真证据（本会话 web 宿主启动时载入内存模块、不重载磁盘改动，仅作行为等价佐证）。过程件与原始日志在 `_tmp/real-verify/`（不入库）。

| 项 | 结果 | 判据（数字来自真机） |
| --- | --- | --- |
| M-1 折叠+复开 | 通过 | read 三份拆分源码后 fold：9 messages，6,095→419 token，块 b48e3316356；日志四事件相邻有序 start(seq34)→summary(35)→user/message replace(36, sourceEventSeqs[35,9,…])→end(37)；--session-id 复开答 RESUMED |
| M-2 热路命中 | 通过 | 折叠/续接 usage.cacheReadTokens 24,064 / 14,336 / 23,808 > 0 |
| 工具 budget/recall/unfold | 通过 | budget tokens 23,997(2%)；recall 10 命中并给块+行；unfold 块 b48e3316356 取前 15 行返回真实转写 |
| M-12 并笔记+复开 | 通过 | 第二次 fold：24 messages（turns 1–4）8,317→773，块 b4a7053f2c2；新笔记头列 turns+摘要时间，合并句「merged 1 earlier note … blocks b48e3316356」；unfold 子块仍取原文；复开答 RESUMED2 |
| M-19 软提醒+delay | 通过（本会话实况） | 收到真实软提醒「Soft reminder 1 … 101,133 tokens … 146,055 (14%)」；delay(60)→recorded true，next_threshold 172,163 |
| M-25 含图折叠 | 通过 | read_image icon-180.png 后 fold：块 b95cb909e1f，7,134→215；归档占位符「[image webp 180x180 · sha256:563afdeb… · path "…attachments…"]」；笔记含 [图1]+图片列表（归档行号由 unfold 可定位 · 工具 read_image 结果「icon-180.png」· 可读 path） |

- **覆盖与边界**：以上均为服务端 lib 路径（c1/c3/c4/c5 改的正是这些）在真机的实证；c2 六服务在真机写入 session_state/session_stats/session_idle（本会话新跑库计 262 / 194 / 3 行）。client.js 未被任何重构改动，M-13/17/18/22/23/24 等 GUI 判据不受影响。**2026-12-19 重启宿主后已在 web 会话内完成 GUI 复核（magpie 目标用户视角）**：插件设置页各分区（更新与内核 / 折叠 / 工具结果减重 / 闲置折叠 / 摘要用模型双选择器 / 存放位置 / 高级 / 包含的组件·运行中 / 来源信息）均正常渲染与绑定、值合理；聊天输入区底栏读数正常；指令菜单含 /hotfold 与 /coldfold；内核 v0.30.0 存在，内核提示条按 R26 不出现（正确）。两条过程坑见 findings/verification-real-machine-pitfalls.md。
- **后续**：仅 c6 no-prose（文档，先消融 + 真机护栏验证）待办。
