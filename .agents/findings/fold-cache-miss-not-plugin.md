---
kind: finding
status: tentative
topic: fold-cache
sources: "真实会话 ~/.dsh/sessions/--D-dsh-plugins-compaction-dsh-adg-compact--/session-5c19d88e-6.../session.v4.jsonl.zstd（解压副本 _tmp/fold-verify/session-5c19.jsonl）；6 次 compaction/summary(seq 701/965/983/1451/1963/2190) 的 usage；assistant/message usage 236 条；magpie 日志 ~/AppData/Local/magpie/logs/app.log（masking 行）；magpie affinity 账本 ~/.config/magpie/affinity.json；plugin/index.js warmShape/summarise/makeWarmOptions；实测于 2026-12-19"
updated: 2026-12-19
---

**结论**：折叠（warm）缓存 0% 不是插件消息构造 bug。同一会话 6 次折叠中 3 次命中(99.6%)、3 次 0%（cR=1024）；用真实 deriveEventMessage 重建后，warmPrefix 对命中与未命中**都是上一发请求 messages 的逐字节严格前缀（首异 index=-1，含 system）**，tools=header.tools、config 一致，6 次全 WARM=true 无冷退。更关键：fold1451 前一发普通请求命中 91%(cR=173056)、35s 后折叠 0%；fold1963 前一发命中 96%(cR=238080)、15s 后折叠 0%——字节相同却前一发命中、后一发 0%，TTL/淘汰/换会话均解释不了。故 miss 来自 **dsh→上游之间对请求字节的改写层**（首要：magpie 的渐进式 PII 脱敏，本地模型+规则+超时、非确定；其次：affinity 粘性路由换到没有该前缀的上游节点；另有 billion-context promptPack 压缩层），或上游缓存对该发未保留。普通请求也约 4%（10/236）miss，只是没人看；折叠被 R32 缓存失效警告显性化。此判定「非插件消息 bug」已坐实；「具体改写者」尚待一次抓包终审。

## 证据
- 6 次折叠 cacheRead：701=191104(99.6%)、965=218368(99.6%)、983=1024(2.7%，紧随965后=折叠后全新surface首请求天然冷)、1451=1024(0.5%)、1963=1024(1.0%)、2190=287872(99.7%)。命中折叠 inputTokens~800（仅 trailingAsk 上缓存），未命中 inputTokens=37k/190k/102k（整段当新输入=零复用）。
- warmPrefix（plugin/index.js 的 warmPrefix，从 session.surface.nodes 经 eventAt+deriveEventMessage 复放）对 fold1451/fold1962/fold965 都是上次请求(seq<header)完整 derive 的严格前缀，first diff index=-1；span/prompt 比 1.26–1.65 同形。system/message(data.message ~81.5KB) 7 份前 81518 字符逐字相同，仅消息壳 id(每代随机 uuid)与 reset:true(仅 seq7)尾差、同代内一致；header 无 system 字段，tools=run_code(4719B) 全一致。
- makeWarmOptions（plugin/index.js） 在 messages 外另塞 purpose:'compaction'、toolHistory:session.toolHistory()、maxTokens(≠会话)、sessionId；注释自称「header 任何东西都进缓存键」。因命中/未命中折叠同代码同字段，恒定字段无法解释间歇性。
- magpie 日志 masking 行：每请求「本地模型读了 Y 文本中的 X 个，超时后规则兜底」，并有「未读的先裸发、事后补读」（what is left was sent before without the model's reading, and is read after）——同一文本跨请求可能一次规则削、一次模型削，字节漂移，且随负载/延迟间歇。
- affinity.json：每请求一个 magpie-<hash> 亲和桶记各自 cacheRead；今日 codearts 条目 13:36:54=218368 / 14:01:22=1024 / 14:31:49=1024 / 15:02:25=1024 / 15:03:42=121600，命中/未命中交错。

## 待办（终审）
临时把 web profile 的 magpie baseURL 指向本地记录型反向代理（转发 127.0.0.1:3425），抓「命中折叠 vs 未命中折叠」两发原始请求体逐字节 diff：①两发 messages 之外字段(purpose/toolHistory/maxTokens/温度/脱敏占位)不同→定位具体改写者；②两发字节全同仍 0%→上游缓存未保留/换节点（纯基础设施）。旁证：关/固定 magpie 脱敏、把 codearts 钉单账号单节点关 affinity，看折叠命中率是否→100%。
