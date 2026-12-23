---
title: dsh-adg-compact 回放基线
owner: adg
status: current
last_reviewed: 2026-12-24
---

# 回放基线

真实、脱敏的会话经内核回放，钉住确定性行为——一段折叠挑哪一段、为什么拒、削瘦削掉多少字节、暂存到哪个块号——而不是笔记写得好不好。它补的是三层证据里的机检那一层：单测用玩具表面钉规则，回放用真实表面钉「换了个真实会话还一样」。

## 怎么跑

回放随 Node 单测一起跑，没有单独的常驻流水线：

```sh
node --test "plugin/test/*.test.mjs"    # 含 replay.test
```

每段 fixture 的折叠规划与削瘦输出，必须与冻结的 `plugin/test/fixtures/replay/<name>.golden.json` 逐字段一致。

## 何时看、红了怎么办

改到折叠规划、工具输出瘦身、或任何改变模型可见体量的实现，就必须看回放的 diff：

- **无意的红**：这是缺陷，把代码修到回放重新变绿。
- **有意的行为改动**：重出基线并在 PR 里写明为什么。只改代码、fixture 不变时用 `REPLAY_UPDATE_GOLDEN=1 node --test plugin/test/replay.test.mjs`（从现有 fixture 重算 golden）；要新增或重造 fixture 才走 capture→bake（`bake` 缺任一 raw 会非零退出，防呆）。基线由**做这次改动的提交者**更新，那是他的举证。
- 纯文档、纯 UI、非折叠/瘦身改动：可忽略回放。

## 抓取与脱敏（一次性，手动）

fixture 从本机真实会话抓一次、脱敏、冻结；之后所有人（含 CI）跑的都是这份固定输入，测试从不读本机会话。

```sh
node scripts/replay-capture.mjs <session-id>     # 读会话日志 + 归档，落 _tmp/replay-capture/*.raw.json
node scripts/replay-bake.mjs                     # 脱敏（同长同形、token 不变）→ 写 fixture + 冻结 golden
```

- 会话日志是 `~/.dsh/sessions/<ws>/<id>/session.v4.jsonl.zstd`；Node 26 的 `zlib.zstdDecompressSync` 原生解。
- pre-slim 原文在插件归档 `sessions.sqlite` 的 `tool_spill` 表：按会话 hash 取其下最大的若干行，`block_id` 即其主键，`payload-spill/<id[1:3]>/<id>.zst` 解 zstd 取回。
- 脱敏保留长度、换行、空白、标点与 ASCII 字符类别（拉丁→`a`／`A`、数字→`0`、CJK→`中`），token 估计与削瘦切法在脱敏文本上不变；每个节点的消息 id 改写为合成 `n<序号>`（plan 逻辑不读它）。非拉丁字符（希腊字母、箭头、全角标点等）与路径形状（`X:\…`）原样保留，但字母数字已替换、内容不可逆。
- **原始会话只进 `_tmp/`，用完删**；进库的只有脱敏 fixture 与 golden。

## 用例

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-RP01 | 折叠规划回放 | fixture 节点经 planWire（与 fold 同一份 plan 请求）→foldVerdict，lower/upper/tokens/messages 与拒绝原因同 golden | — | `replay.test`「plan replay matches the golden verdict」 |
| T-RP02 | 工具输出瘦身回放 | pre-slim 原文经内核 slim，mode/before/after/char_cut/block_id 与模型可见文本哈希同 golden | — | `replay.test`「slim replay matches the golden slim」 |
| T-RP03 | 基线完备 | 每个 fixture 都有 golden，缺了算失败不算跳过 | — | `replay.test`「every fixture has its golden, none skipped」 |

起步集（`plugin/test/fixtures/replay/`）：`small-no-fold`（无折叠、整面可折、带真实工具输出）、`small-note-merge`（面带旧笔记、其后仍有可折段）、`small-too-small`（有笔记但可折段不足阈值）、`fully-folded`（折尽、只剩系统提示与笔记）、`big-multi-turn`（长多轮、早折、其后大段表面）、`big-skill`（多次折叠、面带技能／暂存重注入正文，兼验多折 surface 重建与结构化无损收缩）。

## 已知边界
- **token 口径**：回放用插件 estimator 的字符回退（离线无宿主 meter），钉的是 estimator 口径下的 plan；真实 meter 的估值变化不会被回放反映（fixture 存冻结 token）。
- **openTurn**：fixture 均抓自会话静止态（openTurn=null），mid-turn「保护最新任务」路径由 `fold-e2e`／`plan` 单测覆盖，回放不覆盖。
- **surface**：按事件自带的 `surfaceOp`（append／replace startSeq..endSeq）位置回放，已与平台 `foldSurface` 逐 seq 对拍一致（6 段 EXACT_EQUAL；0b2c48c0 224 节点/1 系统、af15bcf3 120/1），每个 fixture 恒定 1 个 system 头；`replace` 端点缺失即抛错（同平台 `replacementRange`），不静默跳过。
- **消息投影**：无 image／offload 等消息投影的重建（现有 6 段均无，若出现需补 `deriveEventMessage`）。
- **脱敏覆盖**：只精确脱敏 ASCII 拉丁／数字／CJK；非拉丁文字（如西里尔、带音标姓名）若出现会原样留存——从非英文会话抓取前需人工复核。
