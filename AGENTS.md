# dsh-adg-compact — 治理域入口

DSH 的上下文折叠插件：**模型自己决定何时把一段对话换成一条笔记**，原文进本地归档，随时用 `unfold` / `recall` 原样取回。Rust 内核做字节活（压缩、行偏移、全文检索、削工具输出），Node 插件管说话（何时动手、说什么、失败怎么讲）。六个工具：`fold` / `unfold` / `recall` / `budget` / `delay` / `stash`，外加两个可选注册的用户命令 `/hotfold`（热折叠：复用会话缓存前缀）与 `/coldfold`（冷折叠：强制冷请求、不复用缓存），都与 `fold` 工具同一条折叠路径，由人触发、可带一句 `focus`。

阅读顺序（非施工步骤）：想懂它是什么 → `docs/design.md`；想对齐术语 → `docs/glossary.md`；想知下一步做什么 → `docs/roadmap.md`；想知道怎么算没改坏 → `docs/testing-guide.md`；只想知道怎么装怎么用 → `README.md`；要发版或维护版本 → `docs/releasing.md`。

工作记录与可复用资产索引：`.agents/AGENTS.md`。

## 命令

```sh
export TMP=$PWD/_tmp/cctemp TEMP=$PWD/_tmp/cctemp   # 缺了它 zstd 的链接器会失败
# 编译报「另一个程序正在使用此文件 / 拒绝访问」时先怀疑杀软查杀刚编出的 build script（见 docs/releasing.md 的排障）
cargo build --release                               # 内核；改过 Rust 必须先跑，再跑 Node 用例
node --test plugin/test/*.test.mjs                 # 插件用例（跑的就是上面那个 exe）
cargo test --release                                # Rust 用例
target/release/adgc.exe selftest                    # 内核自检
node ~/.dsh/skills/adg-doc-criterion/scripts/check-docs.mjs .  # 文档机检（技能装在哪里就换哪里）
node scripts/check-version.mjs vX.Y.Z               # 发布前：Cargo / package.json / package-lock / Tag 版本一致
node scripts/check-release-notes.mjs vX.Y.Z          # 发布前：Release 更新说明存在且分节
node scripts/gen-icon.mjs --check                   # 图标：SVG / client.js 与表逐字一致，位图带 svg-sha256 戳，README 顶部那张必须是这份
node scripts/check-readme-pair.mjs                  # README 中英两版：标题层级、各节条目与表格行、链接、行内命令一致
node scripts/check-doc-claims.mjs                   # 治理文档：引用的用例标题须真实存在，三处用例数与源码一致
node scripts/check-release-order.mjs                # 发版顺序：publish job 里先建 Release、后发 npm
```

## 关键红线

编号沿用 `docs/design.md` 的红线（R）与不变量（I），这里只挑必须在入口就看见的几条：

