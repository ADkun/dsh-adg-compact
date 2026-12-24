---
kind: knowledge
status: confirmed
topic: slim
sources: "2026-12-24 内核探针 _tmp/line-number-probe/probe.mjs（target/release/adgc.exe 的 slim 对 read 风格文本实测）；2026-12-24 真格式探针 _tmp/slim-read-hint/verify.mjs（从已安装 dsh-tool-fs 包抽出真实 formatReadOutput 喂给 slim）；crates/adgc-core/src/slim.rs 的 lossless / push_gap / long_line_cut；plugin/index.js 的 slimUnits / renderCutMarkers / cutClause / fileLineDelta；plugin/lib/config.mjs 的 slimSpillSkipTools 默认值 read, glob；DSH dsh-tool-fs/src/read-render.ts 的 formatReadOutput"
updated: 2026-12-24
---

**结论**：slim 裁剪对 `read` 结果的**文件行号本身无损**——lossless 不动 read 的行（每行带 `N:` 前缀，既非重复行也非空行，重复折叠与空行合并都不命中）；lossy 的省略明示 `… N lines elided …` 且保尾，`(End of file - total N lines)` / `(Showing lines X–Y of T)` 的 footer 留在尾段；单行字符截断不增删行；且只改模型读到的 `content`，结构化 `value` 与 read 的 `meta`（UI 卡片）一字不动。`value` 里的 `lines[].number` 与 `totalLines` 永远是真值。无块号的 `read` 提示已于 2026-12-24 换算成文件行号与真实参数 `[re-read with offset=A]`（delta 从包封三行后的第一条 `N: ` 行量出；不写 limit，因 read 的 limit 有部署上限默认 2000，写大了参数报错），包封被切口挪走或量不出 delta 的 read、其余免暂存工具、无块号兜底一律 `[re-run narrower]`。

## 实测（read 格式，编号完备）

- **lossless（140 行，含 7 个连续空行与 11 行相同内容）**：行号 1–140 一条不少、连续；无 `repeated` 折叠（整行因行号前缀而各不相同），空行不合并（`40:` 不是空行）；唯一变化是 `40: ` 去尾空变 `40:`。
- **lossy（3,000 行 read 结果，51,870 → 8,033 token）**：466 行头 + 一行 `… 2519 lines elided …` + 21 行尾（共 488 行）；省略数 2519 = 真实丢掉的块内行数（2985−467+1），且严格落在原序列的真实中点；footer 与 `</content>` 保留。
- **单行超长**：`… 39643 chars elided …` 行内标记不增删行（第 1 行仍在，行号 1）；`… 2 lines elided …` 把 2、3 行整行略去并明示；footer 保留。`C:<line>` 与 `L:first:last` 都按**工具输出文本**的 1-based 行号。
- **两者不是同一把尺**：`L` / `C` 的 line 是 read 输出文本的行号——第 1–3 行是 `<path>`/`<type>`/`<content>` 包封，第 4 行才是请求的 `offset` 行。所以文件行 = 块内行 + offset − 4（`L:467:2985` 在 offset=1 时是文件 464–2982）。偏差已由 2026-12-24 的提示换算处置：`renderCutMarkers` 收 `read` 标志，`fileLineDelta` 量出 delta，`cutClause` 在包封三行与第一条编号行原样在场时给 `[re-read with offset=A]`；其余只写 `[re-run narrower]`（见 docs/design-slimming.md 的切口标记一节）。

### lossless 对无行号前缀的输出会静默减行

- bash 风格的 81 行输出（7 个空行 + 11 行重复）lossless 后 65 行（空行合并无标记、重复行折叠成一行并内联 `  (repeated N times)`）；`N:` / `cat -n` / `grep -n` 这类带前缀的输出不受影响。
- 这是设计如此（slim.rs 头注释：stage one never adds a placeholder）；代价是：从这类输出里「数行」的模型会低估行数，若该输出并不自称行号则无锚可对错。