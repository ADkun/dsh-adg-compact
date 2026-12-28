---
kind: knowledge
status: confirmed
topic: skill-reinject
sources: "@deepseek-ai/dsh-tool-skill/lib/index.js（第 828、831 行抛 SKILL_NOT_MODEL_INVOCABLE；README 第 233 行写明错误码）、@deepseek-ai/dsh-skill/lib/index.js 的 isModelInvocable、~/.dsh/skills 内 85 份 SKILL.md 的 frontmatter 统计、~/.dsh/plugins/adg-skill-tool/lib/skill-tool.mjs 顶部注释（唯一行为差异：不查 modelInvocable）"
updated: 2026-12-28
---

**结论**：宿主原生 `skill` 工具对 frontmatter 写 `disable-model-invocation: true` 的技能直接抛 `SKILL_NOT_MODEL_INVOCABLE`，模型不能按需重载这类用户专用技能；本机 85 个 skill 里绝大多数带这个标记（bro / unslop / poteto-mode / tdd / execute-framework / architect …）。所以「收起成一行名字指针、让模型需要时自己 `skill` 取回」这条便宜载体在标准宿主上对它们不成立——插件手里那份日志快照是模型拿到它们的唯一来路。本机另装了 `adg-skill-tool` 插件，用户 2026-12-28 确认这台机器上宿主的 `skill` 工具已被它替换：不查 `modelInvocable`，还能加载非 SKILL.md 的子目录 .md（如 `<skill>/<相对路径>`）。所以本机模型可以按名重载任何 skill；标准宿主不能。插件不能假设这台机器的替换存在。

## 依据

- `dsh-tool-skill/lib/index.js:828/831`：`if (!isModelInvocable(summary)) throw new SkillError(\`skill "${args.name}" is not available for model invocation\`, "SKILL_NOT_MODEL_INVOCABLE")`。
- `dsh-skill/lib/index.js:51`：`isModelInvocable(skill) = skill.invocation.modelInvocable`。
- `adg-skill-tool/lib/skill-tool.mjs` 顶部注释写明与官方的唯一差异即「不查 `invocation.modelInvocable`」，并保留 `skill` 工具名与 `<skill_content name="…">` 渲染形状以兼容本插件的重注入识别。
