---
kind: finding
status: confirmed
sources: "真机会话日志 ~/.dsh/sessions/--D-dsh-plugins-compaction-dsh-adg-compact--/session-be937583-0c79-4290-aefe-9dcfbae85e46/session.v4.jsonl（seq 1761 加载 verify-frame；seq 2200 的 compaction/summary shadowedSeqs hull 1082..2179 才把它折进去）；plugin/lib/skill-reinject.mjs 的 poolFor（改前只扫 compaction/summary 的 shadowed span）；用户 2026-12-22 观察"
topic: skill-reinject
updated: 2026-12-22
---

**结论**：面板的补回名单只扫折叠 span，所以「刚用过、还没被折叠」的 skill 不在名单里——它要等被折走才出现，而那一拍折叠已经把正文补回来了，人再屏蔽只能管到下一轮。名单该按「本会话加载过的全部」取，不是「被折叠拿走过的」。

## 现场证据（真机会话，用户当场提出）

- 用户在会话里用了 /verify-frame，打开统计条面板：名单里没有它；折叠一次之后它才出现。
- 日志对得上：`user/message` seq 1761（source.kind=skill-invocation, name=verify-frame）是最后一次折叠（seq 2200 的 `compaction/summary`）才折进去的，之前任何折叠的 span 都不含它；而 `poolFor` 改前只 absorb `compaction/summary` 的 shadowed span，于是它进不了 pool。
- 同一份日志还显示：折叠后补回的是 `verify-frame`（seq 2213），被本会话屏蔽的 `poteto-mode` / `principle-experience-first` 没有再补回——屏蔽本身是生效的（state 槽 `session_skills` 存的就是这两个名字）。

## 为什么是缺陷，不是「按设计」

用户自己定的名单定义是「将会在下次被补回的」∪「已经补回过的」。折叠前还躺在上下文里的那份正文，正是**下一次**折叠会拿走、再自动补回的那一个——它本来就属于「将会在下次被补回的」。实现按「已被折走」取，等于把定义里最关键的前半句丢了，代价是屏蔽永远慢一轮：等它出现在名单里，正文已经回来过一次。

## 修法

`poolFor` 改成扫全部事件的三种加载形状（user/message 的 skill-invocation 与我方 skill-reinvoke、`tool/ptc-dispatch` 的 skill、经典 `tool/call`+`tool/result`）；增量扫与「读失败停在该 seq」保留；`messagesFor` / `entryFor` 的注入路径一行未动。界面词把 `already` 从「已补回」改成「已在上下文」（刚加载的与补回来的都成立）。用例见 `skill-reinject.test` 的「a skill loaded before any fold is already a row, so it can be muted before the fold takes it」。