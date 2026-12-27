---
title: 折叠后重注入 Skill 的用例（T-SK）
owner: adg
status: current
last_reviewed: 2026-12-27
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
| T-SK17 | 存储：首读 hydrate、每次改动写穿、最后一条屏蔽且 `dropped` 也为空时删行、读失败降级为「没有屏蔽」 | `skill-mute.test` 的「the store hydrates once, writes every change through, and deletes the row when the last mute goes」 |
| T-SK18 | 重复 `set` 不产生写入 | `skill-mute.test` 的「a repeated set that changes nothing does not write」 |
| T-SK19 | `mute` / `clear` 回答的是写后重算的 Plan；未知会话五个方法都回带 `unknown` 的空 Plan | `skill-mute.test` 的「mute and clear answer with the plan recomputed after the write, not a stale one」/「an unknown session id answers the empty plan from plan, mute, clear, drop and undrop alike」 |
| T-SK20 | typert 声明只有 plan / mute / clear / drop / undrop，各是 `direct` | `skill-mute.test` 的「the remote-methods declaration names exactly plan / mute / clear / drop / undrop, each a direct invocation」 |
| T-SK21 | 统计条是一个控件：role=button、tabIndex 0、aria-haspopup / aria-expanded、有读数时文字＝原读数 + `▾`、title 说明动作 | `client.test` 的「the ledger strip is one control that opens the skill panel」 |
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
| T-SK39 | 存储水合兼容旧 `{ muted }` 记录（无 `dropped`）；非法 `dropped` 与 cutoff 防御性忽略；`rules` 返回副本，改它不动内部状态 | `skill-mute.test` 的「rules hydrate a legacy muted-only record and read dropped cutoffs defensively as copies」 |
| T-SK40 | `drop` 同时移出 `muted` 并写 cutoff；只有 `muted` 与 `dropped` 都空才删槽（关掉最后一条屏蔽不会误删还有 dropped 的行） | `skill-mute.test` 的「drop unmutes and records the cutoff, and only an empty muted AND empty dropped clears the slot」 |
| T-SK41 | `clear` 只清 `muted`、保留 `dropped`（`dropped` 非空时仍写记录而不删槽） | `skill-mute.test` 的「clear empties only muted and keeps dropped (and still writes when dropped is non-empty)」 |
| T-SK42 | `undrop` 删除 cutoff，并按 `wasMuted` 为 true / false 恢复原屏蔽态 | `skill-mute.test` 的「undrop lifts the cutoff and restores the prior mute state for both wasMuted values」 |
| T-SK43 | `drop` / `undrop` 写失败把 `muted` 与 `dropped` 一并回滚并答 false；同会话并发 drop / set / clear 串行无丢失更新 | `skill-mute.test` 的「a failed drop or undrop write rolls back BOTH muted and dropped and answers false」/「concurrent drop, set and clear on one session serialize without lost updates」 |
| T-SK44 | 服务 `drop` 取活会话 `seq` 作 cutoff、`drop`/`undrop` 回写后新 Plan；seq 非有限正数时不写 | `skill-mute.test` 的「drop and undrop answer with the fresh plan and cutoff at the live session seq, without blocking resurrection」/「drop does not write when the live session seq is not a finite number above zero」 |
| T-SK45 | 被「×」移除的 skill 不在 `plan.rows`，后续折叠遮蔽旧副本后也绝不被 `messagesFor` 补回 | `skill-reinject.test` 的「a dropped skill stays out of plan and messagesFor after a later fold shadows its pre-cutoff copies」 |
| T-SK46 | 只有 `seq >= cutoff` 的新真实加载才复活它（含 `seq === cutoff` 的 drop 后首条事件；新正文/类别、排最底、不 blocked）；折叠 hull 里 `seq < cutoff` 的旧加载不复活 | `skill-reinject.test` 的「only a real load at or after cutoff resurrects a dropped skill, fresh and at the bottom」 |
| T-SK47 | 撤销移除（去掉 cutoff）后：其间无新加载则恢复原行序与正文，有新加载则按名去重留新；非正/非有限 cutoff 忽略 | `skill-reinject.test` 的「undo of a drop restores original order without a post-cutoff load, and dedups cleanly with one」/「non-positive or non-finite dropped cutoffs are ignored in both plan and messagesFor」 |
| T-SK48 | 集成：真实 Remote `drop` 让 pre-step 不再补回它，`clear` 也不让它回来，`undrop` 后才恢复 | `skill-reinject-integration.test` 的「the live Remote drops a row from the pre-step splice, survives clear, and undrop restores it」 |
| T-SK49 | 客户端 Remote 接线：五个方法解包 `{ok,value}`、发送各自 wire 参数、失败信封答 null，描述符参数正确 | `client.test` 的「apply wires the skill-mute remote so read, write, clear, drop and undrop unwrap {ok,value} and send the wire args」 |
| T-SK50 | 点行尾「×」只调 `drop(sessionId, name)`、阻止冒泡不拨动勾选、按返回 plan 重画并出撤销行；`null` 写失败保留旧行并提示写失败 | `client.test` 的「clicking a row × calls drop without toggling mute and repaints from the answer; a null drop keeps rows and warns」 |
| T-SK51 | 撤销调 `undrop(sessionId, name, wasMuted)` 并原样带回原屏蔽态；撤销失败保留撤销入口并提示，成功才消耗；新 drop 替换旧撤销 | `client.test` 的「undo calls undrop with the pre-drop mute state and repaints; a failed undo keeps the offer and warns」 |
| T-SK52 | 「全部恢复」只调 `clear`（不调用 `undrop`，被移除的行不回来）；关面板或切会话清空撤销入口 | `client.test` 的「restore all calls only clear, and the undo offer clears on close or session change」 |
| T-SK53 | 冷缓存（如重载后）首次带 cutoff 扫描后再撤销，原行与原始顺序仍完整恢复 | `skill-reinject.test` 的「undo after a cold pool scan made while dropped still restores the original row and order」 |
| T-SK54 | 冷缓存带 cutoff 扫描时 cutoff 前的重复加载走普通合并而非替换重插：撤销后原行位置与用户类别不变 | `skill-reinject.test` 的「repeated pre-cutoff loads during a cold scan while dropped do not disturb undo order or category」 |
| T-SK55 | 服务四个写方法在 store 写失败（false）或抛错时答 `null` 且内存规则回滚，写成功才回新 plan | `skill-mute.test` 的「service write methods answer null when the store write fails or throws, so the panel keeps its claim and warns」 |
| T-SK56 | 客户端丢弃乱序迟到的旧写回答（不覆盖较新 plan 与撤销入口）；撤销遇 `unknown` 保留旧列表与撤销入口 | `client.test` 的「an older out-of-order drop answer never overwrites a newer drop plan or its undo offer」/「an undo whose session is unreachable (unknown) keeps the old list and the undo offer」 |
| T-SK57 | 超长 skill 名只在自己的弹性槽内收缩并以省略号截断（悬停 title 给全名），来源、状态与「×」不收缩不折行，不被挤出面板右边界 | `client.test` 的「a long skill name ellipsizes in its own shrinking slot while source, state and × stay unshrunk inside the panel」 |
| T-SK58 | 还没折过也没裁过（或还没读到记录）时没有读数文字，统计条只剩末尾一枚 `▾`，仍是同一按钮：role=button、tabIndex 0、aria-haspopup=dialog、aria-expanded=false，`title` 与 `aria-label` 都取自 `skillMuteStrip`；点开或按 Enter 照常读一次 plan 开面板，不编造计数或副标题；Esc 关；窄于 640px 时 `▾` 与面板一起让位、变宽回来；无会话（`sessionId` 为空）不渲染 | `client.test` 的「before anything is folded or trimmed, the bare caret is still the door to the skill panel」/「the ledger strip follows a run and never inherits another session」/「a switched-to session shows its own counters or a bare caret, never the last one」 |
| T-SK59 | 页脚说明只有一句，中英同义：取消勾选停该技能自动补回、重勾恢复；× 把该技能移出名单，再被用户或模型加载会再出现；不再写「全部恢复只清勾选」「不删正文」「全局名单在设置页」，无换行 | `client.test` 的「the panel footer note spells out ticking and × in one sentence, in both languages」 |

