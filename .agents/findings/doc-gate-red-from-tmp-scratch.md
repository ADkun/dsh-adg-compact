---
kind: finding
status: open
sources:
  - 2026-12-18 实测 `node ~/.dsh/skills/adg-doc-criterion/scripts/check-docs.mjs .`：exit 1、9 条 ERROR 全部落在 `_tmp/handoff-slim-char-cut/HANDOFF.md`（ABSPATH 2 条、LINENO 7 条）
  - 2026-12-18 实测：把该文件临时 `mv` 走，同一命令 `ERROR 0，WARN 14`、exit 0；`mv` 回来即复现
  - 2026-12-19 复现同类：本轮架构重构的 `_tmp/architecture-explorer` 与 `_tmp/architecture-refactor/PLAN.md` 因行号/绝对路径报 17 条 ERROR；删掉子代理 findings、把 PLAN 的绝对路径改成本机临时说明后，check-docs 回到 ERROR 0、exit 0
updated: 2026-12-19
topic: tool-limit
---

**结论**：`check-docs` 会连 gitignore 掉的 `_tmp/` 过程件一起扫，一份历史 handoff 里的绝对路径与行号引用就能把 Quality Gates 的「check-docs 退出 0」长期拖红；看到红先读报错的文件路径，别去改别人的过程件。

- **触发**：`_tmp/handoff-slim-char-cut/HANDOFF.md`（上一轮 slim 改造的交接稿，未跟踪）含本机绝对路径与「文件:行号」形式的引用，ABSPATH / LINENO 各报 ERROR。
- **影响**：跟踪树自己的错会被这条老噪声盖住——这次 `docs/design.md` 加了 1 行、超 250 行预算的那条 ERROR 就混在清单里，要逐条看路径才认得出是自己的。
- **判据**：`git status` 里的改动文件都不在清单里 = 红的是过程件，不是交付。
- **待定**：工具侧让 check-docs 跳过 `_tmp/`，还是流程侧要求过程件也不写绝对路径与行号。当前选择是都不动，只在交付说明里点明。