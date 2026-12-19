---
title: 折叠后重注入 Skill 的用例（T-SK）
owner: adg
status: current
last_reviewed: 2026-12-19
---

# 折叠后重注入 Skill 的用例

设计见 [design-skill-reinject](design-skill-reinject.md)，红线 R33。

## 用例
| ID | 断言 | 载体 |
| --- | --- | --- |
| T-SK01 | 用户 `/名称` 调用（skill-invocation）识别为 user 类、带完整正文 | `skill-reinject.test` 的「a user /skill invocation is a user-category load with its full body」 |
| T-SK02 | 标准模式 `skill` 工具结果按 callId 回连识别为 model 类 | `skill-reinject.test` 的「a classic skill tool result is a model load, matched to its call by callId」 |
| T-SK03 | PTC `tool/ptc-dispatch` 识别为 model 类；isError / 非 skill 不计 | `skill-reinject.test` 的「a PTC tool/ptc-dispatch skill call is a model load with its rendered body」 |
| T-SK04 | 同名去重取最新版本、任一次用户调用即归用户 | `skill-reinject.test` 的「activeSkills keeps the latest body per name and marks a user-loaded skill as user」 |
| T-SK05 | 排序：用户(最早)→模型(最新)，取前 N | `skill-reinject.test` 的「selectSkills: user by earliest, then model by latest, capped at max」 |
| T-SK06 | 折叠后经真实 pre-step 补回 user / model skill；开关关则不补；上限生效；已在 surface 不重复 | `skill-reinject-integration.test` 的「a folded user skill is spliced back after the fold event」 |
| T-SK07 | 超阈值不补、无折叠不补等边界 | `skill-reinject.test` 的「over the force-fold threshold the re-injection stands down」 |
| T-SK08 | 暖折叠前缀原样含注入消息；冷折叠丢弃它、保留真实用户消息 | `skill-warm.test` 的「the warm prefix carries the re-injected skill verbatim (so the session cache still matches)」 |
| T-SK09 | 真实内核 fold 把含 skill-invocation 的区间折掉（shadowedSeqs 含该事件、surface 移除），随后真实 pre-step 把它补回 | `skill-reinject-e2e.test` 的「a REAL fold over a skill invocation re-injects it on the very next pre-step」 |
| T-SK10 | 真实内核 fold 掉含 `tool/ptc-dispatch`（模型 PTC 加载）的区间后，真实 pre-step 以 model 类补回 | `skill-reinject-e2e.test` 的「a REAL fold over a PTC skill dispatch re-injects it on the next pre-step」 |

## 真机判据
| ID | 判据 | 负责 |
| --- | --- | --- |
| M-26 | 真机：设置页出现「技能重注入」组，四个开关默认（总/用户/模型开，条数 0）。开会话，先 `/名称` 调用一个 skill（或让模型 `skill` 加载），把上下文折一次：折叠后的下一轮能看到一条含该 skill 正文的 user 消息被补回、模型能继续引用其内容；把该 skill 对应开关关掉再折一次则不再补回；条数设 1、先后加载两个 skill 只补 1 个。 | 发版人 |
