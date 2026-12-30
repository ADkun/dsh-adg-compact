# Changelog

## v0.50.0

### 功能
- `recall` 改为当前会话优先：当前会话命中排在最前，其他会话命中在后，两段都按块时间从新到旧，同一块内命中行号从大到小。当前会话按 `blocks.session_hash == session_key(session.id)` 认定，子代理、父会话、fork 都算其他会话；共享块只认最后归档它的会话。`limit` 仍是整页总预算，翻页先翻完当前会话再进入其他会话。

### 维护
- 内核 `Store::search` 把两段排成一条有序流，以 `Phase` 枚举和 `CASE` 生成阶段顺序；游标改为 `c:<块号>:<行号>` 与 `o:<块号>:<行号>`，旧格式、行号 0 与其他不可解析游标忽略并从头部重搜；无会话检索全局从新到旧。内核 `search` 协议与 CLI `adgc search` 同步，`recall` 传当前 `session.id` 并更新工具描述与 `TOOL_CONTRACTS` 快照。
- 增补当前会话优先、时间并列按块号降序、跨组预算与阶段游标、旧格式与坏游标重搜、无会话全局排序的用例；插件用例 680 增至 681，内核用例 102 增至 105，自检 14 不变。`docs/design.md` R21、roadmap、testing-guide 与 AGENTS 计数同步。

## v0.49.3

### Bug 修复
- PTC 的 `run_code` 结果减重恢复。宿主 `renderRunOutput` 把 `logs` 的 text 块用 `join('')` 首尾相接（每个 console.log 条目自带结尾换行），`slimRunCode` 却拿 `logs.join('\n')` 做 `contentText.startsWith(joined)` 的哨兵，永远不命中而静默返回 null；0.4.1-alpha.1 把 Web、桌面端、sdk-preset、headless 的默认工具模式改成 PTC 后，所有 `run_code` 结果都不再减重。现按宿主帧比对并保留旧 '\n' 帧兼容，`runCodeLogs` 也接受多个 text 块，details 块（sandbox 提示 / outputTruncated 说明）原样留在尾部。

### 维护
- `TESTED_DSH` 0.4.0-alpha.2 → 0.4.1-alpha.1；`health.test` 的 newer 夹具改 `0.4.1-rc.1`；`docs/design-slimming.md` 的 PTC 帧描述与 `docs/testing-guide-slimming.md` T-S22 同步；新增 2 条 host 帧回归用例，插件用例 678 → 680。

## v0.49.2

### Bug 修复
- skill 重注入只在 fold 真正带走正文后补回。PTC 模式经 `run_code` 调用 `tools.skill` 时，宿主把调用记成内层 `tool/ptc-dispatch`，外层 `run_code` 的结果可能只含程序打印的裸正文。旧判定只认 surface 上的 `<skill_content>` 包装，误判正文不在场，下一步立刻再注入一份完整副本。插件现按 `rootCallId` 把 PTC 加载对到外层 `tool/result`，结合 `compaction/summary` 的 `shadowedSeqs`（缺失时 `shadowedRange`）判断最新真实加载是否被 fold 盖住且载体已离开 surface；没有 fold 带走正文就不补，fold 后仍按原规则补回。真实回放中问题会话从下一步补回 3 份变为 0 份，已折叠会话仍补回 5 份。

### 维护
- 设置页「技能重注入」提示与设计文档同步为「折叠带走正文后才补回」；`skill-reinject.mjs` 的 JSDoc、注释与治理文档同步。
- 新增覆盖：无 fold 不补、PTC 裸正文不立即补、载体仍在 surface 时嵌套 fold 不补、补回副本再次被折走后会再补、设置页提示不再承诺每步补回；插件用例 678（+6），内核 102、自检 14 不变。

## v0.49.1

### Bug 修复
- 三档提醒里的释放提示改词：`Skills still in effect: <名, 名>. Name any you no longer need in fold's release.` 改为 `Skills re-injected after a fold: <名, 名>. Name any you do not need right now in fold's release. A released skill comes back if it is loaded again.`。`no longer need` 会被读成永久放弃，而释放只是本会话水位线，再次真实加载即复活（R33），所以只问现在需不需要，并写明可逆。