1. **R1 · 折叠必须写全四件套**：`compaction/start` → `compaction/summary` → 带 `surfaceOp: replace` 的 `user/message` → `compaction/end`，顺序不可换。只有 summary 没有 start，平台会判日志损坏，会话下次打不开。—— 载体 [机检] `fold-e2e` 的「the log this plugin writes is a log the platform can load」。
2. **I15 · 只有 start 写下去之后的失败，才补写带 `error` 的 `compaction/end`**：悬挂的 start 是压缩锁。start 之前就失败的（摘要失败、笔记不更小、区间已变）一个事件都不写——给没有 start 的日志补 end，平台同样判日志损坏。—— 载体 [机检] `fold-e2e` 的两条失败路径用例。
3. **R2 · 先摘要、再归档、最后替换**，摘要失败不得留孤儿块。—— 载体 [机检] `fold-e2e` 的「a failed summary writes neither an event nor a block」。
4. **R6 · 内核必须从会话工作区之外运行**：工作区里的可执行文件会以工作区受限身份被拉起，写 `~/.dsh` 一律"拒绝访问"，与代码无关。发行副本落在 `~/.dsh/state/dsh-adg-compact/bin`。—— 载体 [机检] `stage.test` 四条；[评] `docs/testing-guide.md` 的 M-4。
5. **R3 · `shadowedTokenCount` 用平台的启发式估值，不用路由价**：用路由价会让压力表系统性少算。—— 载体 [机检] `fold-e2e` 的计价断言。
6. **R4 / R11 · 工具结果只改模型看到的 `content`**，规范 `value` 与 system 头都不动；报错、非零退出、检索类结果与 `skill` 加载的整份指令一律不削（**直接工具调用**；PTC 下经 `run_code` 呈现时这些豁免按工具名不命中，改用可恢复的行/字符区间坐标补偿；单行结构化 JSON 的结构收缩（`I`/`S`）在 PTC 下改由 `unfold` 按字符/行分页取回（每页受 `unfoldPageChars` 上限、放回不再削，故收敛），第三方来源不可辨认者仍属已知限制，见 design-slimming 的 PTC 节）。—— 载体 [机检] `plugin.test`、`slim::tests`、`fold-e2e` 的"不写 `system/message`"断言。
7. **文档引用不写行号、不写本机绝对路径**：锚点用「文件 + 符号名」。—— 载体 [机检] `check-docs`。
8. **R15 / R16 · 更新资产先过 sha256，自更新不碰开发树**：核心 zip 与插件 tgz 都必须按 asset `digest`（缺失时 `SHA256SUMS.txt`）校验；`link:` 安装与含 `.git` 的源码树一律拒绝。—— 载体 [机检] `update.test` 的校验与拒绝用例；[人] `docs/testing-guide.md` 的 M-8 / M-9。
9. **R25 · 内核版本以二进制自报为准，更新的内核必须真的接管运行**：卡片报的版本来自 `adgc --version`（读不出就报读不出，绝不猜）；下载的内核只有严格更新才顶替解析到的那份，显式配置的路径永不被顶替；写盘前先停当前内核进程（下载失败一次都不停；只有占用类错误才再停一次，三次为止，仍不进则交 `kernel-busy`，其余写失败原样上抛），写盘后要能说清那份是否接管（`takeover:false` + 真正在跑的路径，绝不把"下载成功"说成"内核已更新"）。—— 载体 [机检] `update.test` 的内核状态/顶替/停内核/占住重试/未接管五条、`kernel.test` 的 `restart` 三条；[人] M-8。
10. **R26 · 内核缺了或过期不许静默**：输入框上方必须有那条提示条与唯一的取数入口（只在 `missing`/`stale` + `fix=download` 时出现，平台没有预编译内核或路径被钉死时不出现）；两支按状态换说法，别的都不换——没装＝红条「安装」，过期＝琥珀条「更新」并报出两份版本号（`kernelGap` 一个值决定文案、动词、颜色）。点之前不取任何字节、绝不自动下载；安装中按钮禁用，成功自报「已安装」/「已更新」并在 6 秒后消失，失败按原因说清楚并把按钮按原动词还回来；叉掉即结束，该行每 30 秒复查一次，别处装好或换新的内核下一拍就撤掉它。—— 载体 [机检] `client.test` 的十二条内核提示条用例（另改七处槽位注册断言），加「the installed line is a plain notice - its body puts it away - and an actionable line is not」一条（装完那一拍没有按钮，它就是纯提示，条身也关，I61）与「the two thirty-second docks skip their poll while the page is hidden too」「the kernel row is amber on every edge, the left one included」（左边那条 3px 边真的带状态色：按 CSSOM 展开后 `borderLeftColor` 是 warn token，不是被基样式的长写涂回中性色）；[人] `docs/testing-guide.md` 的 M-18。
11. **R27 · 提醒是一条渐进升级阶梯：第 1 次软提醒（只问「大阶段是否结束」、绝不说收工）、第 2 次半强制、第 3 次及以后强制；半强制阈值是普通配置（`halfForcedRatio`/`halfForcedCeiling`，默认 60% 与 30 万，0/0 = 不设）；`T2` 算出来 > 0 就永远算半强制点，`T1` 只能更早不能把它挤没：`T1 > 0` 且 `T1 < T2` 时先软后 `T2` 半强制，`T1 = 0`（`softGrowthRatio = 0` 即关）或 `T1 ≥ T2` 时软提醒不生效、到 `T2` 第一声就是半强制（`Reminder 1 (half-forced)`）；`delay` 把第 2 次往前拉到 `grown×100/p`（p=100 让它直接 fold、p=0 拒绝估值；投影落点（基线+next 的绝对 token）必须严格低于半强制阈值（基线+`T2`，`T2 > 0` 时）、强制折叠与压缩引擎阈值中的最小者，超过则拒绝并给出可填完成度区间、下一次提醒何时到与比原估算早多少；落点低于 `T2` 时覆盖配置值、以落点为该周期的半强制点），每折叠周期最多生效一次，半强制触发后不再排期；任何折叠都清空阶梯**；软提醒自身在发出时说出本周期可填的完成度区间：有天花板时是 `minShareToFit(grown, limitGrown)` 的最小可填份额 `minPercent%-99%`，无天花板时 `1%-99%`（1-99 全可填），1-99 无解时明说没有可填份额、fold now 或拆小阶段再 delay；`100%` 是阶段结束该 fold，区间盖不住当前大阶段就拆小阶段再 delay（与 delay 同一份 `delayLimit` 推导，措辞不说「again」——本周期还没调过 delay）。三档提醒在整段 stash 句之后都多带独立一段 `Skills re-injected after a fold: <名, 名>. Name any you do not need right now in fold's release. A released skill comes back if it is loaded again.`：名单是本会话在效且未释放的 skill（`plan` 的非 `released` 行，首次出现顺序，不截断），一句话里不出现 delay / stash；没有在效 skill 或开关关着就一个字不加（名单与接线见 R33）。—— 载体 [机检] `plugin.test` 的「the soft reminder fires first, then a delay lands the half-forced second rung」/「by default the half-forced rung is 60% of the window, capped at 300k」/「a configured half-forced threshold is the second rung, and delay can only pull it earlier」/「delay refuses the two ends and cannot schedule」/「the half-forced rung closes scheduling for the rest of the cycle」、`fold.test` 的「the soft reminder and the delay reply carry real numbers」/「the soft reminder names the share range this cycle accepts」、`reminder.test` 的「an unknown window falls back to the soft ceiling as the absolute anchor」/「delay before the soft reminder has fired is refused」/「a configured half-forced threshold is the second rung, and the step carries on from it」/「a delay landing below the half-forced threshold replaces it for the cycle」/「a half-forced threshold at or below the soft one fires first, as half-forced」/「a half-forced ceiling alone is the rung when the window is unknown」/「the soft reminder names the share range the ceiling leaves」/「the soft reminder names the share range delay accepts」/「with no ceiling the soft reminder names the whole 1-99 range」/「the soft reminder says no completion share fits this cycle」、`fold.test` 的「each notice names the skills in effect and how to release one」、`reminder.test` 的「advance hands the names in effect to the notice it renders」、`skill-reinject-integration.test` 的「a reminder names the skills still in effect, and drops one the moment it is released」/「with re-injection switched off the reminder names no skills」。
12. **R28 · 图标只有一份几何**：`scripts/gen-icon.mjs` 的一张表产出三份产物——`plugin/assets/icon.svg` 给插件页与 README 首屏（宿主把 `package.json` 的 `icon` 读成 data URL；README 顶部引的是同一份矢量，任何 DPR 下都锐利，不另存副本）、`plugin/assets/icon-180.png` 给市场卡片（位图，市场不收矢量）、`client.js` 的 `MARK` 给设置页（40px 填充版；导航槽与两处 13px 横幅是 `currentColor` 描边版，宿主给导航槽的 size 是 16）。填充与描边共用同一枚标记，坐标不必逐位相同。别手改这三份产物，改表再跑脚本；位图还带 `svg-sha256` 戳，改表不重出 `--png` 会被 `--check` 当场抓住。—— 载体 [机检] `node scripts/gen-icon.mjs --check`；[人] 插件页与设置页各看一眼。
13. **R29 · 指令文件的变更注入只发改动，只换正文**：AGENTS.md 这类文件改了，宿主整份重发；本插件在 `agent/pre-step` 最外层（`prepend`，必须排在宿主那条注入之外才看得见它）把 `content[].text` 的正文段换成相对上次注入的行级 diff，`source` 一字不动——宿主按 `source` 对账，改它等于让账本说谎（去重 `sameContextPayload` 是 content + source 一起比，改写正文会让它认不出「这条已经发过了」；今天不出事只因为那两处比对都在 `await next()` 里、先于这里跑完）。段头路径可能带宿主名后缀（0.3.0 起多主机时渲染成 `AGENTS.md on host "local"`）：它与 `source.changes[].path` 的纯路径对账前先去掉，否则每条注入都成未知路径而静默退回全文。**认不出就整条原样放行**（段头形状不符、同一个框里两节同名、path 不在 `source.changes`、**正文与 `source.changes[].digest` 不符或那条路径没有 digest**、正文里有预算标记、改写后框不合法），不认识的消息不发 diff 只是没省，读错的 diff 却会让模型按错规矩干活。快照只认日志：被折叠吞掉的那条注入作废对应文件的快照，被 abort 的那一步不推进快照——一步自己的决定永远不成为基，否则模型会拿着一份自己从没收到过的正文继续算 diff。—— 载体 [机检] `instruction-diff.test` 的「the first send of a file is whole, and the next change to it is a diff」/「a fold that swallowed the injection invalidates that file」/「a body that quotes the host format near its end is refused, not diffed」/「an unbalanced fence in one body cannot be closed by the next section」/「a step that never landed is no base: with nothing proved, the body goes out whole」/「a heading that names the execution host is still that file: the host suffix is presentation」/「a host-qualified change is still sent as a diff, never silently spread whole」/「the diff hook is outermost, so it sees the message the host injected this step」；[人] `docs/testing-guide.md` 的 M-21。

