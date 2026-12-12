---
title: 工具输出减重（Slim）设计
owner: adg
status: current
last_reviewed: 2026-12-12
---

# 工具输出减重（Slim）

模型看到的工具结果可以被内核削短；只改模型读到的 `content`，规范 `value` 与 system 头都不动（R4 / R11）。本文件写「怎么削」的真相；不变量与红线（R10 / R20、ToolSpill 的 I18–I21）见 [design](design.md) 的「非功能红线」与 `ToolSpill` 数据模型，用例见 [testing-guide-slimming](testing-guide-slimming.md)。

## JS ↔ 内核的字节接缝

`slim` 一次调用把每个裁剪单元作一条 item 放帧头（`id`、`len` = 该单元 UTF-8 字节数、可选 `exit_code` / `is_recall`），把各单元字节按序拼接放 payload；内核按 `len` 顺序切 payload，回每条单元一个 outcome（`mode` / `before` / `after` / `char_cut`，被削的再带 `len`），并把被削单元的字节按序拼回 payload。这套「顺序 / `len` 是字节数 / `none` 不占字节」的契约收在 `package/lib/slim-protocol.mjs` 两个纯函数：`slimRequest(units, { exitCode, recall })` 负责编码，`slimDecode(body, payload, count)` 负责解码（`id` 与索引不符、`len` 越界、数量或 `mode` 不符都抛，调用方据此跳过这次裁剪而不是拼错字节）。职责分居两侧：削到哪、是否行内 `char_cut` 由内核定；`spill` / 整行退回 / 恢复提示这套处置由 JS 定（只有它知道 session 与免暂存清单）。`is_error` 是内核的后备开关（错误不削），但 JS 侧失败已在入口 `result.isError` 整体拦下，故目前从不逐条下发。

## 切口标记（模型可见）
- **按行裁剪**（generic / log / code / diff / table / jsonl）：写明「省略的原始行范围 + 行数 + 约 token 数」，英文、只描述省略了多少。
- **结构性 JSON 收缩**：按 item / 字符计数并标省略量（解析后无行范围可言）。
- **单一超长行**按字符保留头 260 / 尾 100 并标出省略字符数——即便该长行还伴随状态行或结尾空行也必须被切（结构化 JSON 文档除外，交给结构收缩以免破坏文档）。字符级截断的标记写在**行内、不加换行**，行数与原文一致，故后续行范围都不漂移；该截断按 I21 一律暂存，暂存不可得则退回整行。
- **恢复提示**：已暂存的追加块号与 `unfold` 用法（`[use unfold <block> to read the elided content above]`，整行省略可加 `from_line/to_line` 取一段）；未暂存的追加「带范围重读」。

## 两段式与保留算法
- **lossless 恒做**（`≥512` 字节、非报错 / 检索 / 非零退出）。
- **lossy 仅在 token 超过 `slimThresholdTokens`（默认 `4096`）时进行**，且尽量往门槛保留——保留头尾（错误行尽量保留、过密则转连续头尾），从完整开始按「可剥块大的先剥」直到落到门槛以下（分片最少），单个大块够省就只缩其内部、不整块丢；碎片超过 32 段（含日志保住稀疏错误行时）则退为连续头尾（1 段）；generic 兜底按头尾比例（默认 2:1）缩到门槛。

## PTC（`run_code`）分块
- **模式前提**：PTC 是一种**呈现模式**——模型只看到 `run_code` 一个工具（值形如 `{logs, result?, sandbox?}`，模型在程序里写 TypeScript 调 `tools.*`），**不是某个预设的名字**。内置 `ptc` 预设用 `dsh-tool-executor-ptc`（`ptc.patch.yml`）取代 `native` 执行器来得到它；自定义预设则用 `@deepseek-ai/dsh-agent-tool-presentation` 的 `mode: ptc`（=`ctx.tools.presentAs('ptc')`）声明——**任意自定义 PTC 预设都同样生效**（本机默认 `adg-ptc` 及其 `-bili`/`-save-token`/`-weave` 等变体都是自定义 PTC 预设，见 `cordis.patch.yml` 的 `selectedDefault: adg-ptc`）。DSH 四个**内置**预设是 `standard`/`minimal`/`cordis`/`ptc`（`@deepseek-ai/dsh-agent-preset-registry` 的 `BUILT_IN_PRESET_KEYS`）。本节减重只按「工具名 `run_code` + `{logs,…}` 值形状」判定（`package/index.js` 的 `runCodeLogs`），与预设名无关。
- run_code 结果形如 `{ logs: string[], result?, sandbox? }`，模型看到的是一段拼合文本：`logs.join('\n')`、紧随其后渲染后的返回值、（如有）sandbox 提示。
- **每个 `console.log` 与渲染后的返回值都是独立裁剪单元**，各自按门槛裁、各自 `spill` 成独立块、各自给块号——与标准模式「逐个工具结果各自裁」同一原则；**绝不把整段拼成一块一刀切**。
- 每个单元都不超门槛时整段原样，不退回「整段一刀」。
- sandbox 提示（若有）位于尾段，裁返回值时**单独切出、原样保留、不裁**（安全提示不被吞）。
- 程序 `value` 原样不动（R4）——只改 `content`；被裁掉的 log 块或返回值都可 `unfold` 取回。
