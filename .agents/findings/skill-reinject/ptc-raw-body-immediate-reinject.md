---
kind: finding
status: confirmed
topic: skill-reinject
sources: "真实会话日志 ~/.dsh/sessions/--D-work--/session-e2ef06e8-9949-498c-a6fa-88ec6f6b186c/session.v4.jsonl.zstd（临时回放脚本 _tmp/skill-reinject-bug/verify-real-session.mjs、repro-output.mjs 直接只读解压，会话副本已清理）：0 条 compaction/summary，tool/ptc-dispatch seq 31–33 是 skill 加载，tool/result seq 35 是 run_code 结果（含裸正文、不含 <skill_content> 标签），user/message seq 41–43 被插件注入 skill-reinvoke（bugzilla-resolve / investigation.md / worker.md）；同形无 fold 注入还在 session-0682b948… seq 127/139/140 与当前会话 session-c9c182e4… seq 32、379–383 复现；宿主 dsh-tool-registry-ptc 的 PtcInspectableValue 与 dsh-tool-skill 的 renderSkillContent（value.content 是裸正文）；修复在 plugin/lib/skill-reinject.mjs 的 foldedAway / delivered / notice；用例 skill-reinject.test「a PTC skill printed without its <skill_content> wrapper is not attached again before a fold」、skill-reinject-integration.test「a PTC skill whose run_code result still carries the body is not re-attached before a fold」；2026-12-29 全量 678 用例通过；对抗评审后修正设置页 reinjectSkillsHint 中英与 docs/design.md、docs/design-skill-reinject.md 残留旧规则，并补 delivered 嵌套、两连折与提示文案回归用例；真实日志回放 bug 会话补回 0 份 / 真实 fold 会话（session-0682b948… seq 426 后）仍补回 recall、poteto-mode、verify-i2-console-api、ssh-intranet-host、native-branch-build 5 份；重启 DSH 后真机确认（本会话 session-c9c182e4…）：fold（summary seq 855）后 868–874 正常补回 7 份，随后首次加载 writing-for-agents 在 seq 1261/载体 1262（嵌套 tool/ptc-dispatch 的 content[0].text 长 11,082 字符，保存完整 <skill_content> 包装正文；外层 run_code 结果共 819 字符，只打印完整裸正文的前 500 字符加换行），后续多个 step 无任何 skill-reinvoke 注入"
updated: 2026-12-29
---

**结论**：skill 重注入曾按「每步对账、无 fold 也补」执行（v0.48.0 起），在场判定只认 `<skill_content name="…">` 标签或注入 source。PTC 模式里模型在 `run_code` 内调用 `tools.skill(...)` 后只打印裸正文（工具返回值的 `content` 字段，不含 `<skill_content>` 包装）时，`tool/result` 里没有标签，`tool/ptc-dispatch` 本身又不是 surface 节点，`presentSkillNames` 认不出 → 下一步 `agent/pre-step` 立刻再补一份带框定的完整副本，和刚加载的正文重复，表现为「一调用 skill 就触发重注入」，即使会话从没 fold 过。

## 证据

- 真实 bug 会话 `session-e2ef06e8-9949-498c-a6fa-88ec6f6b186c`：整卷 0 条 `compaction/summary`；seq 31–33 三条 `tool/ptc-dispatch` name=skill（`rootCallId` 指向 seq 22 的 run_code call）；seq 35 的 `tool/result`（run_code 结果）是 `inspect` 拼出的正文，含三份 skill 裸正文但不含 `<skill_content`；紧接着 seq 41–43 三条 `user/message` source.kind=dsh-adg-compact / form=skill-reinvoke（bugzilla-resolve、poteto-mode/playbooks/investigation、poteto-mode/worker.md）。
- 同形无 fold 注入：`session-0682b948-4e1f-4196-893f-d7a66acc63c5` seq 127/139/140（该会话首次 fold 在 seq 425 才发生）；当前会话 `session-c9c182e4-91ef-48fc-bc92-25479ea6b190` seq 32、379–383（`inspect(playbook.content)` / `inspect(r.content)` 同样只打出裸正文）。
- 载体机制：`loadsOfEvent` 对 PTC dispatch 取带 `<skill_content>` 标签的 `data.content` 入池；`presentSkillNames` 只扫 surface 节点与 decision.messages 的正文/source，不看 `tool/ptc-dispatch`（无 surfaceOp）。宿主的 `PtcInspectableValue` 把 `tools.skill()` 的 `value` 包起来，模型只打印 `x.content`（`skill` 工具 value 的裸 `content` 字段）时标签就丢了。

