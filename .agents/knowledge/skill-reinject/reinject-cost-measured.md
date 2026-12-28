---
kind: knowledge
status: confirmed
topic: skill-reinject
sources: "本机 ~/.dsh/sessions 全部 session.v4.jsonl.zstd 扫描（201 个有活动会话，2026-12-28，过程件 _tmp/skill-cost-probe/scan.mjs 已自行清理）；~/.dsh/skills 下 85 份 SKILL.md 的正文与 frontmatter description 字数统计；写入形状见 plugin/lib/skill-reinject.mjs 的 REINJECT_FRAMING 与 skillMessage"
updated: 2026-12-28
---

**结论**：折叠重注入在真实长会话里的体量是「每次折叠一份正文、每次副本平均约 1.25k token」的量级：201 个有活动会话累计 252 次折叠、183 次 skill-reinvoke 注入、合计约 22.9 万 token（chars/4 粗估）；最重的一个会话 10 次折叠注入 29 份、约 4.6 万 token、涉及 8 个不同 skill。本机 85 个 skill 的正文平均 3,458 字符（约 865 token），description 平均 184 字符（约 46 token），一行指针约为正文的 1/19。这组数字用来比较「挑哪些技能」与「换便宜的载体」两条路的收益上限。

## 实测分布（2026-12-28 全量扫描）

- 有活动会话 201 个，其中带 compaction/summary 的 252 次。183 条 `source.form=skill-reinvoke` 的 user 消息，累计正文 914,460 字符（约 228,615 token，含每条固定 159 字符的 REINJECT_FRAMING）。
- 单会话最重：`--D-work--/session-844105ec…` 10 次折叠、29 份副本、约 46.4k token、8 个名字；次重 27.3k（5 折 18 份）与 27.1k（10 折 31 份、17 个名字）。
- 其余多数会话在 5k token 以下：本仓库（`--D-dsh-plugins-dsh-adg-compact--`）最重一个会话 2 次折叠、4 份副本、约 5.6k token。
- 平均每份副本 1,249 token；正文平均 865 token 的 skill 被重注入一次约等于 0.4% 的 200k 窗口。

## 口径

- token 一律按字符数 / 4 粗估，未按 tokenizer 精算；含框定句会让每份副本偏大 40 字符左右。
- 扫描只统计写进日志的注入副本（`user/message` 且 `source.form=skill-reinvoke`）；`stash-reinvoke` 与提醒消息不计。
