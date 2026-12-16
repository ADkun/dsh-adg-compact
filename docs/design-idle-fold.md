---
title: 闲置折叠（IdleFold）与缓存失效警告
owner: adg
status: current
last_reviewed: 2026-12-16
---

# 闲置折叠（IdleFold）

会话静默以后有两种折叠时机：缓存还没过期时，趁热前缀还在，请主会话模型自己折（闲置预热折叠）；缓存已经过期时，换便宜模型冷折一次（闲置唤醒冷折叠）。两者共用同一个「闲置时间」，一个会话同一时刻只能选一种；默认全关。只有**预热折叠自己那一次请求**的 usage 才能判定缓存是否真的命中，命中率明显低于它本该有的样子时，会话上方出现一条警告。

父文档见 [design](design.md) 的 R32，用例见 [testing-guide-idle-fold](testing-guide-idle-fold.md)，真机判据见 [testing-guide](testing-guide.md) 的 M-24。

## 配置（设置页「闲置折叠」组）

| 键 | 形状 | 默认 | 说明 |
| --- | --- | --- | --- |
| `idleFoldMode` | `choice`：`off` / `warm` / `cold`，**固定按这个顺序** | `off` | `off`＝关；`warm`＝闲置预热折叠；`cold`＝闲置唤醒冷折叠。三者互斥。 |
| `idleFoldAfterMinutes` | 整数，最小 1，**无默认** | 空 | 两种模式共用的闲置时间（分钟）。选了非 `off` 的模式就必须填，空着保存被拒（`idleFoldMinutesRequired`）。内部以 0 代表未设，表单显示空。 |
| `idleFoldIncludeSubagents` | bool | `false` | 只对 `warm` 有效：默认不预热子代理会话；勾上后也预热。子代理只按 `session.header.origin === 'subagent'` 判（不能看 `parentSession`：side / rewind 也有它）。 |
| `summaryModel` / `summaryEffort` | 原样 | 空 | **只用于冷折叠**（含热路走不通时的回退），与预热无关；文案已改「只用于冷折叠」。 |

- 旧的 `coldCompactAfterMinutes` 不再出现在表单里，只留作迁移读取：`> 0` 读作 `idleFoldMode: 'cold'` 加上该分钟数；显式的 `idleFoldMode` 优先。旧键仍在 schema 里（不报 unknown config key）。
- 选 `warm` 时的组内警告：**必须设成你确定上游 TTL 还没过期的时间，最好略短于 TTL，让折叠赶在缓存过期之前发生。**
- 选 `cold` 时的组内警告：**必须设成你确定上游 TTL 已经过期的时间，不能设得过短。**
- 选 `off` 时没有警告。旧文案「避免过早触发折叠」已删。

## IdleFold 调度（`plugin/lib/idle-fold.mjs`）

每个会话一份内存状态：`timer`（在臂的定时器）、`dueAt`、`endedAt`、`pendingPreheatId`（待确认的那条消息 id）、`preheatTurn`、`attempt`。调度器只观察 `session/event` 的轮回边界；`agent/pre-step` 的 claimed 消息 id 才确认预热轮。它不发模型调用，不写日志事件。

- **起算点**：上一轮 `turn/end` 的 `event.time`。不是最后事件时间（唤醒记账、装载时间戳不算），也不在回合进行中计时。
- **`turn/start`**：取消该会话的定时器。除预热轮外的任何 `turn/start` 都会清掉旧计时；该轮 `turn/end` 再按新的 `endedAt` 重新计时。
- **到点**（`warm` 且 `enabled` 且通过子代理门）：先做**无模型**的粗筛——`currentTokens(session) < minFoldTokens` 就静默作废，只记日志。粗筛过了才 `agent.followup(message)`。
- **预热轮**：下一条 `turn/start` 之后，`agent/pre-step` 的 claimed 消息只有这条 `pendingPreheatId` 时，才标为 `preheatTurn`（不看 turn 序号）。预热轮自己的 `turn/end` **不重臂**。这轮没调 `fold`、折被拒或抛错时只记日志，**不重试**。
- **每段闲置只触发一次**：到点（不论发没发、没得折）该段耗尽；只有一个新的非预热 `turn/start` 之后的 `turn/end` 才开下一段。
- **重载**：定时器全丢，日志还在。启动时 `reconcile` 对每个 live idle 会话读日志的最后 `turn/end`：未到点按剩余时间重排，已过点**逾期作废**（不补）。
- **消息**：唯一一条英文合成 `user` 消息，`source = { kind: 'dsh-adg-compact', form: 'idle-preheat' }`，写进会话并可见；正文只有一句 `call the fold tool once now with a focus you choose, and do nothing else.`（`renderIdlePreheat`，不带闲置分钟/缓存前缀）。它走 `agent.followup` 开一轮，之后主会话模型自己调 `fold`、自己写 focus、走默认热路；**不是**插件直接调 `foldSpan`（那样 focus 为空）。

### 不变量