## 真机判据
| ID | 判据 | 负责 |
| --- | --- | --- |
| M-26 | 真机：设置页出现「技能重注入」组，四个开关默认（总/用户/模型开，条数 0）。开会话，先 `/名称` 调用一个 skill（或让模型 `skill` 加载），把上下文折一次：折叠后的下一轮能看到一条含该 skill 正文的 user 消息被补回、模型能继续引用其内容；把该 skill 对应开关关掉再折一次则不再补回；条数设 1、先后加载两个 skill 只补 1 个。 | 发版人 |
| M-27 | 真机：开会话，先后 `/名称` 调用两个 skill（或让模型 `skill` 加载）。**先别折**——此时统计条还没有读数文字、只剩末尾一枚 `▾`，点开它，面板里两条都已在，状态是「已在上下文」（刚用过、还没被折走就能看见并关掉）。①勾选与移除共存：取消勾选其中一条，该行变暗显示「已屏蔽」；再折一次，被屏蔽的那条不再补回、另一条照旧。刷新页面屏蔽仍在（落 `skills` 槽）；点「全部恢复」后这条回到可勾选。②行尾「×」：对仍在上下文的某行点「×」——行立刻从列表消失、**不会**顺手拨动别的勾选框，页脚出现「已移除 名字 · 撤销」与一句写清规则的新说明（「取消勾选则停止该技能的自动补回，重勾恢复；× 把该技能移出名单，若重新被用户或模型加载会再次出现」；页脚不再出现「全部恢复只清勾选」「不删正文」「全局名单在设置页」）；面板开着时已在上下文的那份正文不被删（对话里还能看到），下一拍 / 下一次折叠也不会再把它补回来，旧加载之后再折叠也不复活该行。③撤销：点「撤销」，该行回到列表且保持移除前的勾选态（移除前若是「已屏蔽」则回来仍是「已屏蔽」，否则是勾选的）；连续点两行的「×」只撤销最近一次。④复活与「全部恢复」边界：把某行「×」后再点「全部恢复」，它**不会**回来；重新 `/名称` 加载它（cutoff 之后的新真实加载），它以未屏蔽状态回到列表最底，折一次后被正常补回。再移除一行后关掉面板重开（或切会话再切回），撤销入口已清空。 | 发版人 |
| M-28 | 真机：设置页「技能重注入」组的名单框里先有四个 skill。从框的空白处按住拖过两个 chip → 两个 chip 换主色边框、框下出「已选中 2 项 · Backspace 删除 · Ctrl+C 复制 · Ctrl+A 全选 · Ctrl+Z 撤销」，面板没弹；Backspace → 两个都没了，Ctrl+Z → 回来；Ctrl+A 后 Ctrl+C，在别处粘贴得到 `a, b`（按名单顺序）；剪贴板放 `x, /y`，没选中时 Ctrl+V 追加到末尾、有选中时替换掉选中的；点 chip 任意位置仍直接删；点空白打开面板并清空选中；在空着的搜索框里按住拖过两个 chip 也照样框选，按一下搜索框是聚焦它并开面板；Ctrl+点选中一个再按 Esc，那颗 chip 的边框回到灰色、不留在白色；搜索框里打了字之后 Ctrl+A / Ctrl+Z / 粘贴都归输入框。 | 发版人 |
