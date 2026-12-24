---
kind: finding
status: confirmed
topic: fold-cache
sources: "真机路由与用量：~/.config/magpie/routing/2026-12-24.jsonl（id 1798048445140/141/142）、~/.config/magpie/usage.jsonl（providerAccount/up_parts/host/client_ip）、~/.config/magpie/masking/2026-12-24.jsonl；会话日志 C:/Users/adkun/.dsh/sessions/--C-Users-adkun-Documents-deepseek-harness-default-workspace--/session-909e177e-a3fe-4455-b6b0-5c1ae5582cfb/session.v4.jsonl.zstd（seq 11/12-17/22-93/100/104/107-110）；283 次折叠聚合 _tmp/fold-cache-040/allfolds.csv（correlate.cjs 把会话日志 compaction/summary 与路由按 in/cR/时刻匹配）；上游复现 _tmp/fold-cache-040/_gate.mjs/_realmessages.mjs/_fullflat.mjs/_hdr.mjs/_timing.mjs/_det.mjs（经 127.0.0.1:3425 即 magpie→codearts）；dsh 0.4.0-alpha.1 源码 dsh-llm-deepseek/src/adapter.ts:173（x-deepseek-harness-compact）、dsh-llm/src/content.ts:366 projectToolUpdates、dsh-session-store/src/index.ts:583 deriveMessages；2026-12-24 实测"
updated: 2026-12-24
---

**结论**：codearts 的前缀缓存没有把「会话已缓存的前缀」供给 fold（摘要）请求——不是插件的消息构造 bug，也不是 0.4.0-alpha.1 的回归（12-13 起每天 50-80%，0.4.0 前 64% 后 70%，无台阶）。同一会话、同账号、同 conv、同 host/client_ip，紧邻一发普通请求 cR≈80k 命中，4 秒后 fold 只命中 256-1024 token 的固定小前缀（59 次未命中里 52 次 <1.5k），且 54/83 次未命中的前一发刚命中过。warm fold 的核心假设（warmPrefix = 会话实时请求的缓存前缀）在 wire 上成立：真实 909e 头部（seq11 系统 + seq12-17 注入 + seq100）经真实网关复测，[head, ASK] 复用 98%；整段 76k 真实内容 [pre, ASK] 复用 99%。故问题在 codearts 上游（该会话前缀只落在其集群的部分分区，fold 请求约 2/3 落到冷分区），magpie 侧已做对（同 conv affinity、同账号、同 ep/host/client_ip）。

## 证据
- **个案 909e（canonical）**：1798048445141（live, 05:09:50）in=119 cR=80256 命中；1798048445142（fold, 05:09:54，+4s）in=80252 cR=896 未命中。providerAccount 同为 iam::01a14b04…hid_emfnm4h6m6gh8mw、host/client_ip/ep（/v1/chat/completions）/request_type(stream) 全同、affinity 同桶（bucket 记 cacheRead=80256, kept:true, why:cache）。fold 的 shadowedRange={12,93}，warmPrefix=[seq11..93]+ASK；141=[seq11..93]+seq100，共享前缀 [11..93]。
- **形状即复用**（真实网关 codearts）：同前缀换尾（复刻 fold 形状 [prefix]+ASK 替换 [prefix]+短 user）→ 96-99% 复用（_gate B=96%、_realmessages R3=98%、_fullflat F3=99%）。⇒ fold 尾部/形状不破坏前缀缓存。
- **聚合**（283 次折叠，allfolds.csv）：codearts n=90 miss=59（66%）；workbuddy 14%、scnet 7%、officeace 0%、monkeycode 0%。codearts MISS 的 cR：52/59 <1.5k（256/640/896/1024 固定小值），20-60k 仅 6 次、5-20k 1 次；HIT 的 cR 全部 ≥54784。prevHIT→foldMISS=54 次、prevHIT→foldHIT=30 次（上一发命中也救不了 fold）。间隔分桶（1-3s/3-8s/8-20s/20-60s）miss 均占多数 ⇒ 与间隔无关。
- **时间线**（codearts fold 按天 miss）：12-13 73%、12-14 80%、12-15 100%、12-16 67%、12-17 56%、12-18 67%、12-19 56%、12-20 50%、12-21 0%(n=1)、12-22 50%、12-23 70%、12-24 n=20。BEFORE(<12-23)=45/70(64%)，AFTER=14/20(70%) ⇒ **无 0.4.0 台阶**。
- **上游复现（经 127.0.0.1:3425 = magpie→codearts 真实缓存）**：同内容重发=100%（_gate A2、_fullflat F2）；1 字节 tools 差=0%（toolcache.mjs）；立即跟发（0ms）fold-like=96%、300ms=96%、4s=96%（_timing）⇒ 无缓存写传播滞后；带上 dsh 的 x-deepseek-harness-compact: 1 头（adapter.ts:173，purpose==='compaction' 才加）的 fold-like=96%（_hdr B/C）⇒ 该头不改变 codearts 缓存；PII/路径内容重发=99%（_det D2）⇒ 脱敏确定性、非字节漂移；生成参数 max_tokens/temperature/reasoning_effort/stream（envelope.mjs）均不影响命中。
- **排除**：projectToolUpdates 保底分支（全部折叠会话零 developer/message，scan_dev.cjs）；magpie 脱敏非确定（上）；账号切换（141/142 同账号；账号2 全量仅 39/2425 次，且属 failover 路径）；旧推测的 -21B/-1B「序列化字节差」为 **up_parts 测量噪声**：同一静态 system 消息在连续命中的普通请求上 up_parts.system 在 96979-97327 摆动（±350B）、tools 在 4843-4861（±18B）⇒ 该指标不足以支撑字节级结论（且 1798048445140 的 400 记录 up_bytes=2×plain_bytes，进一步证伪其精确性）；prompt.parts 的 -24/-45/-6/-10 等 token 差亦为分段归属噪声（与 up==plain、内容复用矛盾）。