14. **R30 · 健康检查只判接线、绝不猜绿**：期望清单只有一份（`plugin/lib/health.mjs` 的 `CONTRACTS` / `CHECKS`，探针、报告、客户端词条与用例读同一份）；每项五态——正常 / 部分降级 / 失效 / 无法判定 / 尚未验证，查不出标「无法判定」，从没触发过的被动计数标「尚未验证」且不计入总态；总态只有「内核不可用」「六工具没注册上」才算失效；探针自身出错只让该项变「无法判定」，不许拖垮插件启动或折叠；检查只读（不下载 / 不修复 / 不改配置 / 不发网络请求 / 不发起模型调用），启动只跑内存那一半、输入框上方那条窄条只读快照不跑检查；报告覆盖写 `~/.dsh/state/dsh-adg-compact/health-report.md`、不带会话内容、维护者（插件目录的上一级有 `.git`，或安装来源是 `link:`）与非维护者分流。—— 载体 [机检] `health.test` 的「the checklist names each contract once, and the service keys are the ones shipped」/「the checklist prose is generated from the contracts, so a renamed or dropped name cannot hide」/「one host-service table feeds the probe and its prose, and the probe roster is the checklist」/「a detector that cannot answer makes that one item "cannot judge", and the rest still reports」/「the client half is graded from what the browser reported, and never guessed green」/「the report spells out the broken items, folds the healthy ones, and splits maintainer from release」、`client.test` 的「the health row speaks only for core failures the kernel row does not already carry」/「the two thirty-second docks skip their poll while the page is hidden too」；[人] `docs/testing-guide.md` 的 M-22。
15. **R31 · 设置页的模型目录跟着宿主走，选择器不许撒谎**：目录按「方法在不在」挑门（`remote.models.catalog()`，旧宿主退回 `remote.session.modelCatalog()`），两次都用 `ctx.get` 这类非注入读取——直接摸 `ctx.remote.x` 会抛「cannot get property … without inject」，一次就能白屏整张卡片；旧门只用来认门，不用来掩盖失败。两个选择器就地展开、边输边筛（忽略大小写的子串，id 与显示名都查），「跟随会话」与当前存着的值两行不参与筛选，触发器照实显示存着的东西；宿主目录报出的 `failures`（读不到模型的服务商）要列出来。—— 载体 [机检] `client.test` 的「the catalog is read from the namespace this Host has, and only that one」/「a filter narrows the list by id or name and never hides a pinned row」/「the pickers open in place, narrow as you type, and keep the stored row reachable」；[人] `docs/testing-guide.md` 的 M-23。
16. **R32 · 闲置折叠三选一且互斥、默认关，缓存失效警告只信预热折叠自己的 usage**：`idleFoldMode` 固定 `off` / `warm` / `cold` 顺序，`idleFoldAfterMinutes` 最小 1 且选非 off 必填，旧 `coldCompactAfterMinutes > 0` 读作 cold + 该分钟；`warm` 在上一轮 `turn/end` 后闲置满点时按 `idleFoldWarmTrigger` 二选一发起：`session`（默认，即旧行为）用 `agent.followup` 投一条英文合成 user 消息，`direct`（插件直接发起）由插件自己跑与 `/hotfold` 空输入相同的那次折叠（无 focus、不写合成消息、不开轮、`turn:null`，一次请求而非两次前台往返）；`direct` 支与 `/hotfold`、`/coldfold` 共用同一把会话内折叠锁（撞上就跳过），「每段闲置一次、预热轮不重臂、不补、不重试」对两者一致，`cold` 仍走下一轮 step 1 原冷折叠；只对预热折叠自己的 usage 判 `actual` 同时比 `expected` 与 `mean5` 低 ≥20 个百分点（`mean5=0` / 缺 usage 不判），命中挂一条仅本会话可见、无超时、只有用户的显式关闭动作（点条身或点 ×）才把它关掉（I61）的 input.dock 警告；预热轮的 `fold` 成功返回（`folded`/`deferred`）用 `concludeTurn()` 硬停（不再下一模型请求，普通 fold 不设）；抛错后下一 `agent/pre-step` reject；预热轮只按 claimed 的 `message.id` 认。—— 载体 [机检] `idle-fold.test` 的「a quiet warm session is preheated once, by an English synthetic user message, with its own focus asked for」/「the cache drop needs actual to be at least 20 points below both the mean and the expectation」/「a direct warm preheat runs the fold itself and writes no synthetic user message」/「a direct preheat fold is still judged for a cache drop, against the last five prior shares」、`idle-warning.test` 的「a warning is one durable record per session and only dismiss changes it」、`client.test` 的「the idle warning dock belongs to its session, and time never hides it」/「a click anywhere on the idle warning row dismisses it, and a drag across it is not a click」/「a click that lands on the idle warning × is the ×, not the row」/「a hidden page skips the poll in every dock, and resumes once the page is shown」；[人] `docs/testing-guide.md` 的 M-24。
17. **R33 · 折叠后重注入 skill：加载过的 skill 一旦在效就每步对账补回，释放靠水位线**：折叠会把用户 `/名称` 调用或模型经 `skill` 工具加载的 skill 正文随原文归档。规则三条。**①在效**：一个名字在效，当且仅当它最近一次**真实加载**的 seq 晚于本会话对该名字的释放水位线 `{ released: { 小写名: seq } }`，且不在设置页全局名单 `reinjectSkillsBlocklist` 里。真实加载只有三种（`loadsOfEvent`）：`user/message` 且 `source.kind=skill-invocation`、顶层 `skill` 工具结果（`tool/call` 的 callId 回连）、PTC `tool/ptc-dispatch` 的 `skill` 调用且未报错；插件自己的补回副本（`source.form=skill-reinvoke`）不算加载，所以不会让已释放的名字复活。同名取 seq 最新的正文（`activeSkills`）。**②每步对账**：每个 `agent/pre-step`（`await next()` 之后）把在效而正文不在 surface（`presentSkillNames` 认 `<skill_content name=…>` 与 `skill-invocation` / `skill-reinvoke` 的 source）的，按首次出现顺序逐条补一条普通 `user` 消息：`REINJECT_FRAMING`（固定英文一句：保留出处、仍生效、禁止当新指令；不再点名 release，释放的话由提醒在决定点说，见 R27）+ 空行 + 原文逐字，`source={kind: SELF_KIND, form: skill-reinvoke, name}`。判定不依赖某一次折叠的区间：`poolFor` 从全日志前向扫完本会话加载过的全部技能，水位线与在场都在读取时套上；没有 fold 也补。总开关 `reinjectSkills`（默认开）关着不补、`plan` 报 `enabled:false`；本步占用到 `forceFoldAt` 时让位（`standDown`），`plan` 报 `standDown:true`。**③释放**：模型在 `fold` 的 `release: string[]` 点名，或人在面板取消勾选，写同一条水位线（seq 取写刻的 `session.seq`）。`releaseSkillNames` 只给本会话账本（`skillReinject.names`）里的名字写，大小写不敏感匹配到规范名，对不上或写失败的进 `ignored`；写入排在 `door.fold` 之前，deferred / busy / 失败也照写且幂等；`fold` 输出可选 `released` / `ignored`，`render` 只在传了 release 时追加 `Stopped re-attaching: a, b.` 与 `Not released, ignored: c.`（`ignored` = 不在本会话账本里，或这次写入没落地）。同名再被真实加载一次（`seq >= 水位线`，含恰好等于水位线的下一条事件）即复活、换最新正文；重勾（`release=false`）清掉水位线，下一拍补回；永久不要 → 设置页全局名单（`parseBlocklist`：逗号分隔、小写、大小写不敏感）。**三态与账本**：`judge` 是 `messagesFor` 与 `plan` 共用的唯一判定，行状态 `released`（有水位线且 `lastSeq < cutoff`，压过 `already`）/ `already`（正文在面）/ `pending`（其余）；全局名单命中与空正文不成行；`plan` 返回 `{ session, enabled, standDown, rows }`，按首次出现顺序；`budget` 输出带可选 `skills: [{ name, state }]`（无行不带键），`render` 追加一行 `skills: name (state), …`。**存储**：`plugin/lib/skill-release.mjs` 的 `createSkillReleases` 每会话一份 `{ released: Map }`，落归档 `skills` state 槽（记录 `{ released: { 名: seq } }`，空了由槽主 `state.delete` 删行，表 `session_skills`）；首读水合一次、一条 `serialBySession` 串行链写穿、失败回滚内存副本并答 false、无变化的写不写；读失败那一次按无水位线放行但不缓存（下一次重读），且不在失败的读之上写（答 false）；旧 `{ muted, dropped }` 在 `readRecord` 迁一次：muted 写成水位线 = 迁移时会话的 seq（无效兜底 1），dropped 保留原 cutoff，不覆盖已有项；非有限或不大于 0 的 cutoff 忽略。`registerSkillReleaseService`（键 `adgcSkillRelease`）方法恰为 `plan(sessionId)` 与 `release(sessionId, name, released)`：写成功回最新 plan，写失败或非法 cutoff 回 `null`，未知会话回带 `unknown:true` 的空 plan；`pre-step` 读 `rules` 失败静默按无水位线放行。**面板**：入口是输入框下方的统计条本身，浮层 portal 到 `document.body`；每行 = 勾选框 + 名字 + 状态词（已在上下文 / 待补回 / 已释放），勾选保持补回、取消释放、重勾恢复，点行身同义，无 `×`、无撤销、无类别列；页脚写失败提示、规则一句（`skillLedgerNote`）、开关关行、`standDown` 行；账本取不到只说取不到，不冒充空名单或开关关。**缓存与不变量**：注入消息是普通 surface 节点，暖折叠前缀原样带、冷请求丢弃无妨；不改折叠四件套（R1/I15）、skill 原文不削（R4/R11）；只影响自动补回，绝不删 surface 上已有的正文；不加第 7 个工具；改框定措辞必须把旧句加进 `LEGACY_FRAMINGS`（`stripFraming` 先剥壳防叠层）。**设置页**：组里只有 `reinjectSkills` 与 `reinjectSkillsBlocklist` 两键（不设条数、不分用户/模型类别），名单编辑器见 `docs/design-skill-reinject.md` 的「设置页的名单编辑器」。—— 载体 [机检] `skill-reinject.test` 的「a user /skill invocation is a load with its full body」/「the plugin's own re-injected copy is not a load」/「every re-attached body carries the framing once, verbatim ahead of the body」/「the framing keeps the provenance and says nothing about release」/「a copy minted with an older framing is stripped before the new one is added」/「a skill whose body is on the surface is not attached again」/「a skill whose body is not on the surface is attached without any fold」/「over the force-fold threshold the re-attachment stands down and plan says so」/「a release waterline newer than the latest real load marks the name released and stops attachment」/「a real load at or after the cutoff revives a released skill with its newest body」/「a re-tick (lifted waterline) restores the pending state with no write to the log」、`skill-release.test` 的「the store hydrates once and writes every release change through」/「a legacy muted and dropped record folds into released once, with muted watermarked at the current seq」/「release answers with the fresh plan after the write, and lifting it restores pending」/「an unknown session id answers the empty plan from plan and release alike」/「the remote-methods declaration names exactly plan / release, each a direct invocation」、`skill-reinject-integration.test` 的「the live Remote releases a skill from the pre-step splice, a fresh load revives it, and re-ticking restores it」、`skill-reinject-e2e.test` 的「fold release names stop re-attachment on the next pre-step, and unknown names are reported」/「a fold that fails still records the names it was asked to release」、`skill-warm.test` 的「the warm prefix carries the re-injected skill verbatim (so the session cache still matches)」/「the cold request drops the re-injected skill (no cache to preserve), keeps the real task」、`kernel.test` 的「state.delete consumes the stash and skills slots, and nothing else」、`adgc-store` 的 `skills_slot_round_trips_lists_newest_first_and_deletes`、`client.test` 的「the ledger strip is one control that opens the skill ledger panel」/「unticking a row calls release with the session, name and true; a null write keeps the old list」/「a plan standing down at the fold line says so in the footer」；[人] `docs/testing-guide.md` 的 M-26 / M-27，判据与 T-SK01–T-SK50 见 `docs/testing-guide-skill-reinject.md`（T-SK41–T-SK49 是设置页名单编辑器，真机 M-28）。

