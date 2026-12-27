# knowledge / skill-reinject

10 条 · 2026-12-27 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | 设置页「不重注入的 skill」的 chip 框升级成列表编辑器：点 chip 整块仍是直接删，多选靠从框的空白处按住拖动框选（加 Ctrl+点 加减一个、Ctrl+A 全选），搜索框空着时键位才归列表（Ctrl+A / Backspace·Delete 删选中 / Ctrl+C / Ctrl+V / Ctrl+Z / Ctrl+Shift+Z·Ctrl+Y / Esc），粘贴有选中就地替换、没选中追加末尾，导出「逗号 + 空格」，撤销一步一改、栈深 50。 | `blocklist-chip-editor.md` |
| confirmed | 折叠后被重注入的 skill 以晚于折叠点的 user 消息进入上下文，模型会把它误当成一次新的用户调用（如 /bro）而停下当前任务；可加一个「永不重注」的 skill 名黑名单，在 lib/skill-reinject.mjs 的 messagesFor/selectSkills 选取前按名剔除。设置页下拉的数据源用宿主 ctx.skills 的 snapshot()/list()（全部可加载 skill 的 name/description/source），与「摘要用模型」选择器同一套 Remote 通道。 | `blocklist-feasibility.md` |
| confirmed | 折叠后重注入 skill 设计定稿（第 1–3 轮）——粘性、标准+PTC 都识别、注入 &lt;skill_content&gt; 原文、新配置分组、按“用户优先/用户最早/模型最新”取前 N、所有折叠路径含子代理都注入；机制=每步对账、正文取日志快照、压力护栏；注入是普通 surface 节点，暖折叠原样带上（护缓存）、冷折叠丢弃。 | `decisions.md` |
| confirmed | skill 加载在会话日志里可辨——用户 /skill 记为 user/message 且 source.kind=skill-invocation（带 source.name 与完整 `<skill_content>` 正文）；模型加载在经典模式是顶层 `skill` 工具结果、在 PTC(run_code) 模式是 `tool/ptc-dispatch` 事件，两者 content 都含完整 `<skill_content name="…">` 块。 | `dsh-skill-log-shapes.md` |
| confirmed | 内核的会话 state 槽是闭集（growth / stats / idle / stash），`state.get` / `put` / `delete` / `list` 带一个没登记的 `slot` 会被 `state_slot()` 当场拒掉（`slot must be growth, stats, idle or stash`），插件的写入静默变成「只在内存里活着」。新增一个槽要一次改全六处，漏一处就等于没做： | `kernel-state-slot-closed.md` |
| confirmed | 面板的勾选框表达的是「仍在补回」，store 的字段是 `muted`，两者相反。旧代码把 `checked` 原样传进 `mute(sessionId, name, muted)`，于是「取消勾选」发的是 `muted:false`——对一个本来没屏蔽的名字解除屏蔽，store 没有变化，回答的 plan 还是同一行，界面看起来就是点了没反应。改成 `muted = !checked`。 | `mute-flag-inverted.md` |
| confirmed | 会话内屏蔽某条 skill 的自动补回，做成「本会话技能补回白名单」——统计条那串 `折 x 裁 y 压 z` 整条可点（尾部常驻 ▾），点开是稳定名单：勾＝允许本会话自动补回，取消＝本会话不再补回，取消只影响之后的折叠。名单由日志派生（**本会话加载过的全部** skill——还在上下文里的、被折走待补回的、已补回的都算，按名去重、单调只增），屏蔽集合落会话 state 槽；面板与注入共用一份判定函数；条上不加角标。 | `session-mute.md` |
| open | 会话级技能屏蔽是永久的——一次取消管到本会话结束；而长会话分阶段、各阶段要的 skill 不同，于是面板逼人预测「下一阶段还用得上吗」，这件事人做不到。再叠加 `reinjectSkillsMax` 默认 0（不限条数、每次折叠把全部仍存活的正文重喂一遍），名单越长、决定越难。方向未定，候选是把语义从「永久屏蔽」改成可自愈的「先收起」，并给被收起的名字留一行指针。 | `session-mute-permanent-question.md` |
| confirmed | 以 `session.seq` 作移除 cutoff 的水位线必须按半开区间划分——`session.seq` 是**下一事件**的序号（既有事件 `seq` 为 `0..session.seq-1`），因此 `seq < cutoff` 才是移除前的旧加载，drop 后紧接着追加的第一条事件恰好 `seq === cutoff`（用 `seq > cutoff` 会把这条新加载吞掉）。同次评审确认的另外三条边界： | `session-seq-cutoff-waterline.md` |
| confirmed | 技能补回白名单面板的唯一入口是输入框上方那根统计条；本会话还没折过也没裁过（或还没读到记录）时 statsLine 仍返 null，但统计条不再整条消失——没有读数文字，只剩末尾一枚 ▾，同一按钮同一面板，点击/Enter 照常开面板；页脚说明收敛为一句（勾选停该技能自动补回、重勾恢复；× 移出名单、再被用户或模型加载会再出现）。 | `stats-strip-bare-caret.md` |
