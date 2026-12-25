---
kind: decision
status: confirmed
topic: prompt-wording
sources: "用户 2026-12-17 /grill-me 定稿（Q1–Q6，最后「就按这个」）；用户 2026-12-25 /grill-me「同意」（Q1 选 B、Q2–Q4 采纳推荐）；plugin/lib/fold.mjs 的 renderSoftNotice / renderHalfForcedNotice / renderForcedNotice / renderIdlePreheat；plugin/index.js 的 stash 工具描述；plugin/test/fold.test.mjs 的「a reminder is a checkpoint, never an ending」；crates/adgc-core/src/prompt.rs 的 BODY"
updated: 2026-12-25
---

**结论**：提醒措辞两次定稿。2026-12-17 的四处改写（stash 工具上线后句式演进成 calling the stash tool）；2026-12-25 把软提醒里的 stash 提示移出与 delay 并列的那一句，改成折前独立一句，并明令 delay 前不调。

## 2026-12-25 · stash 提示只属于折前
- 现象：真机会话里模型收到软提醒后先 `stash` 再 `delay(70%)`（用户 2026-12-25 截图）。
- 因由：原句把 stash 括注夹在 `call fold … finished` 与 `or call delay …` 之间，读起来像两条路共用的前缀；半强制 / 强制 / 预热三处都写成「先 stash，然后立即 fold」一条链，没有这层歧义；软提醒又是唯一能用 delay 回答的一档。
- 代价：delay 不碰 stash 行（`stash-reinject.mjs` 的 `messagesFor` 只认折叠的 `summary.seq`），那行文本停在槽里等之后某次折叠才整段注入；每次软提醒多一次模型往返。
- 定改（`plugin/lib/fold.mjs` 的 `renderSoftNotice`）：先说完 fold / delay 的选择，再独立一句 `If you fold, you may first save important work by calling the stash tool, which carries it back after the fold. Stash is for folding only: never call it before a delay.`
- 机检（`plugin/test/fold.test.mjs` 的「a reminder is a checkpoint, never an ending」）：软提醒盯新句；三种提醒各断言「含 calling the stash tool 的那一句既含 fold，又不含 delay」。未加用例数，652 例全绿。
- 不改：stash 工具描述（已有 Call it just before you fold，且常驻上下文，加字每次都要付 token）；delay 回复与运行时兜底（清掉会丢模型自己存的文本）；文档。

## 2026-12-17 · 首次定稿
- 用户 2026-12-17 /grill-me 逐题确认：Q1 是、Q2 改（renderHalfForcedFirst 也改）、Q3「软提醒也改，改选择 fold 那一路」→ Q5/Q6 是、Q4 是；最后「就按这个」。
- 落点：半强制两种与强制各加一句 save important work（半强制在 `called fold.` 后、强制在 `not before.` 后），当时软提醒插在 call fold 分支的括号里（2026-12-25 改掉）；`crates/adgc-core/src/prompt.rs` 的 BODY 换成 Ask yourself: if you could only see the notes you wrote yourself, what must you keep? Keep it; what is outdated or even wrong? Discard it.
- 不动：delay 回应、软提醒末句、文档、版本号；fold.test 与 prompt.rs 的既有测试补新句断言（未加 test 数量）。