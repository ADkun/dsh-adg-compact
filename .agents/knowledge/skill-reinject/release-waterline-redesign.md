---
kind: decision
status: confirmed
topic: skill-reinject
sources: "用户 2026-12-28 /grill-me 第 1–8 轮与「开始。/poteto-mode」批准；实施后 662 用例通过（plugin/test/skill-reinject.test.mjs、skill-release.test.mjs、skill-reinject-integration.test.mjs、skill-reinject-e2e.test.mjs、client.test.mjs）；权威文档 docs/design-skill-reinject.md、AGENTS.md R33；重启宿主后真机 fold/budget 实测与归档 session_skills 行（2026-12-28）；2026-12-29 修订（无 fold 也补→折叠才补）：真实会话 session-e2ef06e8…（0 次 fold，PTC 裸正文导致 seq 41–43 立即补回 3 份）与 session-0682b948…（真实 fold 后仍补回）回放、plugin/lib/skill-reinject.mjs 的 foldedAway/delivered、678 用例通过（对抗评审后补设置页提示中英与 delivered/两连折回归）"
updated: 2026-12-29
---

**结论**：skill 重注入从「折叠后补回被折走的 + 会话级永久屏蔽 + 条数上限/类别排序」重画为三条规则——在效（最新真实加载晚于释放水位线且不在全局名单）、每步对账（全日志 pool；只补最新真实加载被 fold 阴影盖住且正文不在面的，没被 fold 带走就不补；PTC 载体仍在 surface 上算 already）、释放（`fold` 的 `release: string[]` 或面板取消勾选写水位线 `{released:{小写名:seq}}`，同名再真实加载一次即复活，重勾清水位线）；副本不算加载；无条数上限、无类别、无 ×/撤销；Remote 收成 `adgcSkillRelease` 的 `plan`/`release`；设置页只剩 `reinjectSkills` 与 `reinjectSkillsBlocklist`；`budget` 输出带一行 `skills: name (state)`。

## 关键取舍

- 删掉：`selectSkills`/`capOf`/`postCutoffLoads`/`observe`/`entryFor`/`muted`/`dropped`/面板 × 与撤销条/`drop`/`undrop`/`reinjectUserSkills`/`reinjectModelSkills`/`reinjectSkillsMax`。理由：条数上限与类别排序没有语义判断（模型可按 `fold.release` 自己判）；永久屏蔽与水位线重复；`×` 与取消勾选变成同一件事。
- 状态词三枚：`released`（有水位线且 `lastSeq < cutoff`，压过 `already`）/`already`（正文在面，或最新加载的载体仍在 surface）/`pending`（其余；只把被 fold 阴影盖住的放进 carrying）。总开关关与 `standDown` 是全局态，行内不标，面板脚注一句。
- 框定 `REINJECT_FRAMING` 加 `If you no longer need it, name it in the release argument of your next fold.`；旧句进 `LEGACY_FRAMINGS`；`stripFraming` 剥壳防叠层；三条提醒一字不动（v0.44.0 软提醒夹 stash 括注被读成共用前缀的教训）。（v0.49.0 起框定句回到单句、不提 release，释放提示搬进三档提醒，见 `release-clause-in-reminders.md`。）
- `fold` 的 `release` 在 `door.fold` 之前写，deferred/busy/失败也照写且幂等；只对本会话账本名写（大小写不敏感规范化），对不上或写失败的进 `ignored`；输出加可选 `released`/`ignored`，`render` 仅在传了 release 时追加两句。
- 旧 `{muted,dropped}` 记录在 `readRecord` 迁一次：muted 写水位线 = 迁移时 `session.seq`（无效兜底 1），dropped 保留原 cutoff；state 槽只留 `{released}`，空则 `state.delete`。
- 留下的不变量：注入是普通 surface 节点（暖前缀原样带、冷请求可丢）；R1/I15 折叠四件套、R4/R11 原文不削；不加第 7 个工具。

## 验证回补（2026-12-28，/verif 两路零上下文对抗验证后）