18. **R34 · 折前暂存（stash）只带回一次、落地即删、绝不悄悄丢**：`stash` 把文本存进内核第 4 个 state 槽 `stash`（表 `session_stash`，`state.delete` 消费即删行）；保存后首道折叠（`summary.seq ≥ savedSeq`）在下一拍以一条普通 `user` 消息（`source={kind:'dsh-adg-compact', form:'stash-reinvoke', id}`，正文 = `Important info you stashed before the fold:` + 原文逐字）原样重注入；它随 surface 原样进暖前缀（同 R33，不被 `warmPrefix` 过滤）、预热轮不注入；注入后记 `injectedSeq`，其后任一折叠扫过（`summary.seq ≥ injectedSeq`）或该副本已在 surface 上即删行（one-shot），二者皆否（承载它的那一步没落地）则本拍重注入、绝不丢；空串清空；无体量上限、无开关，恒定开启。—— 载体 [机检] `stash-reinject.test` 的「a fold after the save injects the stash verbatim, once」/「once the emitted copy lands on the surface, the row is consumed (one-shot)」/「if the emitted copy never landed, it is re-injected rather than lost」/「a newer fold consumes the stash even without a surface copy」、`stash-reinject-integration.test` 的「the stash tool saves; a fold after it splices the text back verbatim; the copy landing consumes it」、`stash-warm.test` 的「the warm prefix carries the re-injected stash verbatim (so the session cache still matches)」；[人] `docs/testing-guide.md` 的 T-C06（stash 一栏）。

