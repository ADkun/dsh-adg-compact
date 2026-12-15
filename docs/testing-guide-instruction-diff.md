---
title: 指令注入 diff 化的用例与验证
owner: adg
status: current
last_reviewed: 2026-12-14
---

# 指令文件的变更注入：用例与验证

T-I 用例总表与人工判据 M-21，全部跑在宿主真实渲染出来的文本上——不是本插件自己造的格式。方法与真相见 [design-instruction-diff](design-instruction-diff.md)；红线与不变量见 [design](design.md) 的 R29。返回 [testing-guide](testing-guide.md)。

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-I01 | 解析 | 四个段头各自的形状（基线无引导句、变更/追加夹空行、移除只有一句）都认得；段头只在框顶或空行之后成立，代码围栏里的段头是正文；形状不符、同名两节、预算标记、没框的文本一律拒绝而不是猜 | R29 | `instruction-diff.test`「a baseline section carries no guidance line, and its body is what follows」/「a section whose shape is not exactly the host shape is refused, never guessed」/「one file named twice in a frame is not a shape the host writes, so it is refused」/「the budget marker turns the whole text off: a cut body is not a body」/「a section head quoted inside a code block is body text, not a section」/「a bare line that looks like a head is body text when no blank line precedes it」/「a file with an odd number of fences does not swallow the section after it」/「a heading that names the execution host is still that file: the host suffix is presentation」 |
| T-I02 | diff 形态 | 行级统一 diff、前后三行上下文、hunk 尾挂所属标题（开在标题上时指该标题而非上一节、代码围栏里的 `#` 不算标题）、顶部纯插入开在左零行；正文没变或大到算不动就不出 diff | R29 | `instruction-diff.test`「one changed line becomes one hunk with three lines of context and its section」/「the hunk names the heading the change is under, not the one before it」/「a heading inside a fenced block names nothing: the hunk points at the real section」/「a run of added lines at the very top opens at line zero of the left side」/「an identical body and an unwieldy one both come back as no diff at all」 |
| T-I03 | 回退 | 退回全量的时机：小文件（diff 不划算）、本会话没见过、path 不在 `source.changes`、移除通知之后、框里同名两节；后果分两种——「读了不省」的整份就是新基，下一次接着 diff，「读不懂」的把这批路径的快照一律作废，下一次仍旧整份 | R29 | `instruction-diff.test`「a diff never pays for itself on a small file: the body goes whole」/「the first send of a file is whole, and the next change to it is a diff」/「a file the change list does not mention is never rewritten」/「a removal notice is left alone, and the next sight of that file is whole」/「a message with a second header for the same file goes whole, and that file starts over」 |
| T-I04 | 快照 | 被 `sourceEventSeqs` 遮住的那条注入让对应文件的快照作废（下一份发全文）；被折走的是别人的消息则一份都不动；只有日志能推进快照：被 abort 的那一步不算数，一次都没落地过的会话干脆不发 diff | R29 | `instruction-diff.test`「a fold that swallowed the injection invalidates that file」/「a fold of somebody else message leaves every snapshot in place」/「a step that never landed leaves the snapshot where the log left it」/「a step that never landed is no base: with nothing proved, the body goes out whole」 |
| T-I05 | 混装批次 | 一条消息带两份文件各按自己的快照 diff；一条消息两个 text block 时每块各按自己的正文判定（基线块原样、变更块照常 diff）；追加通知先播种快照 | R29 | `instruction-diff.test`「two files in one message each diff against their own snapshot」/「one message with two blocks: each block is judged on its own body」/「an addition notice is left alone and seeds the snapshot it describes」/「the diff hook is outermost, so it sees the message the host injected this step」 |
| T-I06 | 开关与旋钮 | 两个开关（`enabled` 与 `instructionDiff`）关掉时一个都不改写、但正文照整份记账，打开后按会话真收到的那份 diff；`instructionResyncEvery` 每连发 N 次 diff 补一次全文，之后重新计数，任何一次整份（含改动过大退回的）都从零算 | — | `instruction-diff.test`「a switch read live: off hands the text over untouched, and what went out whole is the base」/「a resync setting sends the whole body every so often, so drift cannot accumulate」/「a body that went out whole for another reason restarts the count of diffs」 |
| T-I07 | 边界 | `source` 一字不动、decision 其余字段照旧、非文本块与别的 source 不动；正文里的收框标记不会让框出现两次 | R29 | `instruction-diff.test`「the source is never touched, and the rest of the decision rides through」/「a body holding the frame closer stays inside the frame, closed once」/「a message with a non-text block, a foreign source or no changes is left alone」 |
| T-I08 | 正文归属 | 正文与 `source.changes[].digest` 不符、或那条路径根本没有 `digest` 时整条放过：正文里引用的段头把正文截断、一个文件没闭合的围栏吞掉下一节、被移除的文件名下出现一节碎片——这几种都不许拿来算 diff | R29 | `instruction-diff.test`「a body that quotes the host format near its end is refused, not diffed」/「an unbalanced fence in one body cannot be closed by the next section」/「a head naming a file with no digest seeds nothing」 |
| T-I09 | 多主机命名 | 0.3.0 起模型可切换执行主机时段头渲染成 `AGENTS.md on host "local"`，而 `source.changes[].path` 是纯路径：解析出的 path 去掉 ` on host "<id>"` 后缀后与变更账对上，正文归属、快照键与 diff 都照常，注入不因宿主名后缀退回全文，段头那行仍按宿主原样保留 | R29 | `instruction-diff.test`「a heading that names the execution host is still that file: the host suffix is presentation」/「a host-qualified change is still sent as a diff, never silently spread whole」 |

## 人工 review 项

| ID | 判据 | 判定人 |
| --- | --- | --- |
| M-21 | 真机：在一个有 AGENTS.md 的会话里改一行，下一次注入是 diff（`@@` 头 + 改的那几行 + 上下文），而不是整份；宿主那句「Updated instructions from:」还在，第二句换成了「The diff below is the only difference…」；连改三次都只发改动；把那条注入折走之后再改一次，回来的是全文；关掉 `instructionDiff` 立刻又是整份，再打开，紧接着的那次改动仍是 diff（基是关着时收到的那份）；小文件（十几行）改动时直接收全文，不必看 diff；改一个「正文里引用了这段格式」的文件（里面有 `Instructions from:` 这样的字样）时收到的是整份——这说明 digest 那道闸认出切出来的正文不是原文，是对的；在能切换执行主机的部署里（段头带 ` on host "<id>"`）改一行，回来的是 diff 而不是整份 | 发版人 |
