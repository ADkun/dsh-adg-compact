---
kind: knowledge
status: confirmed
sources: "~/.dsh/skills/adg-doc-criterion/scripts/check-docs.mjs（LINK 报 ERROR、汇总后 exit 1；UNCLASSIFIED 只是 WARN）；2026-12-16 实例：删掉 .agents/findings/npm-publish-precedes-release.md 后 .agents/knowledge/release-channels-and-rc.md 留死链，commit+push 之后才被 check-docs 抓到"
updated: 2026-12-16
topic: tool-limit
---

一句话：删掉一份被引用的 .md 之后，唯一抓得住的是 `check-docs`；而 grep 工具默认跳过 `.` 开头的目录，`.agents/` 里的引用搜不到。

- **死链**：`check-docs.mjs` 的 LINK 规则对「相对链接目标不存在」报 ERROR，汇总行 `ERROR n` 之后 exit 1；`UNCLASSIFIED`（未归类的 .md）只是 WARN，不阻断。所以删 / 改名 / 移动任何 .md 之后都要跑一次它。
- **隐藏目录**：grep 工具走 ripgrep 默认规则，跳过隐藏目录——查 `.agents/` 里的引用必须显式给 `path: ".agents"`，否则空结果会被误读成「没有引用」。
- 本例的连锁：删 finding → 知识文件里的 `../findings/…` 变死链 → 已经 commit 并 push 之后才被 check-docs 抓到，只能补一个修链提交。顺序应该是「改引用 → 跑 check-docs → 提交」。
