---
title: 增长提醒、软提醒与 delay 设计
owner: adg
status: current
last_reviewed: 2026-12-12
---

# 增长提醒、软提醒与 delay

三档提醒共用同一份增长基线（`GrowthState`）：两档硬提醒（半强制、强制）沿用原机制、只按新默认值缩放；交互式软提醒是独立新增的第三档，模型可用 `delay` 报进度、把下一次提醒推到当前大阶段的末尾。所有闸门经一个 reminder 模块在 JS 插件的 `agent/pre-step` 里裁决，字节与存储仍走 `adgc`。父文档见 [design](design.md)，用例见 [testing-guide](testing-guide.md) 的「触发时机」与「软提醒与延迟」。

## 模块边界与接口
提醒的触发、优先级、延迟与 GrowthState 的读写收在一个 module：`package/lib/reminder.mjs`。它对外只暴露三个意图，不暴露内部叶函数：
- `advance(session) → { text, form } | undefined`：这一步该注入的**唯一**一句（或没有）。`form` ∈ `notice`（硬提醒）｜`soft-notice`（软提醒），直接就是注入消息的 `source.form`。
- `delay(session, percent) → { recorded, percent, next_threshold?, detail }`：1–99% 重排下一次软提醒；100 回"直接 fold"、0 拒绝估值；其余不可排期情形各回一句（I51–I53）。
- `reset(session)`：任意折叠成功后重锚基线、清空软状态——`runFold` / 强制 / 冷折叠三条成功路径都只调它，这是 I51 的唯一收口。

依赖经注入解耦，模块不碰内核与宿主：`measure(session) → { tokens, window }`、`store`（`load(id)` / `save(id, text)`，之上才是内核 `state` 表）、实时 `cfg`、`log`。模型可见措辞仍只在 `package/lib/fold.mjs`（`renderGrowthNotice` / `renderSoftNotice` / `delayText` / `delayRefusal`）：本模块决定**何时说、用哪一档**，fold.mjs 决定**说什么**。`advance` 永不抛错——读/写失败只记日志，能算就发、算不了返 `undefined`。

## GrowthState（值对象）
- 属性：一个会话的增长基线（从多少 token 起算"增长了"），只服务提醒、不参与折叠决策。`tokens`（基线，绝对 token 数）、`noticeTokens`（上一次硬提醒时的 token）、`notices`（已硬提醒次数）、`window`（记录时的窗口大小）；软提醒子状态 `soft = { count, next, lastGrown, p, fired, muted }`（已软提醒次数、下一次软阈值＝绝对 grown（空则用首阈值）、上次 delay 时的 grown、上次 delay 的百分比、当前档是否已发过、是否已被硬提醒压制）。
- 存放：归档库 `session_state` 表，`session_hash` 主键（与块同一个 `session_key`）、`growth_json`（上列字段的 JSON，含 `soft`）、`updated_at`；与 `meta` / `sessions` / `blocks` 同库。
- 读写时机：`agent/pre-step` 里一个会话首次出现时读一次（`WeakMap` 命中即跳过）；初值、每次发提醒、每次 `delay`、每种折叠（模型主动 / 强制 / 冷折 / 引擎）成功后各写一次。写失败只记日志，绝不阻断折叠或这一步。
- 不变量：
  - I29 增长量恒为"当前 token − 基线"，不得因进程重启或插件重载而归零：基线先查 `session_state`，查不到才以当前 token 初始化并落库；`WeakMap` 只是热缓存，不是真相源。
  - I30 增长只沿同一会话跨重启延续，不跨分叉继承：本平台创建用户分支时不向插件暴露父会话标识，分叉与子代理会话首步都以自身当前 token 起算，绝不假装继承了父增长。当前 token 低于已存基线（如上下文被裁剪）、或窗口已变（换模型）时，一律以当前 token 重锚，绝不报负增长。
  - I31 两条兜底判据不看增长基线：强制折叠看绝对占用 `tokens / window ≥ forceFoldAt`，冷折叠看日志静默时长；即便重启丢了内存缓存，二者也照常生效。

平台事实（决定 I30 这条边界）：用户「创建分支会话」（`dsh-api-session-controller` 的 fork）写入的 header 只有 `isSeeded: true` 与可选的 `cwd` / `agentPreset`，**不含** `parentSession`；只有子代理会话（`dsh-subagent`）会写 `parentSession` + `origin: 'subagent'`。因此无法据 `session.header` 实现分叉继承；是否用「父事件前缀指纹 / 最后一张 checkpoint 的 `compactionId` 反查」补上，见 [roadmap](roadmap.md) 的「分叉继承父会话的增长量」。

## 两档硬提醒（半强制 / 强制）
- 阈值：`threshold = min(window × growthRatio, growthCeiling)`（默认 50% 与 500k；`window` 未知时取上限）。`grown ≥ threshold` 发半强制提醒；此后每再涨 `step`（默认 `threshold / 4`，`noticeStep > 0` 时取 `min(noticeStep, threshold)`）发一次更明确的强制提醒——一档比一档直白，但都不说"收工"（措辞红线见 [design](design.md) 的 R7）。
- 绝对兜底：`tokens / window ≥ forceFoldAt`（默认 0.8）时不经模型、直接强制折叠一次；失败只记日志、不拦这一步。

## 软提醒与 delay（第三档，可交互）
- 首阈值：`softFirst = max(minFoldTokens, min(window × softGrowthRatio, softGrowthCeiling))`（默认 10% 与 100k，下限为最小可折叠量 8k）。软提醒不看半强制阈值、也不检查可折性——它只问一句"大阶段是否结束"。
- 重排：`delay(percent)` 在 `percent ∈ 1..99` 时把下一次软阈值设为 `next = grown × 100 / percent` 并持久化（`grown` 取调用当时的"当前 token − 基线"）；`percent = 100` 不重排、回"已完成请直接 fold"；`percent = 0` 不重排、回"让给 1–100 估值"（避免除零）。
- 不变量：
  - I51 一次性与重排：软提醒在其档位触发后即静默（`soft.fired`），直到 `delay` 重排（`fired` 归零、`next` 设为外推值）或任意折叠重置基线（`soft` 随新的 `GrowthState` 一起清空）；绝不每步重复刷屏。
  - I52 硬提醒优先：同一 step 内半强制/强制一旦触发，软提醒被压制（`soft.muted`）并静默至下次折叠；三档一次只出一条消息，绝不并列。`delay` 在 `muted` 期间只回"硬提醒已触发，直接 fold"，不再排期。占用达到 `forceFoldAt`（默认 0.8）以上时软提醒一律静默（强制折叠接管，含触发但折不成的情形）；`softEnabled` 关闭时 `delay` 不排期、只回"软提醒已关，阶段结束就 fold"。
  - I53 外推下一次阈值：`next = grown × 100 / percent` 恒 ≥ 当前 `grown`（`percent ≤ 100`），故不会把提醒排到过去；`next` 一律以绝对 `grown` 记录，重启、换窗口后仍按"距基线的增长"比较，不按绝对 token。