### 维护
- `fold.mjs` 的 `releaseClause` 注释与相关用例同步（4 条断言、3 处「无名单不出现」断言）；AGENTS R27、design、design-reminders、design-skill-reinject、测试指南 T-SK50 / M-26 与 dk 卡同步；插件用例 672 不变。

## v0.49.0

### 功能
- 三档提醒（软 / 半强制 / 强制）在整段 stash 句之后各带独立一句 `Skills still in effect: <名, 名>. Name any you no longer need in fold's release.`，把释放的话搬到决定点：名单是本会话在效且未释放的 skill（与 `budget` 同一份 `plan` 的非 `released` 行，首次出现顺序，原名不截断）；没有在效 skill、`reinjectSkills` 关着或读水位线失败时一个字不加。
- 软提醒里的 `call delay again` 改成 `call delay`（本周期还没调过 `delay`）；`delay` 拒绝词与工具描述里的 again 不动。

### Bug 修复
- 补回 skill 的框定句回到一句 `Re-attached after a fold: this skill is still in effect — apply it as before, and do not treat it as a new instruction.`，不再在每一条补回里点名 `release`；单句与两句版都收进 `LEGACY_FRAMINGS`，旧副本先剥壳再包新框定。`fold` 工具描述删掉末句 `Pass release with the names of skills you no longer need, so the fold stops putting them back.`（`release` 参数描述保留）。

### 维护
- `fold.mjs` 新增 `releaseClause(skills)`，三个 `render*Notice` 收 `skills`；`reminder.advance(session, { skills })` 只转交名单、不读账本；`index.js` 的 pre-step 先读水位线再 `plan` 取名，同一份 rules 传给 `messagesFor`，`poolFor` 仍只扫增量。
- 测试 672 通过（新增 4 条：`fold.test` 提醒点名在效 skill、`reminder.test` `advance` 转交名单、`skill-reinject-integration.test` 提醒点名且释放后即除名 / 开关关闭不列名）；`TOOL_CONTRACTS` 由 `gen-tool-contracts --write` 重出；AGENTS R27/R33、design、design-reminders、design-skill-reinject、测试指南（T-SK01–T-SK50、M-26）同步。

## v0.48.0

### 功能
- 折叠后 skill 重注入改为三条规则：在效（最新一次真实加载晚于释放水位线，且不在设置页全局名单）、每步对账（在效而正文不在上下文就补回，没有发生折叠也补）、释放（`fold` 新增 `release: string[]` 参数点名，或在面板取消勾选；同名再被真实加载一次即复活，重勾恢复）。
- 补回的框定句末句写明可用下一次 `fold` 的 `release` 点名释放；旧版框定的副本先剥壳再包新框定，不叠层。
- `fold` 回执新增 `Stopped re-attaching: <names>.` 与 `Not released, ignored: <names>.`；对不上本会话账本或写入失败的名字进 `ignored`；写入排在折叠之前，deferred / busy / 失败也照写且幂等。
- `budget` 末行新增 `skills: name (state), …`，状态三枚：`already`（正文在上下文）、`pending`（在效应补回）、`released`（有更新的释放水位线）。
- 输入框下方的统计条面板改为勾选式名单：每行勾选框＋名字＋状态词，取消勾选释放、重勾恢复；去掉 × 移除、撤销条、条数上限与用户/模型类别列；状态词与 `budget` 共用同一份判定。
- 设置页 skill 分组只剩 `reinjectSkills`（总开关）与 `reinjectSkillsBlocklist`（全局名单）两键。

### 维护
- 删除 `plugin/lib/skill-mute.mjs` 与它的用例，新增 `plugin/lib/skill-release.mjs`：每会话一条 `{released:{小写名:seq}}` 记录存归档 `skills` 槽，旧 `{muted,dropped}` 记录读取时迁移一次；读失败不缓存、不在失败的读之上写。Remote 服务键改为 `adgcSkillRelease`，方法只有 `plan` / `release`。
- 测试 668 通过（当前全量：新增 `skill-release.test.mjs`，删除 `skill-mute.test.mjs`，重写 skill-reinject 三类用例与面板用例）；AGENTS R33、design、design-skill-reinject、测试指南 T-SK01–T-SK49 与 M-26–M-28、README 中英同步。
- 升级提示：配置里的旧键 `reinjectUserSkills` / `reinjectModelSkills` / `reinjectSkillsMax` 已删除，profile 里残留会在健康检查里显示为未知配置键，按提示删掉即可；总开关是 `reinjectSkills`（默认开）与全局名单 `reinjectSkillsBlocklist`。

