# Changelog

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
