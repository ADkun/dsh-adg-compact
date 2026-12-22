---
kind: decision
status: confirmed
topic: skill-reinject
sources: "用户 2026-12-22 /grill-me 第 1–2 轮答复（Q1–Q8 全数拍定）；事实依据：plugin/lib/skill-reinject.mjs（messagesFor / selectSkills / presentSkillNames / latestSummary / shadowedSeqs 的数值 hull）、plugin/client.js 的 SessionStatsDock 与 statsLine 与 STATS_MIN_PAGE_WIDTH=640、plugin/lib/idle-warning.mjs（会话 state 槽 + Remote 的既有模式）、plugin/index.js 的 agent/pre-step 注入点与 skillReinject.observe"
updated: 2026-12-22
---

**结论**：会话内屏蔽某条 skill 的自动补回，做成「本会话技能补回白名单」——统计条那串 `折 x 裁 y 压 z` 整条可点（尾部常驻 ▾），点开是稳定名单：勾＝允许本会话自动补回，取消＝本会话不再补回，取消只影响之后的折叠。名单由日志派生（**本会话加载过的全部** skill——还在上下文里的、被折走待补回的、已补回的都算，按名去重、单调只增），屏蔽集合落会话 state 槽；面板与注入共用一份判定函数；条上不加角标。

## 语义（Q1，用户改写了我的推荐）

- 名单＝「将会在下次被补回的」∪「已经补回过的」去重：**一旦某条 skill 进入过本会话的补回候选，就永久留在名单里**。所以它是名单，不是某一拍的快照。
- 由此自灭了我原本担心的「屏蔽项从池里消失、撤不回来」：屏蔽项永远是名单里的一行。
- 两层名单是「与」：设置页 `reinjectSkillsBlocklist` 命中者**不进**本会话名单（它从没成为本会话候选），那个开关归设置页。面板里出现的每一行，都是会话层真能决定的。
- 名单从日志派生、与开关无关：折叠当时重注入即便关着，被折走也算进过候选。

## 存储与入口（Q2/Q3）

- 屏蔽集合落会话归档的 state 槽（与 `stats`、`idle` 同层）：会话删了自然消失，插件重载、隔天续接都还在；刷新页面不丢。不写回全局配置，不做晋升、不在会话结束时弹问（Q8）。
- 入口＝统计条整条可点，字不动、尾部常驻 ▾、悬停底色亮一档、title 换成面板说明；≥640px 的现状不动，窄屏不另开第二道门（那条本来就不显示）。

## 面板（Q4/Q6/Q7）

- 轻量勾选清单，不沿用设置页的 chip+搜索：一行标题（`本会话技能补回白名单 · N 条`）、每行「方框 + 名字 + 来源 + 状态短词」、超 8 行滚动、页脚「已屏蔽 N 项 · 全部恢复」。Esc / 点外面关闭；打开读一次，勾选后用写回结果重画，不轮询。
- 状态短词只有三个：`已补回`（正文已在上下文里）、`待补回`（下一拍会补）、`本轮没轮到`（名额或压力）。屏蔽行显示 `已屏蔽`。词由与注入同一份判定算出，所以不会撒谎。
- 排序＝进入名单的时间正序，最近进入的最下面；**勾选不改变行位置**（行在指针下跳动比省一次滚动更贵）。超 12 条时标题右侧浮出行内筛框（按名字子串），否则不占高度。

## 红线

- 面板与注入共用一份判定（配置屏蔽 → 类别开关 → `reinjectSkillsMax` 名额 → 已在 surface → 压力 `forceFoldAt`）；各写一份就漂，勾选框开始骗人。
- 只动「自动补回」这一步：不改折叠四件套（R1/I15）、不碰全局配置、不削工具结果（R4/R11）。文案只能写「不再自动补回」——模型自己再调 `skill`、用户再敲 `/名称` 照旧。
- 同一条 skill 在暖折叠里仍须原样进入前缀（R33 的缓存不变式不受这里影响）。

## 代价与尚未验证的

- 新增 remote 读写方法要进 `health.mjs` 的 CONTRACTS/CHECKS 与 `client.test` 的接线断言；zh/en 各十几条文案；`docs/design.md` 的 R33 与 `AGENTS.md` 第 17 条各加一节；`docs/testing-guide.md` 加一条 M 用例。
- 读名单要扫日志：首次整扫、之后只扫新事件，缓存挂活会话上；打开先画壳。
- **2026-12-22 修正**：初版只扫 `compaction/summary` 的 shadowed span，等于只列「已经被折走的」，刚用过还没折叠的 skill 看不见——屏蔽永远慢一轮（折叠那拍已经补回来了）。真机现场与证据见 `findings/panel-pool-misses-uncollapsed-skill.md`；现已改为扫全部事件，注入路径未动。
- **已实现（2026-12-22）**：`plugin/lib/skill-reinject.mjs` 的 `poolFor` / `judge` / `plan`，新模块 `plugin/lib/skill-mute.mjs`（服务键 `adgcSkillMute`，三方法 `plan` / `mute` / `clear`，槽 `skills`），`plugin/client.js` 的统计条入口与浮层，健康清单两个 key 数组同步。持久化依赖内核新增第五个 state 槽，见 `kernel-state-slot-closed.md`。
