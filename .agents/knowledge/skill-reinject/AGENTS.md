# knowledge / skill-reinject

3 条 · 2026-12-20 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | 折叠后被重注入的 skill 以晚于折叠点的 user 消息进入上下文，模型会把它误当成一次新的用户调用（如 /bro）而停下当前任务；可加一个「永不重注」的 skill 名黑名单，在 lib/skill-reinject.mjs 的 messagesFor/selectSkills 选取前按名剔除。设置页下拉的数据源用宿主 ctx.skills 的 snapshot()/list()（全部可加载 skill 的 name/description/source），与「摘要用模型」选择器同一套 Remote 通道。 | `blocklist-feasibility.md` |
| confirmed | 折叠后重注入 skill 设计定稿（第 1–3 轮）——粘性、标准+PTC 都识别、注入 &lt;skill_content&gt; 原文、新配置分组、按“用户优先/用户最早/模型最新”取前 N、所有折叠路径含子代理都注入；机制=每步对账、正文取日志快照、压力护栏；注入是普通 surface 节点，暖折叠原样带上（护缓存）、冷折叠丢弃。 | `decisions.md` |
| confirmed | skill 加载在会话日志里可辨——用户 /skill 记为 user/message 且 source.kind=skill-invocation（带 source.name 与完整 `<skill_content>` 正文）；模型加载在经典模式是顶层 `skill` 工具结果、在 PTC(run_code) 模式是 `tool/ptc-dispatch` 事件，两者 content 都含完整 `<skill_content name="…">` 块。 | `dsh-skill-log-shapes.md` |
