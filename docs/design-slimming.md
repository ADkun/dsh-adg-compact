---
title: 工具输出减重（Slim）设计
owner: adg
status: current
last_reviewed: 2026-12-18
---

# 工具输出减重（Slim）

模型看到的工具结果可以被内核削短；只改模型读到的 `content`，规范 `value` 与 system 头都不动（R4 / R11）。本文件写「怎么削」的真相；不变量与红线（R10 / R20、ToolSpill 的 I18–I21）见 [design](design.md) 的「非功能红线」与 `ToolSpill` 数据模型，用例见 [testing-guide-slimming](testing-guide-slimming.md)。

## JS ↔ 内核的字节接缝

`slim` 一次调用把每个裁剪单元作一条 item 放帧头（`id`、`len` = 该单元 UTF-8 字节数、可选 `exit_code` / `is_recall`），把各单元字节按序拼接放 payload；内核按 `len` 顺序切 payload，回每条单元一个 outcome（`mode` / `before` / `after` / `char_cut`，被削的再带 `len`），并把被削单元的字节按序拼回 payload。这套「顺序 / `len` 是字节数 / `none` 不占字节」的契约收在 `plugin/lib/slim-protocol.mjs` 两个纯函数：`slimRequest(units, { exitCode, recall })` 负责编码，`slimDecode(body, payload, count)` 负责解码（`id` 与索引不符、`len` 越界、数量或 `mode` 不符都抛，调用方据此跳过这次裁剪而不是拼错字节）。职责分居两侧：削到哪、是否行内 `char_cut` 由内核定；`spill` / 整行退回 / 恢复提示这套处置由 JS 定（只有它知道 session 与免暂存清单）。`is_error` 是内核的后备开关（错误不削），但 JS 侧失败已在入口 `result.isError` 整体拦下，故目前从不逐条下发。

