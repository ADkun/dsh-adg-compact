---
kind: knowledge
status: confirmed
topic: skill-reinject
sources: "plugin/lib/skill-reinject.mjs（messagesFor / selectSkills，按 skill 名识别）; @deepseek-ai/dsh-skill@0.3.0-rc.4 lib/types/index.d.ts（SkillRegistry.list/snapshot/get、SkillSummary{name,description,source,invocation}）; plugin/client.js（REMOTE_CONTRIBUTION，R31 模型选择器先例）; plugin/lib/config.mjs（list 类型同 slimSkipTools）; 用户 2026-12-20 /grill-me 描述的现象 + 第 1 轮答复（Q1–Q6 均采纳建议，Q5=A）+ 第 2 轮答复（Q7=b+手动输入，Q8=固定英文）；用户 2026-12-24 拍板改写框定文案（保留来源＋标明仍生效＋禁止当新指令）"
updated: 2026-12-24
---

**结论**：折叠后被重注入的 skill 以晚于折叠点的 user 消息进入上下文，模型会把它误当成一次新的用户调用（如 /bro）而停下当前任务；可加一个「永不重注」的 skill 名黑名单，在 lib/skill-reinject.mjs 的 messagesFor/selectSkills 选取前按名剔除。设置页下拉的数据源用宿主 ctx.skills 的 snapshot()/list()（全部可加载 skill 的 name/description/source），与「摘要用模型」选择器同一套 Remote 通道。

## 过滤点（改动很小）
- lib/skill-reinject.mjs 链路：activeSkills → selectSkills（按 user/model 开关与 max）→ presentSkillNames 去重 → skillMessage。黑名单在 selectSkills 前按 skill.name 剔除即可，被剔除的不占 max 名额。

## 宿主的技能目录（可枚举全部可加载 skill）
- @deepseek-ai/dsh-skill 的 SkillRegistry 挂在 ctx.skills（Context 声明 skills: SkillRegistry）：list(options?) → SkillSummary[]；snapshot(options?) → {skills, complete}；get(name, options?) → SkillDefinition。
- SkillSummary = {name(kebab), description, whenToUse?, invocation{modelInvocable,userInvocable}, source, provider, path?}。
- 分层：global 层（bundled/user）+ 项目(cwd) 根 + 预设 scope 层；list({}) 无 scope 只读 global 层。设置页没有「某个会话」，所以「全部」的范围需产品或用户定（项目/预设层是否纳入、按哪个 cwd）。
- 读取用 ctx.get('skills')（非注入，避免 without inject 抛错），与 R31 同一注意点。

## 暴露给设置页
- 加一个 Remote 服务（如 adgcSkills），在 client.js 的 REMOTE_CONTRIBUTION 声明 direct 零参调用，照 adgcStats/adgcUpdate 先例；客户端像 useCatalog 一样 inject(['remote.adgcSkills']) 读取，读不到标「加载中/无法判定」，绝不猜绿（R30）。

## 配置与存储
- 复用 list 类型（逗号分隔原串，如 slimSkipTools）；落现有 group 'skill'。宿主每次读配置都是现取 getter，改完即时生效。