## 生效方式

| 改什么 | 怎么生效 | 怎么复核 |
| --- | --- | --- |
| `plugin/index.js` `lib/` | 宿主重新加载插件（新会话或重启 dsh） | `node --test plugin/test/*.test.mjs`；真机折一次看日志 |
| 配置项（schema 里的键） | 即时生效：插件每次读配置都现取，不用重启 | 同一会话里改一次值，再让一次调用经过它 |
| `crates/**` | `cargo build --release`；内核按 `sha256` 前 12 位 stage 成新副本，下次 spawn 自动换 | `cargo test --release`、`selftest`；真机日志里的副本哈希 |
| `plugin/client.js` | web GUI 刷新页面即生效 | `client.test`；设置页点开看一遍（真页面入口是启动 dsh 终端里那条带 token 的链接，怎么复核见 `docs/testing-guide.md` 的「怎么跑」） |
| `docs/**` | 无需发布 | `check-docs` 退出码 0 |

配置改动是唯一不需要重载的一类：`resolveConfig` 返回的是 getter，读的是宿主当下的值。`binary` 与 `archive` 例外——它们是内核启动参数，改完要重新加载插件。

## Quality Gates

| 检查项 | 载体 | 期望结果 |
| --- | --- | --- |
| 插件用例 | [机检] `node --test plugin/test/*.test.mjs` | 672 通过、0 失败 |
| 回放基线 | [机检] `plugin/test/replay.test.mjs`（含在上面的 `node --test` 里一起跑） | 每段 fixture 的折叠规划与削瘦输出，与冻结的 `*.golden.json` 逐字段一致；红了要解释，有意改动则 `node scripts/replay-bake.mjs` 更新基线并在 PR 写明 |
| 内核用例 | [机检] `cargo test --release` | 102 通过 |
| 内核自检 | [机检] `adgc selftest` | 14 通过 |
| 真机折叠 | [人] `docs/testing-guide.md` 的 M-1 | headless 会话里折一次，再用平台读取器重开该会话，能续接 |
| 设置页更新/下载、内核提示条 | [人] `docs/testing-guide.md` 的 M-8 / M-9 / M-18 | 插件版本与内核版本各读各的；检查更新、下载内核、更新内核、更新插件（非 link 安装）都走通；输入框上方那条提示条两支都走通——没有内核时能装上，内核比插件旧时能换上并真的接管 |
| 文档机检 | [机检] `check-docs.mjs .` | exit 0 |
| 版本一致性 | [机检] `node scripts/check-version.mjs vX.Y.Z`（Cargo / package.json / package-lock / Tag 逐位比对） | exit 0 |
| 图标一致性 | [机检] `node scripts/gen-icon.mjs --check` | exit 0（SVG 与 `client.js` 的 `MARK` 与表逐字一致，位图带 `svg-sha256` 戳且与表相符；README 的头一张图必须指向该 SVG（其后的图只许是 shields.io 徽章），树里除表里两个文件外没有第二份；图变了要 `--png` 重出位图） |
| README 双语一致 | [机检] `node scripts/check-readme-pair.mjs` | exit 0（`README.en.md` 与 `README.md` 的标题层级、各节条目与表格行、相对链接、行内命令逐项对上；英文版除语言切换外没有中文；两版引同一枚矢量） |
| 文档载体与用例数 | [机检] `node scripts/check-doc-claims.mjs` | exit 0（AGENTS/design/testing-guide 引用的 node 用例标题都真实存在；插件/内核/自检三处「N 通过」与源码相符） |
| 发布资产 | [机检] GitHub Actions 的 `release` 工作流 | 四平台 zip + 插件 tgz + npm 包 + `SHA256SUMS.txt` 挂在该 Tag 的 Release |
| 发版顺序 | [机检] `node scripts/check-release-order.mjs` | exit 0（publish job 里建 Release 的步骤排在 `npm publish` 之前；反了就会留下「npm 装得上、内核下不到」的版本） |
| 变更后对抗评审 | [评] 零上下文子代理，按 `docs/testing-guide.md` 的判据逐条挑错 | 无阻断、无严重，一般/建议逐条处置或说明不改的理由 |
| 冷启动三问 | [评] 只读本文件 60 秒：做什么 / 改 X 读哪份 / 怎么算没改坏 | 三问都答得出 |

