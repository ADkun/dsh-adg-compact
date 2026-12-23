---
kind: knowledge
status: tentative
topic: penro-loop
sources:
  - "https://github.com/muzhi-xie/penro-loop（main，package v1.2.0，commit 046baf3）"
  - "https://arxiv.org/abs/2612.27532（Xiangjin Xie，2026-12-16，19 页）"
  - "penro 源码 src/context-policy.ts、src/presets.ts、integrations/dsh.ts、scripts/verify_paper_v1_invariants.ts"
  - "本仓库 docs/design.md（FoldPlan / merge_notes / R9 / R3）、docs/roadmap.md、AGENTS.md 红线、crates/adgc-core/src/prompt.rs"
  - "2026-12-24 用户先判折叠代码已成熟、后改判：常设回放台照建（此前「暂缓」作废）；设计与接线进行中"
updated: 2026-12-24
---

**结论**：Penro Loop 是与本插件同宿主（DSH）、同接缝的缓存经济学上下文控制器，但建立在相反前提上（运行时按 cache 费率算期望收益）；整控制器照搬会推翻本插件「不做请求级成本账」的边界。逐项筛完只剩「录制会话回放＋冻结断言台」这一个可考虑项；2026-12-24 用户先判折叠代码已成熟、一度定「暂缓」，随后明确改判**照建常设回放台**（"常设回放台可以做"），并把「何时用／何时不用」的触发规则接进验证流程使其赋能之后的提交。设计与接线进行中（grill 逐层敲定，未落代码）。

## 它是什么
- 训练免费的「上下文自管理」：运行时估「整理这段值不值」，发建议，模型决定折哪段、留什么。三层：纯盘点 / 纯经济学决策 / 纯渲染+连续删除护栏。
- DSH 侧与本插件几乎同构：surfaceOp 替换、agent/pre-step、tools/post-execute、/penro 命令、footer 胶囊、freeze；三档 preset。

## 核心思路（已读源码核对）
- `C_fix=L+κo·O+κr·S`；选段 `k*=argmax_k[τ·(1−r̂)·D_k−Ê_k]`；两闸（累计携带成本 + `maxPaybackCalls=max(20,round(3τ))` 前瞻回本）；urgent / cliff 两阀。反直觉论断：100% 缓存命中 ≠ 便宜。

## 与本插件的关键冲突（不能整搬）
- design「不负责」/ roadmap「明确不做」已定案「请求级成本账（acp_cache）」出范围；红线 R3 影子计价用启发式、不用路由价。本插件读得到 usage，缺的是「每条路由价格」。

## 决定建：常设回放台（用户改判，设计已敲定，未落代码）
| 候选 | 判断 | 说明 |
| --- | --- | --- |
| 录制会话回放 + 冻结断言台 | 建（常设） | 量确定性行为（挑哪段／拒什么／省多少／削多少），非笔记质量。读本机真实会话→脱敏 fixture 进库→回放 plan／slim→冻结断言。 |

**grill 敲定（2026-12-24，用户对 Q1–Q7 逐条「可」）**
- Q1 跑在 `node --test`（release.yml 的 verify 本就跑它，天然进 CI、零新流水线）。
- Q2 v1 覆盖＝折叠规划（lower/upper/tokens/拒绝原因）＋工具输出瘦身（slim 字节/块号）。
- Q3 基线＝当前代码在 fixture 上生成快照、人审后冻结为「黄金基线」，关键拍另加硬断言。
- Q4 触发规则＝「改动相关性＋红绿处置」：动折叠/瘦身/模型可见体量→必须读回放 diff 且红了解释；纯文档/UI/非折叠→忽略；有意的行为改动→更新基线并在 PR 说明。落 `AGENTS.md` Quality Gates 一行＋`docs/testing-guide.md` 一节。
- Q5 fixture 起步 3–5 段：小会话/10 万级多轮/超大工具输出（测瘦身）/含旧笔记走 merge_notes/带 skill 或 stash；真实会话同长同形替身脱敏、token 数不变，工具输出留代表性样本并设上限。
- Q6 提交 `scripts/replay-capture.mjs`＋`scripts/replay-bake.mjs`＋脱敏 fixtures；原始会话只进 `_tmp`，用完删。
- Q7 不建 SKILL（AGENTS＋testing-guide 足够）。
- 基线更新负责方＝**做那次有意改动的提交者**（在其 PR 里更新基线并说明）。

