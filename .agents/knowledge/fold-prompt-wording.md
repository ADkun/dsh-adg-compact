---
kind: decision
status: confirmed
topic: prompt-wording
sources: "用户 2026-12-17 /grill-me 定稿确认（Q1–Q6，最后「就按这个」）；plugin/lib/fold.mjs 的 renderHalfForcedNotice / renderHalfForcedFirst / renderForcedNotice / renderSoftNotice；crates/adgc-core/src/prompt.rs 的 BODY；plugin/test/fold.test.mjs"
updated: 2026-12-17
---

**结论**：提醒与 BODY 的措辞按用户确认改五处：半强制两种与强制各加一句 `You may first save important work to a file.`，软提醒只在 call fold 分支的括号里带它，BODY 的 Ask yourself 句换成只凭笔记的取舍一问。

- 用户 2026-12-17 /grill-me 逐题确认：Q1 是、Q2 改（renderHalfForcedFirst 也改）、Q3「软提醒也改，改选择 fold 那一路」→ Q5/Q6 是、Q4 是；最后「就按这个」。
- 落点：plugin/lib/fold.mjs 的 renderHalfForcedNotice 与 renderHalfForcedFirst（called fold. You may first save important work to a file, then call fold immediately…）、renderForcedNotice（not before. You may first save important work to a file. Anything you fold…）、renderSoftNotice（finished (you may first save important work to a file), or call delay…）；crates/adgc-core/src/prompt.rs 的 BODY 换成 Ask yourself: if you could only see the notes you wrote yourself, what must you keep? Keep it; what is outdated or even wrong? Discard it.
- 不动：delay 回应、软提醒末句、文档、版本号；fold.test 与 prompt.rs 的既有测试补新句断言（未加 test 数量）。