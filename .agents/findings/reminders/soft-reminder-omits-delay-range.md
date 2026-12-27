---
kind: finding
status: open
topic: reminders
sources: "用户 2026-12-27 建议；plugin/lib/fold.mjs 的 renderSoftNotice 与 delayRefusal('over-ceiling')；plugin/lib/reminder.mjs 的 delay() 与 minShareToFit；plugin/index.js 的 delay 工具描述"
updated: 2026-12-27
---

**结论**：软提醒只说 `call delay with how much of it is done (1-100%)`，不提这一拍真正可填的完成度范围；模型填超界后被 over-ceiling 拒掉，才在失败回复里看到范围——建议把可填范围直接写进软提醒，并说明范围不够就把阶段切细。

## 用户建议（2026-12-27）
- 在 Soft reminder 直接给出可 delay 填入的范围。
- 并说明：若模型认为该范围不足以完成一个大阶段的任务，就把任务切分成更细的粒度。

## 证据
- 现行软提醒文案：`plugin/lib/fold.mjs` 的 `renderSoftNotice` 只写 `or call delay with how much of it is done (1-100%)`，没有别的数字。
- 真正的边界在 `plugin/lib/reminder.mjs` 的 `delay()` 里算：`next = Math.round(grown * 100 / p)` 必须 < `thresholdAbs - baseline`（`halfForcedRung(window)` 与 `delayCeiling(window)` 取小者）；可填下限由 `minShareToFit(grown, limitGrown)` 给出。
- 超界时 `plugin/lib/fold.mjs` 的 `delayRefusal('over-ceiling')` 才报 `A share of {minPercent}%-99% would still fit below the ceiling ... You may split the work into a smaller stage and call delay again.`；`over-ceiling-past` 时没有可行 share，只能 fold。
- `plugin/index.js` 的 `delay` 工具描述也只说被拒后回「the smallest share that still fits」，不说当时数字。

## 待定
- 数字从哪来：`renderSoftNotice({ n, grown, total, window })` 现在没有 baseline / ceiling 入参，要报范围得接同一份 `thresholdAbs` / `limitGrown` / `minShareToFit` 的算法（别两份口径）。
- 范围上界写法：`minPercent-99%`（100% = fold），还是另注 100%。
- 没有可行 share（over-ceiling-past）时软提醒怎么写。