**落盘设计（定案）**：fixture＝输入（`plugin/test/fixtures/replay/*.json`：节点列表含冻结的 bytes/tokens/turn/step/tool 配对/checkpoint；slim 单元的 pre-slim 原文；cfg），golden＝输出基线（`*.golden.json`：plan 的 ok/lower/upper/tokens/messages/reason/need；slim 每单元 mode/before/after/char_cut/block_id/模型可见文本）。回放跑真内核（同 fold-e2e）；token 用 bake 时冻结值，回放不依赖 meter，确定性。

**抓取技术事实（2026-12-24 实测，纠正旧假设）**
- 会话日志＝`~/.dsh/sessions/<workspace-slug>/<id>/session.v4.jsonl.zstd`：zstd 压缩的 JSONL，线性事件带 `seq/type/data`（session / turn/start / step/start / system/message / user/message / assistant/message / tool/call / tool/result / tool/ptc-dispatch / compaction/* …）。Node 26 `zlib.zstdDecompressSync` 原生可解，无需外部 zstd。
- 插件归档＝`~/.dsh/state/dsh-adg-compact/archive/sessions.sqlite`（node:`sqlite` 的 `DatabaseSync` 可只读打开）：`blocks`（fold）＋`tool_spill`（kind=tool，实测 394 行）存原文（zstd 在 `archive/payload-spill`、`payload`）；`sessions` 表 hash↔raw_id。
- **纠正**：JSONL 的 `tool/result.message` 只有 `content`（模型所见、已削）／`toolCallId`／`source`，**无 `value` 字段**——被裁前原文不在日志里。pre-slim 原文在 `tool_spill`，其 `block_id` 就嵌在已削内容的 `[unfold bXXXXXXXXXXX …]` 标记里：capture 从内容抽出 block_id → 按 id 取原文。R4 的 `value` 是平台内存字段，不落 JSONL。
- 结论：离线抓取可行（zstd＋sqlite 均原生），无外部依赖。

## 已撤回 / 不建议
- **暖折后缀失效成本：撤回（前提错）。** 本插件 FoldPlan=[lower,upper)，upper 恒落在受保护最新回合前；replace 把 lower..upper 换成小笔记，作废后缀只「笔记＋小尾巴」，与 lower 多靠前无关（Penro 的「折前缀子集、保留 k+1..n」几何不适用）。R9 / merge_notes 已内建缓存意识。
- **笔记保真清单：不做。** 内核 prompt.rs BODY 已实质覆盖五点；论文对 fidelity prompt 唯一直接对照是负结果（Flash 1M 46.3）。
- **上下文时光机 / 瞬态 phase map / 经济化转存阈值 / freeze 开关：不做。** 分别撞「扁平只增归档+无版本树寻址」「段由内核算」「需价格撞 R3」「自动动作已可配置中和」。

## Penro 反向给本插件的两处佐证
- §4.4 free→stage-only guidance 通过阶段 2.25→4.25 / 1.75→2.25，背书 R27「软提醒只问大阶段」。
- 式(9) 跨模型摘要约 82× 成本；本插件 summaryModel 只用于冷折叠已避开。

## 实现（2026-12-24，v1 已落地并跑通）
- 新件：`scripts/replay-capture.mjs`、`scripts/replay-bake.mjs`、`scripts/replay-core.mjs`、`scripts/replay-lib.mjs`；`plugin/test/replay.test.mjs`。`plugin/lib/plan.mjs` 抽出 `planFields`/`planWire`（fold、budget、回放共用一份 plan 请求，不再各拼）。
- 起步 fixture＋golden 于 `plugin/test/fixtures/replay/`：`small-no-fold`（无折叠整面可折、带真实工具输出）、`small-note-merge`（面带旧笔记、其后可折段）、`small-too-small`（有笔记但可折段不足阈值）、`fully-folded`（折尽）、`big-multi-turn`（长多轮早折）、`big-skill`（多次折叠＋面带技能/暂存重注入正文，兼验多折 surface 重建与无损结构化收缩）。
- 验证：`replay.test` 3 通过（plan / slim / golden 完备）；改 golden 的 lower 一次确认回放会红（非空断言）；`plan.test` 11、`fold` 套件、`fold-e2e` 24 全过（含 budget 的 merge_notes 断言）；`check-doc-claims` 620/102/14 OK；`check-docs` 0 ERROR。文档：AGENTS Quality Gates 一行＋`docs/testing-guide.md` 指针（守 300 行预算）＋子指南 `docs/testing-guide-replay.md`。
- 对抗复核（零上下文子代理）抓到 **BLOCKER**：原 `reconstructSurface` 只按 compaction 的 shadowedSeqs 重建，忽略事件自带的 `surfaceOp`（append / replace startSeq..endSeq），导致多系统头（big-skill 28 个 system 节点、big-multi-turn 4 个、plan 跨度全错）。已改为按 `surfaceOp` 位置回放（replace=区间 splice），并让 `deriveEventMessage` 丢弃空内容 system/developer/assistant；与平台 `foldSurface` 对账一致（0b2c48c0 224 节点/1 系统、af15bcf3 120/1），6 段全部重抓重烘，现每段恒定 1 个 system 头。另修 bake 缺 raw 非零退出、子指南订正（askPlan→planWire、block_id 取法）＋补「已知边界」。
- 第二轮零上下文对抗复验（agent-3，用平台 `@deepseek-ai/dsh-session` 真实 foldSurface/deriveEventMessage 逐 seq 对拍）：6 段 EXACT_EQUAL、变异变红、密闭、数值自洽、文档属实——**可发，阻断 0／严重 0**。处置两「一般」：deriveEventMessage 对齐平台（只丢 content 长度 0，不再「无非空 text」）；fixture 的 message id 于 bake 改写合成 `n<i>`。三「建议」：replace 端点缺失由静默 continue 改为抛错（同平台 replacementRange）；无 image/offload 消息投影→记已知边界；脱敏只覆盖 ASCII 拉丁/数字/CJK、非拉丁与路径形状原样不可逆→子指南据实写明。
- 抓取实测纠正：JSONL 的 `tool/result.message` 无 `value`；pre-slim 原文在归档 `tool_spill`，block_id 嵌在已削内容的 `[unfold bXXXX …]`（详见上节）。脱敏保长度/换行/字符类别，token 与切法在脱敏文本上不变。
- 未覆盖/后续：skill/stash 形状已由 `big-skill` 覆盖（无独立「仅 stash、未折叠」fixture，价值低）；slim 只快照内核裁切结果（mode/before/after/char_cut/block_id/文本哈希），未单独钉 renderCutMarkers 的标记模板；本机全量 `node --test` 10min 超时（跑过关键子集），全量由 CI 跑；token 用 estimator 回退（无宿主 meter），openTurn 全为 null（只抓静止态）。原始会话已从 `_tmp` 清除，只进库脱敏 fixture＋golden。
## 证据与不确定
- 已确证（源码/论文 + 程序化断言 16/17）：成本模型、两闸、选段、三层、接缝、preset、回放脚本、受保护锚点与墓碑；ingress offload 对 bash 是经济阈值（读文件仍硬顶）。
- 论文收益 128K −19% / 272K SWE −41% / 1M −90%；反面信号 Flash 默认回退、2× 阈值才回升。
- v1 已落地并跑通（见「实现」）；仍待：skill/stash 形状 fixture、零上下文对抗子代理复核；真机不适用（本工具是机检层）。
