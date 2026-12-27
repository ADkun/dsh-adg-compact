---
kind: knowledge
status: confirmed
topic: dsh-host
sources:
  - 2026-12-27 会话实测：read 读 AGENTS.md 第 48 行（grep 实测行宽 6529 字符），read 返回该行仅 2034 字符
updated: 2026-12-27
---

**结论**：`tools.read` 返回文件内容时会截断超长单行的字符数（不是整行省略，而是把这一行切短后按完整行返回）；拿 `read` 出来的整行去当 `edit` 的 `old_string`，若该行已被截断，字面替换会匹配不上而报「未命中 / old 与 new 相同」等错。

- 对策：改超长行（典型如本仓 `AGENTS.md` 的 R 段红线，一行可达数千字符）时，用 `grep` 定位并确认其中的**短子串**做 `edit`（短子串 `old_string`/`new_string` 精确唯一替换），不要把 `read` 返回的长行整行复制进 `old_string`。
- 边界区分：这是 `tools.read` 对单行字符数的截断，与 `knowledge/slim-line-number-integrity.md` 说的插件 slim 裁剪不动 `read` 的行号是两回事（一个截单行尾部字符，一个省略整行但标 N lines elided）。
