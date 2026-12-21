---
kind: decision
status: confirmed
topic: reminders
sources: "用户 2026-12-21 对话（重设半强制阈值的归属与作用；同日指定默认值 soft 30 / half 60 / ceiling 40 万 / forceFold 80）；真相 docs/design-reminders.md、docs/design.md 的 R27；实现 plugin/lib/reminder.mjs / plugin/lib/config.mjs / plugin/lib/fold.mjs / plugin/index.js；用例 plugin/test/reminder.test.mjs / plugin.test.mjs"
updated: 2026-12-21
---

**结论**：半强制阈值（`halfForcedRatio` / `halfForcedCeiling`）从「与软提醒互斥的手动模式」改为 `folding` 组的普通配置、与软首阈值同轴配合：`T2 > T1` 时它才是第二档（软提醒之后在半强制阈值发一条，之后每 `step` 升一档强制），否则按未设置（第二档 = `T1 + step`；默认 60% 与 40 万即开这一档，两个值都填 0 才关）；`delay` 只能把第二档往前拉，落点（基线+next）必须严格低于 `T2` 与强制折叠/压缩引擎阈值中的最小者，落点低于 `T2` 时以落点作该周期的半强制点（配置值被覆盖）。

## 为什么
- `forceFoldAt` 那次强制折叠由插件直接发起，模型没有说话的回合，来不及 `stash`；把半强制阈值做成普通配置，等于把「先说一句、再硬折」的界线交给用户。
- 旧用法互斥：任一 > 0 就跳过软提醒、`delay` 恒拒绝（旧 I54）。用户要的是配合，不是替代。

## 落点
- 配置两个键从 `advanced` 移到 `folding`，表单顺序 soft → half → force。
- 阶梯：第二档目标取 `state.next`（delay）> `T2` > `T1 + step`；`step` 恒由 T1 派生。
- `delay` 的 ceiling = min(基线+`T2`, `forceFoldAt×window`, `thresholdRatio×window`)；窗口未知时只看 `T2`（同 I31）。
- 删掉死代码：`renderHalfForcedFirst`、`delayRefusal('fixed-half')`、`manualForced()`。
- 默认值（2026-12-21）：`softGrowthRatio` 30%、`halfForcedRatio` 60%、`halfForcedCeiling` 400000、`forceFoldAt` 80%（不变）；`buildConfig` 的 percent 强转按每键自己的 min 判合法，`halfForcedRatio` 的 0 才真正等于「关」。