## 归因与边界
- **插件侧：无 bug，无需改**。warmPrefix（plugin/index.js:1563）与 deriveMessages（dsh-session-store/src/index.ts:583）用同一 deriveEventMessage、同一 projectedMessages，逐 seq 一致；fold 的 wire 头与 live 的 wire 头在消息/系统/工具上同源。复现已证该内容可复用。
- **magpie 侧：已做对**。affinity 按 conv 同桶、同账号、同 ep/host；脱敏确定。
- **上游（codearts）**：同一会话前缀只在其集群的部分分区可用；fold 请求约 2/3 落到冷分区（未命中即 256-1024 的固定小前缀 = 通用开场，而非该会话前缀）。本地日志看不到 codearts 内部节点/一致性键，无法再定位到具体机制；但「同账号同 conv 同内容、上一发刚命中、fold 仍 896」只能由 codearts 侧解释。
- **未做**：未解码 ~/.config/magpie/redact-sent（格式未知，仅作旁证源）；未在 magpie 与 codearts 之间再架抓包层（需重启网关、影响在用会话，收益低——内容复用已由真实网关直测证明）。

## 2026-12-24 独立复核（用户追问「是不是统计逻辑坏了」与「升级前 99% 升级后未命中」）
- **显示/统计逻辑正确且近期未变，不是 bug**：`cacheRate = cacheReadTokens/(inputTokens+cacheReadTokens+cacheWriteTokens)`（`plugin/client.js` 的 `cacheRate`，最早可追溯到 `b1a269b`，早于 `package/`→`plugin/` 改名），「未命中缓存」当时是 `client.js` 的 `newsCacheMiss` 常量（2026-12-24 已移除该常量、压缩条改为一律如实显示「缓存 X%」，详见文末「显示口径变更」）；条上显示的是折叠这次摘要请求自身的 `summary.usage`（`plugin/index.js` 把 `chunk.type==='usage'` 的 usage 交给 `news-service.prepared`）。0.4.0 兼容提交 `677e8bb fix(host): 兼容 DSH 0.4.0-alpha.1` 只放宽 `engines.dsh` 上界（`<0.4.0-0`→`<0.5.0-0`）并改 health/TESTED_DSH，**未触碰 usage/缓存采集**。网关 `routing` 里 10:51:16 折叠 `cache_read=896` 与 codearts 实返一致 ⇒ 显示的是真值。
- **「升级前 99% / 升级后未命中」的真正原因＝折叠的 provider 构成翻转**（`_tmp/fold-cache-040/allfolds.csv` 283 次，按 UP=2026-12-23T20:13:39Z 切分；miss＝该次 rate<60% 或 cR<2k）：
  - 升级前 n=271：workbuddy 118（miss 14%，中位 cR 133632）、scnet 59（miss 7%，中位 150784）、officeace 4（0%）、monkeycode 4（0%）——折叠大多命中 86–100%；其中夹着 codearts 79（miss 63%，中位 cR 1024）。
  - 升级后 n=12：codearts 11（miss 82%，中位 cR 20864）、workbuddy 1（miss 100%，cR=0，疑 cR=0 误配，n=1 忽略）。
  - ⇒ 用户的折叠从 workbuddy/scnet（高命中）整体挪到 codearts（低命中），于是缓存条从「缓存 86%+」变成「未命中缓存」。**codearts 的折叠缓存升级前就已坏（miss 63%）**，只是此前折叠多半不跑在它上面。
