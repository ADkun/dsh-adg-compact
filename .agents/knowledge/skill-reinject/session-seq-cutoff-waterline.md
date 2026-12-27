---
kind: knowledge
status: confirmed
topic: skill-reinject
sources:
  - plugin/lib/skill-reinject.mjs（postCutoffLoads / poolRows / absorb）
  - plugin/lib/skill-mute.mjs（SkillMuteService）
  - plugin/client.js（SessionStatsDock writeSeq）
  - plugin/test/skill-reinject.test.mjs / skill-mute.test.mjs / client.test.mjs（2026-12-27 673/673 通过 + 对抗评审 repro 复跑验证）
updated: 2026-12-27
---

**结论**：以 `session.seq` 作移除 cutoff 的水位线必须按半开区间划分——`session.seq` 是**下一事件**的序号（既有事件 `seq` 为 `0..session.seq-1`），因此 `seq < cutoff` 才是移除前的旧加载，drop 后紧接着追加的第一条事件恰好 `seq === cutoff`（用 `seq > cutoff` 会把这条新加载吞掉）。同次评审确认的另外三条边界：

- 缓存池（`poolFor`）从不因 drop 物理删键；`absorb` 只在 `seen.lastSeq < cutoff && seq >= cutoff` 时删键尾插新条目（重算类别与 firstSeq 挪到最底），cutoff 前的重复 load 必须走普通 merge，否则冷缓存带 cutoff 扫描后撤销会丢原位置或把模型重复加载错并成新类别。
- store 写失败（save 回 false 或抛错、已回滚内存）时，Remote 四个写方法（`mute`/`clear`/`drop`/`undrop`）必须答 `null` 而非照旧回 `plan(id)`（false 会让客户端把未落库的改动当成真状态画出来，写失败提示与撤销入口全丢）；注意 store 对「无状态变化的幂等调用」答 true 且不写盘。撤销遇 `unknown:true` plan 同样按未落库保留撤销入口。
- 同会话并发异步写（如连点两行 ×）会乱序返回：客户端用单调递增令牌（`writeSeq` ref，关面板/切会话也递增）丢弃迟到的旧写回答，避免旧 plan 与旧撤销入口覆盖较新的服务端真值。
