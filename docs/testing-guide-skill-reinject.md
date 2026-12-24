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
| T-SK11 | 会话名单：跨多次折叠累积、按首次出现排序、旧折叠的 skill 仍是行、最新在最底 | `skill-reinject.test` 的「plan lists one row per skill a fold took away, across folds, oldest first and newest last」 |
| T-SK12 | 状态词：正文已在上下文=已在上下文（刚加载的与补回来的都算）、这一拍会带=待补回、超名额或类别开关关=本轮没轮到 | `skill-reinject.test` 的「plan says "already" for a body on the surface, "pending" for what the step carries, "skipped" over the cap or with the switch off」 |
| T-SK13 | 屏蔽态压过「已在上下文」 | `skill-reinject.test` 的「a muted name is "blocked", and blocked wins over "already"」 |
| T-SK14 | 配置名单命中与空正文的加载都不进名单；没折过的会话是空名单但仍报开关 | `skill-reinject.test` 的「plan drops a blocklisted name and a load with an empty body; a session with no fold is an empty plan that still reports the switch」 |
| T-SK15 | 屏蔽名不占名额：名额 1、首个被屏蔽时第二个顶上来 | `skill-reinject.test` 的「a muted candidate does not consume the cap: the next name takes the slot」 |
| T-SK16 | 不传第三参时 `messagesFor` 与旧输出逐字相同（注入形状零变化） | `skill-reinject.test` 的「messagesFor with the muted argument omitted is byte-for-byte what it always returned」 |
| T-SK17 | 存储：首读 hydrate、每次改动写穿、最后一条屏蔽删行、读失败降级为「没有屏蔽」 | `skill-mute.test` 的「the store hydrates once, writes every change through, and deletes the row when the last mute goes」 |
| T-SK18 | 重复 `set` 不产生写入 | `skill-mute.test` 的「a repeated set that changes nothing does not write」 |
| T-SK19 | `mute` / `clear` 回答的是写后重算的 Plan；未知会话三个方法都回空 Plan | `skill-mute.test` 的「mute and clear answer with the plan recomputed after the write, not a stale one」/「an unknown session id answers the empty plan from plan, mute and clear alike」 |
| T-SK20 | typert 声明只有 plan / mute / clear，各是 `direct` | `skill-mute.test` 的「the remote-methods declaration names exactly plan / mute / clear, each a direct invocation」 |
| T-SK21 | 统计条是一个控件：role=button、tabIndex 0、aria-haspopup / aria-expanded、文字＝原读数 + `▾`、title 说明动作 | `client.test` 的「the ledger strip is one control that opens the skill panel」 |
| T-SK22 | 点开读一次 plan、再点关闭；Enter 开、Esc 关且焦点回统计条 | `client.test` 的「a click opens the panel and reads the plan once; a second click closes it; Enter opens and Escape closes with focus back」 |
| T-SK23 | 勾选写回并从回答重画；写失败保留旧列表 | `client.test` 的「ticking a row calls mute with the session and name and repaints from the answer; a null write keeps the old list」 |
| T-SK24 | 筛框只在超 12 行出现、忽略大小写保序 | `client.test` 的「the filter appears only past twelve rows and narrows by a case-insensitive substring, order kept」 |
| T-SK25 | 零命中与空名单各自的文案 | `client.test` 的「a filter that matches nothing, and a session with no folded skills, each say so」 |
| T-SK26 | `enabled:false` 多一行「设置里已关」 | `client.test` 的「a plan with re-injection switched off adds the settings line to the panel」 |
| T-SK27 | 切会话关面板并忘掉旧名单 | `client.test` 的「switching sessions closes the panel and forgets the previous ledger」 |
| T-SK29 | 名单是「本会话加载过的全部」：还没被折叠过的加载，折叠前就成一行、读「已在上下文」，因此能先屏蔽再折 | `skill-reinject.test` 的「a skill loaded before any fold is already a row, so it can be muted before the fold takes it」/「the ledger is ordered by first appearance across the whole log, folded or not」 |
| T-SK28 | 内核第五槽：`skills` 槽 get / put / delete 往返，`state.delete` 只放行 stash 与 skills | `kernel.test` 的「state.delete consumes the stash and skills slots, and nothing else」；`adgc-store` 的 `skills_slot_round_trips_lists_newest_first_and_deletes` |
| T-SK30 | 名单编辑器 reducer：加 / 删 / 选 / 清选中不动栈与名单；一步一改、no-op 不压栈；撤销重做只回名单并清选中、栈深 50 | `client.test` 的「the blocklist reducer adds and removes with one undo step per real change」/「the blocklist reducer selects, toggles and clears without touching the list or its stacks」/「the blocklist reducer undoes and redoes the list only, drops the selection and caps the stack at 50」 |
| T-SK31 | 粘贴：有选中替换掉选中的、没选中追加末尾、忽略大小写去重、空粘贴与全重复不压栈；搜索框有字时粘贴归输入框 | `client.test` 的「the blocklist reducer pastes over the selection or at the end, de-duplicated case-insensitively」/「pasting replaces the selected names or appends to the end, and stays native while the search box has text」 |
| T-SK32 | 剪贴板格式与导入解析：复制是按名单顺序的 `a, b`；导入按逗号 / 空格 / 换行 / 制表 / 分号切、剥前导 `/`、忽略大小写去重 | `client.test` 的「blocklistExport writes the selected names in list order, joined by a comma and a space」/「blocklistImport splits on commas, spaces, tabs, newlines and semicolons and strips a leading slash」 |
| T-SK33 | 键位边界：搜索框有字时全部交回输入框；空框时 Ctrl+A / Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y / Backspace·Delete（有选中）/ Esc（有选中）各归列表，没选中的退格仍把末个 chip 退回搜索框；框选完 Ctrl+A 到 Backspace 删、撤销重做走一圈 | `client.test` 的「blocklistShortcut leaves every key to the browser while the search box holds text」/「backspace at the start of an empty box still reverts the last chip into search text」/「select all from the box deletes the selection in one step, and undo / redo walk it back」 |
| T-SK34 | 框选：与框矩形相交即命中（贴边算命中、空框不命中）；组件里画框、不开面板、松手那次点击被吞掉；空白处按下没移动＝清选中并开面板；框选读的那排 chip 由 DOM 矩形算出来；空着的搜索框里按下也能起手拖，按下没移动＝聚焦搜索框并开面板、不选任何东西；搜索框里有字时按它不起拖 | `client.test` 的「blocklistBandHits picks every chip the rubber band touches」/「a blank click clears the selection and opens the panel, and a drag swallows its click」/「the band picks the chips it sweeps over, through the chips the DOM is showing」/「a drag that starts in the empty search box band-selects the chips it crosses」/「a press and release on the empty search box focuses the search input and opens the panel, selecting nothing」/「with text in the search box, a press on it starts no band」 |
| T-SK35 | 选中态与焦点：选中的 chip 用宿主主色 token、框下出状态行；Ctrl+点切换选中不删（普通点仍删）；复制在搜索框有文字选区时让回浏览器、没选中不复制；Esc 清选中不关面板、框上打字符进搜索框 | `client.test` 的「the blocklist shows the selection on the chip and a status line under the box」/「ctrl+click on a chip toggles the selection instead of removing it」/「the box copies the selected names in list order unless the search box has a text selection」/「escape drops the selection without closing the panel, and a typed character on the box goes to search」 |
| T-SK36 | 文案：? 气泡里中英两边都写了手势与键位，状态行两边都带 `{n}` | `client.test` 的「the blocklist hint names the drag, the keys and the clipboard in both languages」 |
| T-SK38 | chip 边框写三根长写、不吃 `border` 简写：选中只换 borderColor，Esc 之后回到灰 token（不是被清空后的 currentColor 白），底色也换回去 | `client.test` 的「a chip border is longhands, so the selected colour returns to the grey token after Escape」/「no merged style clears a part of a border shorthand」（扫 `client.js` 全部 `Object.assign` 样式合并点：基样式用简写、覆盖只设其中一根长写就点名） |
| T-SK37 | 选中与焦点：焦点在框内移动保留选中、离开整个框清空；改动之后焦点留在框里（搜索框有字给搜索框，否则给框元素本身） | `client.test` 的「the selection lets go when focus leaves the box, and stays while focus moves inside it」/「the keyboard stays in the box after an edit: the search box when it holds text, the box otherwise」 |

