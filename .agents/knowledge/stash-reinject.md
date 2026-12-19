---
kind: decision
status: confirmed
topic: stash-reinject
sources: 对话 2026-12-20（用户确认 Q1-Q11；Q10/Q11 可）
updated: 2026-12-20
---

**结论**：新增 `stash` 工具——模型折前把重要文本存进内核状态槽，下一次折叠后以「Important info you stashed before the fold:」引导 + 原文逐字的 user 消息原样重注入、一次性消费；僵尸记录由清理面板的 orphan 与超期两路回收（新增内核第 4 个 state 槽）。目标版本 0.32.0。

## 目标 / 为谁
消除「让模型把重要信息写本地文件、折叠后忘记路径」的失败路径；让被 delegate 派出的子代理（常不带写文件工具）也能在折叠后保住重要上下文。用户＝使用本插件的模型（含子代理）。

## 工具契约 stash（逐字进 TOOL_CONTRACTS）
- description：Save important work so it survives the next fold. Call it just before you fold: the text is kept outside the conversation, and once the fold replaces the span that held it, it is put back into context verbatim as a user message led by 'Important info you stashed before the fold:'. It is one-shot — after it is brought back it is not kept, so stash again to carry it across another fold. Passing an empty string clears the current stash. Use it for the parts a fold would otherwise lose and a summary would not mention.
- parameters：{ content: string } required（空串=清空）
- output.schema：{ stored: boolean, cleared: boolean, chars: integer } required ['stored']
- render：清空→"Cleared the stash."；否则→"Stashed N characters; they are carried back into context after your next fold."
- isConcurrencySafe=false；无会话按 fold 同款报错。

## 生命周期（one-shot + 落地确认）
- 存储行：{ id(uuid), text, savedSeq, injectedSeq|null }。
- 触发：保存后首道折叠（latestSummary.seq > savedSeq）才注入；one-shot。
- 注入形态：role=user；source {kind:'dsh-adg-compact', form:'stash-reinvoke', id}；text = "Important info you stashed before the fold:\n\n" + 原文逐字。
- 清账：注入后记 injectedSeq；之后每拍——① 其后又发生折叠(summary.seq>injectedSeq) 或 ② 注入消息已在 surface 上 → 删行；③ 既不在 surface 又无新折叠 → 清 injectedSeq 本拍重注入（不丢）。
- 预热轮不注入；注入消息为普通 user 消息，随 surface 原样进暖前缀（同 R33），不被 warmPrefix 过滤。

## 存储 / 清理（内核）
- 新增第 4 个 state 槽 stash + 表 session_stash(session_hash PK, stash_json, updated_at)；store get/put/delete；server.rs state_slot 白名单加 stash + 新增 state.delete 命令；`state.get` 对超 16 位响应头的大 value 改走载荷（防 >~64KB stash 重载后读不回；回归：kernel.test 大值 payload 往返 + stash-reinject-integration 跨 apply 重载仍原样带回）。
- cleanup：orphan 删 session_stash 整行；超期 updated_at<cutoff 删行并计入报告（days==0=全清）。

## 五处文案（lib/fold.mjs）
- 半强制×2（781/795）→ "You may first save important work by calling the stash tool (its content is carried back into context after the fold), then call fold immediately and carry on with your work."
- 强制（809）→ "You may first save important work by calling the stash tool — its content is carried back into context after the fold."
- 软提醒（830）→ "(you may first save important work by calling the stash tool, which carries it back after the fold)"
- 闲置预热（888）→ "You may first save important work by calling the stash tool (its content is carried back after the fold), then call the fold tool once with a focus you choose, and do nothing else."

## 改动清单
- 内核：crates/adgc-store（表/方法/cleanup/单测）、crates/adgc（server.rs state_slot + state.delete）。
- 插件：新增 lib/stash-reinject.mjs；index.js 注册第6工具 + pre-step 注入；lib/fold.mjs 文案；health.mjs CONTRACTS.tools + 文案；client.js 5处 five→six；plugin.test 五→六 + deepEqual；scripts/gen-tool-contracts 名单 + 重出；compaction-engine.test 期望数组；新增 stash-reinject 单测 + 集成 + 暖前缀。
- 文档：AGENTS 顶部五→六 + 新增红线 R34；docs/design.md（工具表 / 三slot→四 / 五个工具→六）；README 双语；testing-guide T-C06。
- ptc：subplugins/delegate/lib/context-tools.mjs 加 stash；context-tools.test 期望数组 + 六→七；delegate.test；README/design/testing-guide/AGENTS/tools 枚举。
- 版本：package.json / Cargo.toml / package-lock 0.31.0→0.32.0；meta 描述 Five→Six tools。

## TDD 接缝（测试只打这些公共边界）
1. kernel store：put/get/delete(stash) 往返 + cleanup(orphan/超期) 覆盖 stash（Rust）。
2. 工具契约：stash 的 description/params/output 逐字 + execute 返回值（plugin.test / TOOL_CONTRACTS）。
3. 重注入服务 stash-reinject.mjs：messagesFor 的触发/one-shot/落地清理/未落地重试/预热轮不注入（纯函数 + 假 session）。
4. pre-step 集成：折叠后把 stash 消息拼进 decision（plugin.test）。
5. 暖前缀：stash 消息随 warmPrefix 原样带上（参考 skill-warm）。
6. ptc：contextToolNames 含 stash（context-tools.test）。
