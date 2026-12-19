---
kind: knowledge
status: confirmed
topic: skill-reinject
sources: "DSH 源码 dsh-tool-skill/src/index.ts（pre-step 注入 + skill 工具 render）、dsh-skill/src/index.ts（SkillInvocationSource / renderSkillContent）；实测会话日志 ~/.dsh/sessions 下多个 session.v4.jsonl.zstd（grill-me / execute-framework / codebase-design 等）；2026-12-19"
updated: 2026-12-19
---

**结论**：skill 加载在会话日志里可辨——用户 /skill 记为 user/message 且 source.kind=skill-invocation（带 source.name 与完整 `<skill_content>` 正文）；模型加载在经典模式是顶层 `skill` 工具结果、在 PTC(run_code) 模式是 `tool/ptc-dispatch` 事件，两者 content 都含完整 `<skill_content name="…">` 块。

细节（供「折叠后重注入 skill」功能使用）：

- **用户主动调用**（`/name`）：dsh-tool-skill 的 `agent/pre-step` 监听器扫描 source.kind==='user' 且首行以 `/name` 开头的消息，命中就追加一条 `user/message`：`source={kind:'skill-invocation', name, form:'instructions'}`，正文 = `renderSkillContent()` = 完整 `<skill_content>` 块。斜杠原文那条仍是普通 source.kind='user' 消息。
- **模型加载·经典模式**：顶层工具 `skill`（name='skill'）返回 {name,provider,resourceBase,content}，其 render 输出 `[{type:'text', text: renderSkillContent(value)}]`，即 `tool/result` 正文是 `<skill_content>` 块。注意 `tool/result.data.message.source` 只有 `{kind:'tool', callId}`，不含工具名——要判是不是 skill 得用 callId 回连 `tool/call.data.name`。
- **模型加载·PTC(run_code) 模式**：模型在 run_code 里调 `tools.skill({name})`，日志写 `tool/ptc-dispatch-start` 与 `tool/ptc-dispatch` 事件，`data.name='skill'`、`data.arguments.name`、`data.content=[{type:'text',text:'<skill_content name=…>…'}]`。顶层 `tool/call` 名字是 'run_code'，不是 'skill'——所以只认顶层 skill 工具在 PTC 下会漏。
- **统一识别**：任意事件文本里 `<skill_content name="X">` 都能解析出 skill 名 X；类别按事件来源判（skill-invocation=用户；skill 工具结果 / tool/ptc-dispatch=模型）。
- **skill 目录 vs 正文**：宿主每步重发的 catalog（source.kind='skill-catalog'）只有 name+description，从不含正文；折叠把被替换消息整条归档，skill 正文随之从 surface 消失（日志/归档仍在，可 unfold）。