## 真机判据
| ID | 判据 | 负责 |
| --- | --- | --- |
| M-26 | 真机：设置页出现「技能重注入」组，四个开关默认（总/用户/模型开，条数 0）。开会话，先 `/名称` 调用一个 skill（或让模型 `skill` 加载），把上下文折一次：折叠后的下一轮能看到一条含该 skill 正文的 user 消息被补回、模型能继续引用其内容；把该 skill 对应开关关掉再折一次则不再补回；条数设 1、先后加载两个 skill 只补 1 个。 | 发版人 |
| M-27 | 真机：开会话，先后 `/名称` 调用两个 skill（或让模型 `skill` 加载）。**先别折**——点开统计条末尾的 `▾`，「本会话技能补回白名单 · N 条」里两条都已在，状态是「已在上下文」（这是核心场景：刚用过、还没被折走就能看见并关掉）；取消勾选其中一条，该行变暗显示「已屏蔽」。再折一次：被屏蔽的那条不再被补回，另一条照旧（「已在上下文」或「待补回」）；刷新页面后屏蔽仍在（落 `skills` 槽）；点「全部恢复」后两条都回到可勾选。 | 发版人 |
| M-28 | 真机：设置页「技能重注入」组的名单框里先有四个 skill。从框的空白处按住拖过两个 chip → 两个 chip 换主色边框、框下出「已选中 2 项 · Backspace 删除 · Ctrl+C 复制 · Ctrl+A 全选 · Ctrl+Z 撤销」，面板没弹；Backspace → 两个都没了，Ctrl+Z → 回来；Ctrl+A 后 Ctrl+C，在别处粘贴得到 `a, b`（按名单顺序）；剪贴板放 `x, /y`，没选中时 Ctrl+V 追加到末尾、有选中时替换掉选中的；点 chip 任意位置仍直接删；点空白打开面板并清空选中；在空着的搜索框里按住拖过两个 chip 也照样框选，按一下搜索框是聚焦它并开面板；Ctrl+点选中一个再按 Esc，那颗 chip 的边框回到灰色、不留在白色；搜索框里打了字之后 Ctrl+A / Ctrl+Z / 粘贴都归输入框。 | 发版人 |