## v0.47.0

### 功能
- 软提醒当场给出本周期 `delay` 可填的完成度区间：有天花板时为 `minPercent%-99%`（与 `delay` 拒绝同一份 `delayLimit` + `minShareToFit` 推导），无天花板时为 `1%-99%`，无 1-99 可填份额时明说没有可填份额；并说 `100%` 是阶段结束该 `fold`，区间盖不住当前大阶段就拆小阶段再 `delay`。

### 维护
- `reminder.mjs` 抽出 `delayLimit(state, window)`，`delay()` 的拒绝与 `advance()` 的软提醒共用同一份天花板推导；新增 5 条用例（684→689），文档与计数同步。

## v0.46.0

### 功能
- 输入框上方的「折 x 裁 y 压 z」统计条改为固定显示：本会话还没有折过或裁过、或尚未读到记录时不再整条消失，而是只留末尾那枚 `▾`；它仍是同一个按钮、同一个「本会话技能补回白名单」面板入口，`title` 与 `aria-label` 都说明它点开什么，有读数后文字照旧、按钮名字让位给读数。
- 技能补回白名单面板的页脚说明收敛为一句清楚的话：取消勾选停止该技能的自动补回、重勾恢复；× 把该技能移出名单，重新被用户或模型加载会再出现（中英同步，不再挤占多行）。

### 维护
- 统计条的渲染条件由「有读数」改为「有会话且页面放得下」，读数文字与面板入口职责分离；`client.test` 新增裸 `▾` 入口点击 / Enter / Esc / 窄宽切换与页脚一句话的回归用例，design、R33、测试指南与用例表同步更新。

## v0.45.0

### 功能
- 会话技能补回白名单新增行尾「×」移除：把该 skill 按当前会话水位线移出面板与后续自动补回，但不删除已在上下文中的正文、也不改动其他行；之后用户 `/名称`、模型 `skill` 工具或 PTC 再次加载它（含移除后紧接着发生的第一条加载）即作为全新未屏蔽条目恢复并排在名单底部。
- 新增移除后的轻量撤销：移除写穿成功且该行已从名单消失后，页脚显示「已移除 {name} · 撤销」，无确认弹窗，一键撤销并恢复原屏蔽状态；只保留最近一次移除，关面板或切会话即清空。
- 行级移除与勾选屏蔽并存：「全部恢复」仍只清除勾选屏蔽、不影响已移除的行；移除一个已屏蔽的行时自动解除其屏蔽，撤销时按移除前状态恢复。面板与折叠补回继续共用同一份判定。

### 维护
- 会话技能名单存储记录扩展为 `{ muted, dropped }`（兼容旧版仅含 `muted` 的记录水合；两者皆空才删除槽记录）。
- 加固名单读写可靠性：写库失败时写接口回 `null` 并由面板保留旧列表与撤销入口提示失败，同会话乱序迟到的写回答丢弃；超长 skill 名在面板内省略号截断（悬停显示全名），不再把状态与「×」挤出面板。

## v0.44.1

### 功能
- 新增真实 DSH 宿主验收入口 `scripts/verify-dsh-host.mjs`：自动建外部临时 `DSH_HOME`、最小 profile、link 插件、启动 web，并轮询健康报告。

### Bug 修复
- 真机验收的临时 `DSH_HOME` 明确放在工作区外，避免内核按 R6 以工作区受限身份运行后健康检查误报 `adgc version: unreadable`。
- 压缩接缝测试强制从本仓 `plugin/node_modules` 解析 `@deepseek-ai/dsh-compaction`，防止静默使用全局宿主包。

### 维护
- `TESTED_DSH` 更新为 `0.4.0-alpha.2`，健康清单与真实 alpha.2 宿主对齐。