## 切口标记（模型可见）
- **分工**：内核只写「切了什么」——一段英文前缀（`… N lines elided …` / `… N chars elided …` / `… N more items …`）紧跟一个机器描述符 `\uE000<kind>:<fields>\uE001`（kind：`L` 原文行范围、`B` 仅块号（派生缓冲区，无原文行号）、`C` 原文行号＋省略字符区间 `[from,to)`＋总字数、`I` items、`S` 字符串字数；私用区字符，能穿过字节载荷与 JSON 字符串）。**取回提示与最终样式由 JS 渲染**（`index.js` 的 `renderCutMarkers`）——拿得到块号就按 kind 补块号/子区间、拿不到就退回重读或原括号，与「spill / 整行退回 / 恢复提示归 JS」的分工一致。
- **按行裁剪**（generic / log / code / diff / table / jsonl）：`L` 描述符带**原文（存块）行范围**（first/last）与约 token 数。内核在 `lossless` 时同步记下「每条输出行来自哪些原文行」的 origin 映射，折叠重复行 / 合并空行造成的行号收缩都会映射回原文行号——所以 `from_line/to_line` 切片与暂存原文逐行一致。派生缓冲区（如 stderr 尾段、兜底头尾）没有原文行号，发 `B`（仅块号，整块取回）。
- **结构性 JSON 收缩**：`I`（items）与 `S`（字符串字数）描述符；解析后无行范围可言，故整块交 `unfold` 按页取回（见 PTC 节），不做行/字符把手。
- **单一超长行**按字符保留头 260 / 尾 100，`C` 描述符带**原文行号、省略字符区间 `[260, 总字数-100)` 与总字数**（`C:<line>:<from>:<to>:<total>`）——即便该长行还伴随状态行或结尾空行也必须被切（结构化 JSON 文档除外，交给结构收缩以免破坏文档）。字符级截断的标记写在**行内、不加换行**，行数与原文一致，故后续行范围都不漂移；该截断按 I21 一律暂存，暂存不可得则退回整行。**字符区间是这一刀唯一的取回把手**：`from_line/to_line` 只按整行切片，取不回一段被切掉的行内内容，只有「行 + 行内字符区间」能把它按页取回。这里的「总字数 / 区间」都写在**归一化后（模型所见）的那一行**上；`unfold` 取回时先对原始行做内核同一套归一化（去 ANSI/回车、去尾空）再切片，所以每页正是模型见到的整洁正文。
- **恢复提示内联、精确子区间、不重复**：JS 把每个描述符就地渲染成把手，放在**省略处**而非内容末尾（末尾离缺口太远，实测模型宁可重读也不回头用它）。已暂存 + `L`：`… N lines elided (~T tokens)[unfold <block> from_line A to_line B] …`（行号即原文行号，切片逐行精确）；已暂存 + `C`：`… N chars elided (of T)[unfold <block> from_line L char_from A char_to B] …`（行内字符区间，按页取回，见下）；已暂存 + `B`：`[unfold <block> from_line 1]`（整块入口，`unfold` 现在按页给，见下）；已暂存 + `I`/`S`（结构化 JSON 结构收缩）：整篇只在首个省略处给一个 `[unfold <block> from_line 1]`，其余省略处只留 `…`（行内 `… (N chars)` / `… N more items` 已示意省了什么），避免几十个雷同把手。免暂存的工具（`slimSpillSkipTools`）没有块号：切口行号数的是结果文本自己的行，不是文件行，所以不能照抄给模型。`read` 的结果只在包封原样在场时才量得出偏移——三行头（`<path>` / `<type>` / `<content>`）之后紧跟第一条 `N: …` 行，它告诉这一行是第几文件行——提示换算成文件行号与 `read` 的真实参数：`[re-read with offset=A]`。不写 `limit`：read 的 `limit` 有部署上限（默认 2000），写大了直接参数报错；省略就由 read 按自己的窗口给，footer 接着指下一段。包封或第一条编号行被切口挪走、量不出偏移的 `read`，别的免暂存工具（如 `glob`），以及无块号的 `I`/`S`，都写 `[re-run narrower]`（`I`/`S` 只这一个词，不带 token 数）；`(~T tokens)` 留在 `L`/`B` 那两类前面，暂存失败的兜底同此（走不到）。行号只出现在把手一处，不再于内容末尾追加。有块号的把手数的是 read 结果文本自己的行（文件行 = A + offset − 4），无块号的 `read` 提示给的是文件行号——两把尺并存，别混用。
- **字符区间按页取回（自带页码，不靠模型自觉）**：`unfold` 在 `from_line` 上追加 `char_from/char_to` 即按行内字符区间取（它先把取回的原始行按内核同一规则归一化——去 ANSI/回车、去尾空——再切片，故每页正是模型所见的整洁正文），单页上限 `unfoldPageChars(cfg) = max(200, ⌊0.8×slimThresholdTokens⌋)` 个字符（最坏每字 1 token，仍低于门槛），未取完回一个 `next_char` 当下一页起点。于是即便模型把整个区间一次要回，拿到的也是一页，且这一页放回 `run_code` 结果时不会被再削——取回不再陷入「取回→再削→换块」的死循环。
- **整块取回同样自我封顶、无块一律退回原文**：`unfold <block>`（B / I / S 的整块入口）返回的也是不超过 `unfoldPageChars` 的一页——单行按 `char_from`/`next_char`，多行按 `from_line`/`next_line`，行内超长行再按字符续切——所以整块取回同样收敛，并按**原始字节**还原（含块尾那个换行；显式行区间的合成尾换行不计入）。任何 lossy 削减若拿不到可恢复块：行类仅对可重读工具留重读提示，**字符削即便可重读也原样交付整段**（字符削无法靠重读收窄），非可重读工具一律原样——绝不显示取不回的削减（补住 I/S 曾渲染空把手的静默丢字）。

