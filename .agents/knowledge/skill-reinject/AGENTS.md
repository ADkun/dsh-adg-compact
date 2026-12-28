# knowledge / skill-reinject

10 条 · 2026-12-28 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | 设置页「不重注入的 skill」的 chip 框升级成列表编辑器：点 chip 整块仍是直接删，多选靠从框的空白处按住拖动框选（加 Ctrl+点 加减一个、Ctrl+A 全选），搜索框空着时键位才归列表（Ctrl+A / Backspace·Delete 删选中 / Ctrl+C / Ctrl+V / Ctrl+Z / Ctrl+Shift+Z·Ctrl+Y / Esc），粘贴有选中就地替换、没选中追加末尾，导出「逗号 + 空格」，撤销一步一改、栈深 50。 | `blocklist-chip-editor.md` |
| confirmed | 折叠后被重注入的 skill 以晚于折叠点的 user 消息进入上下文，模型会把它误当成一次新的用户调用（如 /bro）而停下当前任务；可加一个「永不重注」的 skill 名黑名单，在 lib/skill-reinject.mjs 的 messagesFor/selectSkills 选取前按名剔除。设置页下拉的数据源用宿主 ctx.skills 的 snapshot()/list()（全部可加载 skill 的 name/description/source），与「摘要用模型」选择器同一套 Remote 通道。 | `blocklist-feasibility.md` |
| confirmed | 折叠后重注入 skill 设计定稿（第 1–3 轮）——粘性、标准+PTC 都识别、注入 &lt;skill_content&gt; 原文、新配置分组、按“用户优先/用户最早/模型最新”取前 N、所有折叠路径含子代理都注入；机制=每步对账、正文取日志快照、压力护栏；注入是普通 surface 节点，暖折叠原样带上（护缓存）、冷折叠丢弃。 | `decisions.md` |
| confirmed | skill 加载在会话日志里可辨——用户 /skill 记为 user/message 且 source.kind=skill-invocation（带 source.name 与完整 `<skill_content>` 正文）；模型加载在经典模式是顶层 `skill` 工具结果、在 PTC(run_code) 模式是 `tool/ptc-dispatch` 事件，两者 content 都含完整 `<skill_content name="…">` 块。 | `dsh-skill-log-shapes.md` |
| confirmed | 内核的会话 state 槽是闭集（growth / stats / idle / stash），`state.get` / `put` / `delete` / `list` 带一个没登记的 `slot` 会被 `state_slot()` 当场拒掉（`slot must be growth, stats, idle or stash`），插件的写入静默变成「只在内存里活着」。新增一个槽要一次改全六处，漏一处就等于没做： | `kernel-state-slot-closed.md` |
| confirmed | 折叠重注入在真实长会话里的体量是「每次折叠一份正文、每次副本平均约 1.25k token」的量级：201 个有活动会话累计 252 次折叠、183 次 skill-reinvoke 注入、合计约 22.9 万 token（chars/4 粗估）；最重的一个会话 10 次折叠注入 29 份、约 4.6 万 token、涉及 8 个不同 skill。本机 85 个 skill 的正文平均 3,458 字符（约 865 token），description 平均 184 字符（约 46 token），一行指针约为正文的 1/19。这组数字用来比较「挑哪些技能」与「换便宜的载体」两条路的收益上限。 | `reinject-cost-measured.md` |
| confirmed | skill 重注入从「折叠后补回被折走的 + 会话级永久屏蔽 + 条数上限/类别排序」重画为三条规则——在效（最新真实加载晚于释放水位线且不在全局名单）、每步对账（在效且正文不在面就补框定副本，全日志 pool，无 fold 也补）、释放（`fold` 的 `release: string[]` 或面板取消勾选写水位线 `{released:{小写名:seq}}`，同名再真实加载一次即复活，重勾清水位线）；副本不算加载；无条数上限、无类别、无 ×/撤销；Remote 收成 `adgcSkillRelease` 的 `plan`/`release`；设置页只剩 `reinjectSkills` 与 `reinjectSkillsBlocklist`；`budget` 输出带一行 `skills: name (state)`。 | `release-waterline-redesign.md` |
| confirmed | 宿主原生 `skill` 工具对 frontmatter 写 `disable-model-invocation: true` 的技能直接抛 `SKILL_NOT_MODEL_INVOCABLE`，模型不能按需重载这类用户专用技能；本机 85 个 skill 里绝大多数带这个标记（bro / unslop / poteto-mode / tdd / execute-framework / architect …）。所以「收起成一行名字指针、让模型需要时自己 `skill` 取回」这条便宜载体在标准宿主上对它们不成立——插件手里那份日志快照是模型拿到它们的唯一来路。本机另装了 `adg-skill-tool` 插件，用户 2026-12-28 确认这台机器上宿主的 `skill` 工具已被它替换：不查 `modelInvocable`，还能加载非 SKILL.md 的子目录 .md（如 `<skill>/<相对路径>`）。所以本机模型可以按名重载任何 skill；标准宿主不能。插件不能假设这台机器的替换存在。 | `reloadability-of-skills.md` |
| confirmed | 以 `session.seq` 作移除 cutoff 的水位线必须按半开区间划分——`session.seq` 是**下一事件**的序号（既有事件 `seq` 为 `0..session.seq-1`），因此 `seq < cutoff` 才是移除前的旧加载，drop 后紧接着追加的第一条事件恰好 `seq === cutoff`（用 `seq > cutoff` 会把这条新加载吞掉）。同次评审确认的另外三条边界： | `session-seq-cutoff-waterline.md` |
| confirmed | 技能补回白名单面板的唯一入口是输入框上方那根统计条；本会话还没折过也没裁过（或还没读到记录）时 statsLine 仍返 null，但统计条不再整条消失——没有读数文字，只剩末尾一枚 ▾，同一按钮同一面板，点击/Enter 照常开面板；页脚说明收敛为一句（勾选停该技能自动补回、重勾恢复；× 移出名单、再被用户或模型加载会再出现）。 | `stats-strip-bare-caret.md` |