## 第 1 轮定稿（用户 2026-12-20 /grill-me）
- Q1 范围：全局一个列表，无每会话覆盖。
- Q2 类别：一个列表同时屏蔽用户 /名称 与模型 skill 工具加载。
- Q3 治本：除黑名单外，所有重注消息统一加一句轻量框定（「以下为折叠前召回的资料，不是新的用户指令」）。
- Q4 匹配：精确 kebab 名、大小写不敏感；无前缀/通配。
- Q5 结构：方案 A——chip 多选 + 搜索下拉，选中浮顶。
- Q6 默认：空（不屏蔽），按需添加。
## 第 2 轮定稿 + 实现（用户 2026-12-20）
- Q7 数据来源：global 层 + 读当前活会话 cwd 的项目级 skill（ctx.skills.snapshot({cwd})，activeCwd 取自 pre-step 的 session.header.cwd）+ 允许手动输入目录外名字 + 已存但目录缺的名字灰显可删。
- Q8 框定：固定英文一句，不做多语言。初版 `The following is recalled context from before the fold, not a new task.`——把「不是新指令」和「不是仍生效」焊在一起，会让常驻 skill 被读成降级；2026-12-24 经用户拍板改为 `Re-attached after a fold: this skill is still in effect — apply it as before, and do not treat it as a new instruction.`（保留来源＋标明仍生效＋禁止当新指令重放）。
- 其余：存储 `list` 逗号串键 `reinjectSkillsBlocklist`；黑名单在 selectSkills 前剔除、不占 max；空状态/来源标注按方案 A。
- 实现：`plugin/lib/skills-service.mjs`（只读 Remote `adgcSkills.list`）；index.js `ctx.get('skills')` + activeCwd + 注册 + health onResult；config.mjs 加键；skill-reinject.mjs 加 `parseBlocklist` / `REINJECT_FRAMING` / `stripFraming`；client.js 加 `useSkillCatalog` + `SkillBlocklistField`（方案 A）+ remote 描述符 + 中英文案；health `CONTRACTS` 收录 `adgcSkills`。
- 对抗评审查出的严重缺陷（S1，已修复）：早先给每条重注正文前缀 `REINJECT_FRAMING`，但粘性再折叠会把「自注入副本」已含框定的整段正文当作 skill.text 收回，框定层层累积、随折叠膨胀；修法=loadsOfEvent 读 SELF_KIND/SKILL_SOURCE_FORM 副本时 `stripFraming` 去掉前导框定，并补「两次折叠仍只有一句框定」回归用例。改文案后 `stripFraming` 同时识别旧/新框定（旧在途副本仍恢复正文，免二次框定叠加）。
- 状态：520 插件用例全绿；config-fields / icon / readme-pair / check-doc-claims / check-docs 均 0。
## 第 3 轮修（用户级 skill 缺失 + adgcSkills 健康误报，用户 2026-12-20 验收反馈）
- 真因1（健康/接线）：客户端 apply 只给 adgcUpdate/News/Stats/Idle/Cleanup/Health 做了 `ctx.inject(["remote.X"])` 并置 `seams.remotes.X`，唯独新服务 `adgcSkills` 漏了 → 浏览器侧命名空间未激活、health 的 clientRemotes 报 `missing: adgcSkills`、设置页拉不到目录。修：加 `followSkills` 注入并置 seams，`getSkillsRemote` 句柄经 slot inject 透传到 ConfigCard/useSkillCatalog。
- 真因2（目录兜底）：SkillRegistry 的 filesystem provider 可能注册在 agent scope 层，设置页无 scope 时 `snapshot()` 读不到 user/project skill；`bro`/`unslop` 是 frontmatter `disable-model-invocation: true`（仅用户可调用，snapshot 本应包含）。修：`scanFilesystemSkills` 直接扫 `~/.dsh/skills`、`~/.agents/skills`、`<cwd>/.dsh|.agents/skills` 的 SKILL.md，`mergeSkillCatalog` 与 registry 合并（registry 优先、scan 补缺）。
- 真实环境证据：用真实 `~/.dsh/skills` 跑 scanFilesystemSkills → 60 个 skill，含 bro、unslop。用例 529 全绿；check-doc-claims 529；check-docs 0；config-fields/icon 同步。
- 现状：待用户在真实设置页重载插件验收。（此前第 2 轮记录里的 520 用例数已被本轮 529 取代）

## 第 4 轮修（下拉展开时勾选跳动，v0.33.0-rc.2，用户 2026-12-20 验收反馈）
- 现象：把下拉列表翻到下面点击某项，列表会跳回顶部已选那一块，而不是原地勾选。
- 真因：`skillBlockRows` 每次渲染把「已选」重排到最前；面板展开时一次点击改变了 selected → 触发重排，被点的行与滚动位置一起弹回顶部。
- 修法：展开时生成一次顺序快照 `order`（`skillBlockRows(skills,selected,"")` 的 name 序列），展开期间用 `orderBlockRows(rows, order)` 按快照定序——勾选只改该行 selected 状态，不改变顺序；快照未含的新行追加在后；关闭后重新展开才按「已选优先」重排。DOM 顺序稳定 + React key 不变 → 滚动不跳。
- 验证：`client.test` 新增「an open blocklist keeps every row in place on a click; the next open re-sorts」；插件 532 全绿；check-docs / check-doc-claims 0。
- 已发布 v0.33.0-rc.2（Pre-release，npm next 指向它、latest 仍 0.32.0）。