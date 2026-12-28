---
kind: decision
status: confirmed
topic: reminders
sources: "用户确认 2026-12-28（/grill-me 第 1 轮 Q1–Q5、第 2 轮 Q6–Q9 与 again 追加；同日二次修订 releaseClause 措辞）；落地见 AGENTS.md 的 R27 / R33、docs/design-skill-reinject.md 的「提醒里的在效名单」与 docs/design-reminders.md；证据见 _tmp/release-usage-scan/（v0.48.0 后 4 次 fold 带 release 0 次）"
updated: 2026-12-28
---

**结论**：`release` 的提示从重注入框定句与 fold 工具描述搬进三档提醒——整段 stash 句之后点名在效 skill 并指向 `fold` 的 `release`，旧两处拷贝删掉。

## 定案
- 三档提醒（软 / 半强制 / 强制）都在整段 stash 句之后加独立一段 `Skills re-injected after a fold: <名, 名>. Name any you do not need right now in fold's release. A released skill comes back if it is loaded again.`；句里不出现 delay / stash；没有在效 skill 就一个字不加。
- 2026-12-28 用户二次修订：原措辞 `still in effect … no longer need` 会把释放读成永久放弃，可释放是会话级水位线、再次真实加载即复活（R33），所以改说「现在不需要」并点明可逆。
- 名单 = `plan` 的非 `released` 行（`already` 与 `pending` 都算），首次出现序，不截断，原名；pre-step 先读水位线再 `plan(session, { decision, released })`，把名字传进 `reminder.advance(session, { skills })`；`reminder.mjs` 不读账本。
- 重注入框定句回到旧单句（`REINJECT_FRAMING` 不再提 release），两句版进 `LEGACY_FRAMINGS`，两条互换。
- fold 工具描述末句 `Pass release …` 删掉，参数描述保留。
- 软提醒的两处 `call delay again` 改成 `call delay`（可选区间已在同句给出，本周期还没调过 delay）；delay 拒文与 delay 工具描述里的 `again` 保留。

## 理由
- 同一句话在框定句与工具描述里都在场，四次真机 fold 仍 0 次带 release：缺的不是再说一遍，是决定点上没有在效名单（Attack the Premise：先测前提，再删而不是再加一句）。
- 账本在 pre-step 手边（`rules` 已读、`plan` 增量扫日志），点名几乎不多付成本。
- 工具描述末句常驻每次请求且与参数描述重复，删掉省持久 token。

## 边界
- 旧提示的效力证据只有 n=4，记在这里只作当时判断依据，不当普适律。
- 清单与措辞以 AGENTS.md 的 R27 / R33 为准；本记录只是决策来路。