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

## 建议
向 codearts 报告：同一会话、同一账号下，紧邻一发普通请求已命中 80k+ 前缀，紧随其后的摘要请求（仅尾部多一条用户消息）却只命中 256-1024 的通用前缀；复现内容与形状均可复用。请 codearts 检查 fold/辅助请求的缓存分区（节点亲和 / 会话键 / 请求类别路由）。插件侧不改（改任何内容都救不了冷分区）；若要省钱，唯一杠杆是减少 fold 频率，或由 codearts 修复后自然恢复。