## 修复（2026-12-29）

- `foldedAway`：只有 `compaction/summary` 的阴影区间（`shadowedSeqs` 取 min..max 数值包络，缺了退回 `shadowedRange`）盖住该技能**最新真实加载**的 seq 或 PTC 载体（`rootCallId` → `pool.callResults` 里外层 `run_code` 的 `tool/result` seq）时，才把待补回技能放进 `carrying`。
- `delivered`：最新加载的载体仍是 surface 节点（用户调用/标准 skill 结果即自身 seq，PTC 是 `run_code` 结果 seq）时，`plan` / `budget` 的 state 记 `already`（不再误报 `pending`），也不补。
- 保留：水位线、释放、blocklist、standDown、原文与框定不变；已补回的副本被后续 fold 带走时原加载 seq 仍在旧区间，正文不在面即再次补回。

## 验证

- `node --test plugin/test/*.test.mjs`：678 通过 0 失败。
- 回归用例确实咬住修复：把旧代码（HEAD 09cf6d2）放回去跑 skill-reinject 两个单测文件 41 条里红 6 条；修复后 41/41 通过；临时让 `delivered` 恒 false 时新增的 PTC 嵌套两条转红，恢复即绿（证明它不是搭便车的断言）。
- 评审整改：设置页 `reinjectSkillsHint` 中英从「每个模型步骤前补回」改成「只有折叠带走正文后才补」，`client.test` 新用例钉住两种语言；`docs/design.md`、`docs/design-skill-reinject.md` 红线摘要、`config.mjs` 注释与 `loadsOfEvent` JSDoc 同步。
- 真实日志回放（`_tmp/skill-reinject-bug/verify-real-session.mjs`）：bug 会话在 seq 39 的 surface 上 `messagesFor` 返回 []（修复前补 3 份），计划行全 `already`；真实折叠会话 `session-0682b948…` 在 seq 427（fold 落地后）仍补回 recall、poteto-mode、verify-i2-console-api、ssh-intranet-host、native-branch-build。
- 真机验收（2026-12-29 用户重启 DSH 后，本会话 `session-c9c182e4…`）：本次真实 fold（`compaction/summary` seq 855）之后，插件在 seq 868–874 正常补回 7 份仍在效的 skill（poteto-mode、bug-fix 与 5 条 principle）；随后首次加载从未加载过的 `writing-for-agents`（`tool/ptc-dispatch` seq 1261，载体 `run_code` 结果 seq 1262）。两层要分开：嵌套调度记录的 `content[0].text` 长 11,082 字符，含完整的 `<skill_content name="writing-for-agents">` 包装与闭合标签，`tools.skill` 返回给程序的是完整的 10,730 字符裸正文，界面显示的「加载技能」卡读的是这一层；外层 `run_code` 的 `tool/result` 只有 819 字符（三行：270 字符的 delay 回执、46 字符的 `loaded skill: writing-for-agents | chars=10730`、501 字符的完整裸正文前 500 字符加换行；含行间换行共 819 字符），是模型 surface 上真正可见的那份。`seq 1257` 的 `tool/call.arguments.code` 明写 `inspect(String(s.content || "").slice(0, 500))`，500 字符前缀是这次验证程序自己有意打印的，不是 skill-tool 或 dsh-adg-ptc 的截断；`dsh-adg-ptc/subplugins/skill-tool/lib/skill-tool.mjs` 的 `execute` 原样返回 `definition.content`，`renderSkillContent` 原样包裹全文。尽管外层只含约 5% 正文且没有包装标签，此后连续多个 `step/start`（1264、1271…）直到 seq 1276 没有任何新的 `skill-reinvoke` 注入，最后一笔仍是 874 的 fold 补回。