## 值班细节

- 二进制被占用时只按 PID 杀 `adgc.exe`；不要杀 `node.exe`（那是宿主）。
- 事件顺序是硬契约，不是风格问题：动它之前读 `docs/design.md` 的 FoldRun 状态机与 I13–I17，以及平台的 surface 校验。
- 文案属于行为：提醒措辞会改变模型是否继续干活，改完要在真机上跑一次对照，不能只看单测。
- 停下并升级人的场合：平台的校验与 design 的不变量冲突、需要在会话里改 `system` 头或工具规范值、或者要引入新的日志事件类型。
- **改动放在它合理的位置**：不因为「要重建发行二进制」「要跑 Rust 用例」「要多改一处」这类代价，把改动塞到次要位置或绕过去；代价是流程的一部分，绕开才是技术债。内核默认值改在 `Options::default` 与 server 缺省，配置默认改在 `CONFIG_KEYS`，别用一层去「兼容」另一层的旧值（旧值应随改动一起消失，不留双份真相）。

## 能力边界

- 提供 `ctx.compaction`：薄适配层（`plugin/lib/compaction-engine.mjs`）把官方 CompactionEngine 契约接到与 `fold` 工具同一条折叠路径；`compaction-basic` 整体让位（契约规定每个 context 只加载一个引擎）。接缝包解析不到时引擎不注册，六工具与自动行为照常。
- `/hotfold` 与 `/coldfold` 命令只在宿主提供 `commands` 注册表时就地注册，缺席即静默不注册——六工具与自动行为不受影响。
- 不做请求级成本账（`acp_cache` 那类）；`budget` 只回答占用、归档与保护窗口。
- 不改工具的规范 `value`，只改模型读到的那段文字。
- 设置页清理面板只清两样：本地已删会话的整卷归档（blocks / tool_spill / state / stats / idle / stash / skills / sessions）与用户给定天数之前的工具输出暂存；活会话的块永不删（见 design 的 R24）。
- 健康检查只读：判的是"宿主契约与客户端接线还在不在"（事件名、服务名、Remote 名、6 个槽位 9 个座位、schemastery、接缝包、命令注册表、内核版本与 `selftest`），不判行为（行为归真机 M 用例）、不修复、不发起模型调用；查不了标「无法判定」、没触发过的事件标「尚未验证」；不加定时重查、不加工具与命令。
- 不判断任务做完没做完：何时折由模型或调用者决定。
- 不接管插件生命周期：设置页的插件更新只替换安装副本的发布文件，不改 profile 依赖；开发树拒绝覆盖。内核更新只换 `binDir` 里那一份并重启内核子进程（不碰宿主、不用重启 DSH），也不去 `cargo build` 开发树。内核提示条在有动作的那几拍只有两个出口（点它或叉掉，缺了写「安装」、过期写「更新」），装完／未接管那一拍没有动作、条身也关（I61），从不自己下载——一条提示不是替用户发起 3 MB 请求的许可。
- 不做 `mNNNNN` 消息号寻址：块号 + 行号已经能精确取回原文。

## 过程件

临时文件、试跑探针、真机会话校验脚本、profile 备份一律放 `_tmp/`（已 gitignore，`git check-ignore` 可验）；不进版本控制，也不当文档用。真机验收的临时 `DSH_HOME` 例外，放系统临时目录（工作区外），不要放 `_tmp/`，否则内核按 R6 以工作区受限身份运行。

<!-- dk:begin -->
本仓库有 dk 索引（一行一文件：职责 / 关系 / 契约 / 约束）。
· 找该读的文件：dk_map {task} 按任务查，已知路径就 dk_get {paths}；别搜完才动手。
· 改某个文件前：先 dk_get 看 R（连带要看的文件）与新鲜度；卡 stale 就先重读源码再改。
· 改完：dk_put 写回你改过的文件（F、R 必写；A、S 没有就省）。
<!-- dk:end -->