- **codearts 为何折叠低命中**：仍沿用本文件主结论的「分区/节点亲和」——fold 是 `purpose='compaction'` 的旁路请求（`sentBy:plugin`、独立 `llm.stream`），被发到没有该会话前缀的冷分区；同账号同 conv 下命中折叠可达 cR=338432，说明内容/形状无过（真实网关复测 96–99%），落冷分区才掉到 256–1024 或仅 system(20864)。
- **澄清（暖折叠与「provider 构成翻转」不是一回事，别混）**：模型主动调的 fold 走暖折叠；`makeWarmOptions`（plugin/index.js:1685-1706）把会话的 `...route`（provider/model/effort/temperature）整段展开、带上 `header.tools` 与 `sessionId`、消息用与宿主同源的 `deriveEventMessage`，故暖折叠**恒用会话同一 provider/model**（本会话 10:50:46 与 10:51:16 同为 codearts/deepseek-v4.1-flash-1017、同账号）。上文「provider 构成翻转」指会话整体的 provider 随时间从 workbuddy/scnet 迁到 codearts，暖折叠忠实跟随，并非折叠与同会话请求用了不同模型。⇒「同模型、同字节前缀、同 conv 却 miss」进一步坐实是 codearts 侧未把该前缀缓存供给这次请求（节点/分区），而非模型不一致。字节层面：`warmPrefix` 逐条 `deriveEventMessage`、尾接一条 ask 让头部与缓存请求保持 byte-identical（注释 1552-1557、1612-1616）。
- **按天复核（回答「更新后是不是每次都未命中、还是注意力偏差」）**：283 次折叠按天拆，用压缩条真实口径（rate=cR/(in+cR)，<60% 才写「未命中缓存」）。未命中率随当天折叠落在哪个 provider 摆：workbuddy/scnet 占多数的日子 0–9%（12-20 workbuddy19→4%、12-21 scnet10→0%），codearts 占多数的日子 50–65%（12-13 50%、12-18 57%、12-19 65%、12-23 54%）。⇒「codearts 折叠必 miss、其它 provider 基本 hit」逐日成立，非 0.4.0 引入。**转折点确实在更新那一下**：UP 前最后几次 12-23T19:09/19:13 是 scnet 99.7% 命中，UP 后首批 20:21/20:47 立刻 codearts 0.6–2.2% 未命中，provider 在 UP 处切到 codearts。**三档量化**（UP 后 12 次：2 次 ~99.6% 命中、5 次 ~13–14%、5 次 ~1%）：~13.5%×150k≈system 20864、~1%≈通用开场 896、~99%≈整段会话，说明 codearts 是逐节点前缀缓存，fold 落到哪台机器决定只复用到哪一层。⇒ 观感 = 真实的 provider 迁移（主因）＋「更新前 codearts 日也有 50–65% 未命中、只是没盯」的注意力偏差（次因）。
- **可操作修法**：①最省事——把会话/模型切回 workbuddy / scnet / officeace / monkeycode，折叠命中回到 86–100%；②向 codearts 报告其旁路摘要请求不共享会话前缀缓存（分区/节点亲和/请求类别路由）；③插件/DSH/magpie 三层均无过，不改代码（改任何字节也救不了冷分区）。

## 建议
向 codearts 报告：同一会话、同一账号下，紧邻一发普通请求已命中 80k+ 前缀，紧随其后的摘要请求（仅尾部多一条用户消息）却只命中 256-1024 的通用前缀；复现内容与形状均可复用。请 codearts 检查 fold/辅助请求的缓存分区（节点亲和 / 会话键 / 请求类别路由）。插件侧不改（改任何内容都救不了冷分区）；若要省钱，唯一杠杆是减少 fold 频率，或由 codearts 修复后自然恢复。

## 2026-12-24 显示口径变更（已实施，非上游问题）
- **决定**：压缩条不再以 60% 二分——`rate<60%` 不再一律写「未命中缓存」；改为**一律如实显示真实命中占比「缓存 X%」（含 0%）**。理由：低命中也是命中，把 14% 复用显示成「未命中」会被读成零复用，产生误会。
- **改动位置**：`plugin/client.js` 的 `cacheChip`（去掉 `if(rate>=60)…else 未命中` 分支，只留 `缓存 {rate}%`；`tone` 仍按 `rate>=60 ? 'hit' : 'miss'`，只决定颜色，不再改文字）；删除 `newsCacheMiss` 中英词条（zh/en 各一条）；同步 `docs/design.md` 的 I34、`docs/testing-guide.md` 的 T-C10、`plugin/test/client.test.mjs` 两处断言（用例标题改为「the cache chip always prints the real share, however low, and never reads "no hit"」，另 en 那条 miss 断言改为 `cache 0%`）。
- **口径不变项**：`cacheRate = cacheRead ÷ (input+cacheRead+cacheWrite)` 未动；服务商没报 usage 时仍不显示 chip（绝不写 0%）；真实的新输入/命中/写入三桶仍在悬停账单里。上文所有「<60% 才写『未命中缓存』」的统计切片仅用于事后统计，产品面现已不再出现「未命中缓存」。
- **验证**：`node --test plugin/test/*.test.mjs` → 620 通过 0 失败；`node scripts/check-doc-claims.mjs` → exit 0（22 份文档、plugin 620 一致）；`check-docs.mjs .` → ERROR 0（仅既有 WARN：docs/releasing.md 未归类）。
- **sources**：`plugin/client.js` 的 `cacheChip`/`cacheRate`；`docs/design.md` I34；`docs/testing-guide.md` T-C10；`plugin/test/client.test.mjs`（本次会话实测，2026-12-24）。