- **IdleFold·I1**：`idleFoldMode` 是唯一闸门——`off` 不臂任何计时；`warm` 只走预热，绝不触发 `cold` 的唤醒冷折叠；`cold` 仍走原来的 `agent/pre-step` step 1 路径（`idleMinutes` ≥ `idleFoldAfterMinutes` → `foldSpan(cold:true)`，用 `summaryModel`）。三值互斥。
- **IdleFold·I2**：计时锚只能是上一轮 `turn/end`；运行中不计时；一段闲置至多一次 `followup`；预热轮不重臂，非预热轮的下一个 `turn/end` 才开新段。
- **IdleFold·I3**：到点先 `currentTokens < minFoldTokens` 的轻量判定；不达标静默作废，不发消息。到点后无论没得折、模型没调 fold、折叠失败，都不重试。
- **IdleFold·I4**：预热轮的唯一入口是 `agent.followup`；唯一效果是那条 `idle-preheat` 英文合成 user 消息；不新增折叠实现、不写新事件类型，仍走 `foldSpan`。
- **IdleFold·I5**：`idleFoldAfterMinutes` 选非 `off` 时必填（最小 1）；旧 `coldCompactAfterMinutes > 0` 读作 cold + 该分钟；显式 mode 优先。
- **IdleFold·I8**：预热轮里 `fold` 成功返回（`folded` 或 `deferred`）就调 `ToolRunContext.concludeTurn()` 硬停（`concludesTurn`）：该步 `step/end` 后直接 `turn/end reason=completed`，不再发下一次模型请求；普通 fold 不设该位。`fold` 抛错（`ToolExecutionFailure` 带不了 `concludesTurn`）后，下一次 `agent/pre-step` 返回 `{kind:'reject'}`，`turn/end reason=blocked`。同一步若另有已递达的 next-step 工作，下一轮 `agent/pre-step` 的 `preheatSpent` 同样 reject（blocked）——仍不发模型请求。
- **IdleFold·I9**：预热轮只按 `agent/pre-step` claimed 消息的 `message.id` 确认——`messages.length === 1` 且 id 等于 `pendingPreheatId`；`turn/start` 的序号不单独定案，认不出就不硬停。

## 缓存失效警告

只判**预热折叠自己的**那次请求的 `usage`（不是别的 fold，也不是 `totalTokens`）：

- `billed` = `inputTokens + cacheReadTokens + cacheWriteTokens`（三桶互斥，**不含** `outputTokens`）；
- `actual` = `cacheReadTokens / billed × 100%`；
- `expected` = `(billed − 折叠提示词 tokens) / billed × 100%`；折叠提示词 tokens = 现有 `meter.estimateMessage` 对那条追加的 user 消息（`rules + '\n\n' + directive`）的估价；
- `mean5` = 该会话**此前**最近 5 条有 `usage` 的 API 请求的 cacheRate 算术平均（不足依次 4→3→2→1 条；0 条不判）；按 `usage` 从日志倒扫（`recentCacheShares`，不含本次 summary）；
- 报警当且仅当 `actual` 同时比 `expected` 和 `mean5` 都低 **≥ 20 个百分点**（写死，不可配）。`mean5 = 0` 一律不判（防无缓存命中率的模型误报）；算不出 `expected` 时只比 `mean5`；没有 usage 不判。

命中时：`adgcIdle` 的 store 为这个会话写一条记录 `{id, at, actual, expected, mean5, dismissed:false}`。存归档库 `session_idle` 表（`state.list`/`state.get`/`state.put` 的 `slot: 'idle'`，与 growth/stats 三槽分列，互不覆盖）——**持久**，刷新/重启仍在。

警告条挂在 `conversation.input.dock` 的座位 `adgc-idle-warning`（order 7）：只该会话可见，无超时，**只有点 × 才消失**（`adgcIdle.dismiss(sessionId)` 把 `dismissed` 写成 true 并落库）。命中恢复、改设置、关模式都不自动收回；不弹窗、不自动改设置、不全局广播、不翻未加载的落盘会话。原句：**「闲置预热折叠」时缓存已失效，建议降低「闲置时间」，使其于缓存过期之前触发。**

### 不变量

- **IdleFold·I6**：`actual` / `expected` / `mean5` 的算法与 20 个百分点余量如上，只对 `warm:true` 且 `status:'folded'` 的预热 attempt 判一次（attempt 一旦用掉不重判）；缺 usage、缺均值、`mean5=0` 都不判。
- **IdleFold·I7**：警告只经 `adgcIdle.latest()`（零参表）与 `adgcIdle.dismiss(sessionId)`（严格 codec 的单参）对外；only-× 持久、无超时、仅本会话可见；不自动清。参数名字必须与宿主从实现上读到的 `sessionId` 一致——客户端声明写 `session` 会被 `gateway/arguments-invalid` 拒绝，× 看起来像没反应。

## 状态槽的落地（schema）

`session_idle(session_hash PRIMARY KEY, idle_json TEXT NOT NULL, updated_at INTEGER NOT NULL)` 是三张会话状态表之一，与 `session_state`（growth）、`session_stats`（stats）严格分列；清理孤儿会话时一并删；`state.list` 的 `slot` 闭集增加 `idle`。`adgcIdle` 是第六个客户端 Remote 命名空间（`latest` / `dismiss`），`conversation.input.dock` 多一个座位，健康清单同步计入（6 槽位 9 座位、5 个宿主 Remote、6 个客户端命名空间）。
