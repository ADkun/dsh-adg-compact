---
kind: decision
status: confirmed
topic: skill-reinject
sources: "用户 2026-12-19 /grill-me 第 1–3 轮答复；事实依据见同目录 dsh-skill-log-shapes.md；kernel 保护规则 crates/adgc-core/src/plan.rs；暖折叠前缀 warmPrefix 见 plugin/index.js（逐条原样、不过滤不改写）；冷折叠过滤 replayMessage/wantedInReplay"
updated: 2026-12-19
---

**结论**：折叠后重注入 skill 设计定稿（第 1–3 轮）——粘性、标准+PTC 都识别、注入 &lt;skill_content&gt; 原文、新配置分组、按“用户优先/用户最早/模型最新”取前 N、所有折叠路径含子代理都注入；机制=每步对账、正文取日志快照、压力护栏；注入是普通 surface 节点，暖折叠原样带上（护缓存）、冷折叠丢弃。

## 第 1 轮（语义与范围）

- Q1 持续性：**粘性**——重注入副本算一次加载，下次折叠区间再扫到再注入；一旦加载就每次 fold 后都在场，直到会话结束或被上限挤掉。
- Q2 识别范围：**标准 + PTC(run_code) 都算模型加载**。用户→user/message source.kind=skill-invocation；模型→顶层 skill 工具结果 / tool/ptc-dispatch。
- Q3 注入内容：**整段 &lt;skill_content&gt; 原文 verbatim**，不加引导语。
- Q4 设置页：**新增配置分组**。
- Q5 上限口径：条数=去重后不同 skill 个数，0=不限。
- Q6 触发范围：**所有折叠路径都注入**。

## 第 2 轮（机制与时序）

- Q1 淘汰方向：保留最早 N（第 3 轮细化为排序规则）。
- Q2 注入机制：**每步对账**——读最近一次 compaction/summary 的 shadowedSeqs，取其数值 hull（min..max）扫区间内全部原始事件（含 tool/ptc-dispatch 等嵌套事件）找 skill，凡不在即将发送 messages 里就补（幂等、resume 自动补齐；按 compactionId 记忆化避免每步重扫大区间）。**不能把 shadowedRange 的 start/end 当数值区间**：它按 surface 位置排序、start 可能大于 end，会漏掉 seq 落在 start 外、确被折走的 surface skill（2026-12-19 实折暴露：漏补 tdd/execute-framework，见 findings/skill-reinject-shadowedrange-miss.md）。
- Q3 去重与类别：按名去重、取最近一次加载版本；类别=窗口内有用户调用即归用户。
- Q4 可见性：**不加引导语**；注入是普通 surface user/message（source.kind=dsh-adg-compact, form=skill-reinvoke, name, category）。
  - **暖折叠（关键纠正）**：`warmPrefix` 逐条原样带上全部 surface 节点、**不过滤不改写**（掉一条/改一字，前缀缓存就断在该处）。所以注入消息必须原样留在暖请求里——**绝不为了“摘要器不吃”把它剔出暖请求**，否则毁掉本插件缓存复用的根本设计。代价：暖折叠笔记可能含 skill 摘要（可接受）。
  - **冷折叠**：无缓存可保，既有逻辑把注入类 user 消息（不在 CARRIED_USER_KINDS）丢掉，正好省 token，不影响。
- Q5 正文来源：**日志快照**（不重读盘）。
- Q6 压力护栏：本步已超 forceFoldAt 则本次不注入、留待下一拍。

## 第 3 轮（收尾）

- Q1 上限排序（定稿）：**用户优先 → 用户内按最早 → 模型内按最新，取前 N**。（比“最早”更贴合“用户调用的更需重注”。）
- Q2 配置键名（我定）：`reinjectSkills`(bool,默认 true，总开关) / `reinjectUserSkills`(bool,true) / `reinjectModelSkills`(bool,true) / `reinjectSkillsMax`(number,min 0,默认 0=不限)；分组 label=`skill`，位置 idle 之后、storage 之前。
- Q3 子代理：**纳入**（subagent 会话同样重注入）。
- Q4 见第 2 轮纠正。

## 红线候选（实现须守）

- **注入消息作为普通 surface 节点必须原样进入暖折叠前缀**（warmPrefix 不过滤不改写）；绝不从暖请求剔除/改写注入消息，否则前缀缓存断在该处、违背 warm 折叠的省钱设计。冷折叠丢弃它无妨。
- 不改折叠四件套（R1/I15）：注入走 pre-step decision.messages，不 append 到 compaction 序列。
- skill 原文不削（R4/R11）：注入是 user 文本、非工具结果，slim 不碰。
- instruction-diff 去重（R29）不受影响：注入消息带稳定 source、只在缺失时注入一次。
