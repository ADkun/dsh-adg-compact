---
kind: decision
status: confirmed
topic: skill-reinject
sources: 用户 2026-12-27 指令（统计条无读数时仍要有一枚 ▾ 可点开技能补回面板；页脚说明改为指定的一句）；事实依据：plugin/client.js 的 SessionStatsDock（stripText、守卫 !sessionId || !fits、aria-label）与 statsLine、STATS_MIN_PAGE_WIDTH=640、skillMuteNote 中英词条；plugin/test/client.test.mjs 的「before anything is folded or trimmed, the bare caret is still the door to the skill panel」「the panel footer note spells out ticking and × in one sentence, in both languages」
updated: 2026-12-27
---

**结论**：技能补回白名单面板的唯一入口是输入框上方那根统计条；本会话还没折过也没裁过（或还没读到记录）时 statsLine 仍返 null，但统计条不再整条消失——没有读数文字，只剩末尾一枚 ▾，同一按钮同一面板，点击/Enter 照常开面板；页脚说明收敛为一句（勾选停该技能自动补回、重勾恢复；× 移出名单、再被用户或模型加载会再出现）。

## 无读数时的入口

- stripText = view ? view.text + 空格 + ▾ : ▾：有读数是「折 x 裁 y 压 z ▾」不变，无读数时只有一枚 ▾。statsLine 本身不改（无记录或折/裁皆 0 仍回 null），面板副标题仍只在有读数时出现，不编造计数。
- 渲染条件：!sessionId || !fits 时返回 null。窄于 640px 整条让位（▾ 也一样，视口变宽回来）；sessionId 为空不渲染。
- 不新增 i18n 键：skillMuteStrip 同时用作 title 与无读数时的 aria-label；有读数时 aria-label 不设。
- 轮询与面板逻辑没动：useRemotePoll 五处、visibilityState 为 hidden 的守卫一处不变。

## 页脚说明

- zh：取消勾选则停止该技能的自动补回，重勾恢复；× 把该技能移出名单，若重新被用户或模型加载会再次出现。en 同义一句。不再有换行（去掉 whiteSpace pre-line）。
- 页脚不再复述「全部恢复只清勾选」「不删已在上下文的正文」「全局名单在设置页」——三条行为仍在，只是不挤进页脚。
- skillMuteDrop 行尾 × 的 tooltip 没改，仍写「不删已在上下文的正文」；设计文档里「不删正文」的规则仍成立。

## 验证

- node --test plugin/test/*.test.mjs：684 通过、0 失败（基线 682，改两处旧断言、新增两条）。
- 正在改的窗口宽度与真页面点击验收仍归真机 M-15 / M-27。