- 读归档失败不缓存：`readRecord` 返 `failed:true`，`rules` 当次按空放行、不进 `bySession`，`set` 在失败读之上答 false，绝不拿空底覆盖归档（旧 `createSessionMutes` 就有此隐患）。
- `fold` 的 `ignored` 句子改成 `Not released, ignored: c.`（写失败的名字也进 `ignored`，原句「不在账本」会撒谎）；schema 描述同步。
- `presentSkillNames` 对 `decision.messages` 也按 source 与正文认在场（原本只看补回副本 source，真宿主把 `/名称` 放进已放行消息时会同一步重复注入）。
- `judge` 的在场早停只盯可成行的名字（去掉全局名单）；`fold` render 多段用换行连；client 样式键 `mute*` → `ledger*`；`SkillReleaseService` 参数 `mutes` → `releases`。
- 面板/设置页提示「输入框上方」断言写错：统计条在输入框**下方**（composer dock），zh/en 提示与 design/AGENTS 一并改正；`docs/design.md` 补上缺失的 R33 红线行、README 中英各加一条折叠后补回 skill 的说明。

## 真机验收（2026-12-28 重启宿主后）

- 新提示词可见：`fold` 声明带 `release:string[]` 且描述末句 `Pass release with the names of skills you no longer need, so the fold stops putting them back.`；`budget` 声明带可选 `skills` 行；重注入的框定句逐字含 `If you no longer need it, name it in the release argument of your next fold.`（8 份重注入全带）。
- 真机 `fold({release:['poteto-mode/playbooks/refactoring','not-a-real-skill-xyz']})` 折叠 189 条消息，回执两句：`Stopped re-attaching: poteto-mode/playbooks/refactoring.`、`Not released, ignored: not-a-real-skill-xyz.`；下一步被放的 playbook 与早先已释放的 `grill-me` 都没补回，其余 8 份带新框定句补回。
- `budget` 末行实见 `skills: grill-me (released), poteto-mode (already), …, poteto-mode/playbooks/refactoring (released)`；归档 `session_skills` 行实写新格式 `{"released":{"grill-me":2114,"poteto-mode/playbooks/refactoring":2166}}`，其余旧会话行仍是 `{muted}`/`{dropped}`（读时迁移）。
- 未做：web GUI 统计条面板三态与设置页两键只做人眼核对（浏览器无自动化），待用户点开。

## 已否路线

- 给 `stash` 加 `skills` 参数（一次性与粘性冲突）；「点名保留」（`selectSkills` 默认 0 时 no-op）；第 7 个工具 `skills`（约 300–500 token/请求）；纯指针 + 模型重载（标准宿主对 `disable-model-invocation` 抛 `SKILL_NOT_MODEL_INVOCABLE`，本机 85 个 skill 有 72 个带此标记）；会话级永久 `muted`；保留 `reinjectSkillsMax` 条数上限。

## 量到的数

- 201 个会话、252 次折叠、183 份 skill-reinvoke、约 228,615 token、均 1,249 token/份、最重会话 10 折 29 份 8 skill 约 46.4k；85 份 SKILL.md 正文均约 865 token；`release` 参数 + 描述句约 60–70 token/请求，框定追加句约 25 token/份。

## 2026-12-29 修订：无 fold 也补 → 只有 fold 带走才补

v0.48.0 重画时把「每步对账」写成了「只要在效且正文不在面就补，没有 fold 也补」。真实会话里 PTC 的 `run_code` 内调用 `tools.skill()` 后，模型常只 `inspect(x.content)` 打出裸正文（没有 `<skill_content name=…>` 包装），而 `tool/ptc-dispatch` 又不在 surface 上，`presentSkillNames` 认不出 → 下一步 `pre-step` 立即又补一份完整 skill 副本（本会话 0 次 fold 却补了 3 份）。2026-12-29 改为折叠门槛：只有 `compaction/summary` 的阴影区间盖住最新真实加载（PTC 另按 `rootCallId` 认外层 `run_code` 的 `tool/result` 载体）且正文不在面才补；载体仍在 surface 上时 `delivered` 记为 `already`。详见 findings `ptc-raw-body-immediate-reinject.md`；测试 674。
