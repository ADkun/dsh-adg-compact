---
kind: finding
status: open
topic: reminders
sources: "plugin/client.js 的 FIELDS 词条（zh `halfForcedRatio` / `halfForcedRatioHint` / `halfForcedCeiling` / `halfForcedCeilingHint`，en 同键）；对照同文件的 `softGrowthRatio` / `softGrowthRatioHint`；消费方 plugin/lib/reminder.mjs 的 halfForcedRung / advance / delay；真相 docs/design-reminders.md 的「渐进升级阶梯」首句；用户 2026-12-21 提问"
updated: 2026-12-21
---

**结论**：设置页半强制那两个键只说「占窗口 %」和「token 上限」，没像软提醒那样点明「增长量占窗口的比例」——而阶梯是用 grown（当前 token − 基线）比的；用户正是照标签问出「半强制是增长阈值还是占用的绝对阈值」。

## 证据
- 词条：`plugin/client.js` 的 `halfForcedRatio` =「半强制提醒阈值（占窗口 %）」，`halfForcedRatioHint` 只写「到了就在该阈值发半强制提醒」；`halfForcedCeiling` =「半强制提醒阈值上限（token）」。英文侧同一处："Half-forced reminder threshold (% of window)" / "the half-forced reminder fires at that threshold"。
- 对照：紧邻的 `softGrowthRatioHint` 明写「软提醒（第一档）第一次触发所需的**增长量**占窗口的比例」，英文 "The **growth** (share of the window) at which the first (soft) reminder fires"。两个键同一计价单位，只有软提醒那侧把话说全了。
- 消费方：`plugin/lib/reminder.mjs` 的 `halfForcedRung(window)` 产出的阈值交给 `advance()` 与 `grown = tokens − state.tokens` 比；`delay` 的落点也按 `baseline + next` 判。真相同口径：`docs/design-reminders.md` 的「渐进升级阶梯」首句「阈值都以 grown = 当前 token − 基线计」。
- 代价：紧挨着的 `forceFoldAt`（默认 80%）是**绝对占用**（`tokens / window`），半强制（默认 60%）是**折后再涨**；标签不写这一层，两个百分比就看着像同一把尺子，容易读成「占用到 60% 就提醒」。

## 待办
- 只改文案、不动行为：给 `halfForcedRatio` / `halfForcedCeiling` 两组词条补上「增长量（从上次折叠后起算）占比」这句，与 soft 的措辞对齐；`config.test` 的字段文案断言不涉及这句，改完跑 `node --test plugin/test/client.test.mjs plugin/test/config.test.mjs` 与 `gen-config-fields` 的漂移检查。