## 两段式与保留算法
- **入口先放行**：本插件自己的六个工具、`skill`（整份任务指令）、`result.isError`、非文本结果在入口原样返回；配置的 `slimSkipTools`（免减重工具列表）再整条放行——不裁剪、不暂存、不加把手。它与 `slimSpillSkipTools`（免暂存）是两回事：后者仍裁剪，只是不落盘、给的是重读提示。
- **lossless 恒做**（`≥512` 字节、非报错 / 检索 / 非零退出）。
- **lossy 仅在 token 超过 `slimThresholdTokens`（默认 `8192`）时进行**，且尽量往门槛保留——保留头尾（错误行尽量保留、过密则转连续头尾），从完整开始按「可剥块大的先剥」直到落到门槛以下（分片最少），单个大块够省就只缩其内部、不整块丢；碎片超过 32 段（含日志保住稀疏错误行时）则退为连续头尾（1 段）；generic 兜底按头尾比例（默认 2:1）缩到门槛。

## PTC（`run_code`）分块
- **模式前提**：PTC 是一种**呈现模式**——模型只看到 `run_code` 一个工具（值形如 `{logs, result?, sandbox?}`，模型在程序里写 TypeScript 调 `tools.*`），**不是某个预设的名字**。内置 `ptc` 预设用 `dsh-tool-executor-ptc`（`ptc.patch.yml`）取代 `native` 执行器来得到它；自定义预设则用 `@deepseek-ai/dsh-agent-tool-presentation` 的 `mode: ptc`（=`ctx.tools.presentAs('ptc')`）声明——**任意自定义 PTC 预设都同样生效**（本机默认 `adg-ptc` 及其 `-bili`/`-save-token`/`-weave` 等变体都是自定义 PTC 预设，见 `cordis.patch.yml` 的 `selectedDefault: adg-ptc`）。DSH 四个**内置**预设是 `standard`/`minimal`/`cordis`/`ptc`（`@deepseek-ai/dsh-agent-preset-registry` 的 `BUILT_IN_PRESET_KEYS`）。本节减重只按「工具名 `run_code` + `{logs,…}` 值形状」判定（`plugin/index.js` 的 `runCodeLogs`），与预设名无关。
- run_code 结果形如 `{ logs: string[], result?, sandbox? }`，模型看到的是一段拼合文本：`logs.join('\n')`、紧随其后渲染后的返回值、（如有）sandbox 提示。
- **每个 `console.log` 与渲染后的返回值都是独立裁剪单元**，各自按门槛裁、各自 `spill` 成独立块、各自给块号——与标准模式「逐个工具结果各自裁」同一原则；**绝不把整段拼成一块一刀切**。
- 每个单元都不超门槛时整段原样，不退回「整段一刀」。
- sandbox 提示（若有）位于尾段，裁返回值时**单独切出、原样保留、不裁**（安全提示不被吞）。
- 程序 `value` 原样不动（R4）——只改 `content`；被裁掉的 log 块或返回值都可 `unfold` 取回。
- **入口豁免在 PTC 下不生效，补偿是可恢复坐标**：减重入口的「六工具 / `skill` / `slimSkipTools` / 检索类一律放行」按**直接工具名**判定；PTC 下内层工具调用都被揉进 `run_code`、工具名恒为 `run_code`，这些豁免一律不命中，连 `recall` / `unfold` 自己也照样按单元裁。这不是被掩盖的漏洞，而是明说的边界。`L` / `C` 两种切口都给可寻址坐标（原文行范围 / 行内字符区间），`unfold` 又自带单页上限，所以**纯文本的单行超长（`C`）与多行（`L`）在 PTC 下能按页取回、不再陷入死循环**。单行结构化 JSON（`I` / `S` 结构收缩）也已收敛：`unfold` 的整块取回一律受 `unfoldPageChars` 约束，单行按字符页（`next_char`）、多行按行页（`next_line`）逐页给出，一页放回 `run_code` 因低于门槛而不再被削。仍有一类已知限制照实写、不隐藏：**来源不可辨认的第三方工具**（`run_code` 结果不带逐块来源标记，如 `dk_map` / `dk_get` / `tool_find` 的内层结果）无法逐工具豁免。`slimSkipTools` 因此仅对**直接**工具调用生效。
