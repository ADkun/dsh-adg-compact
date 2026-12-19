---
kind: finding
status: tentative
topic: big-stage
sources: "plugin/index.js delay 工具描述（约 2221–2239 行）; plugin/lib/reminder.mjs delay() 的 next=Math.round(grown*100/p)（约 358 行）、softFirstThreshold（197–201 行）、delayCeiling（217–221 行）; plugin/lib/config.mjs 默认值（softGrowthRatio 0.4 / softGrowthCeiling 100k / minFoldTokens 8k / forceFoldAt 0.8 / thresholdRatio 0.8）; docs/design-reminders.md 33–36 行与 I53; README.md 的「思想」小节; 跑道推演于 2026-12-20"
updated: 2026-12-20
---

**结论**：「大阶段」只是给模型看的一句定性描述（`delay` 工具描述里的『one coherent unit of work a request breaks into』），插件从不计算、也无法判定边界，完全由模型自报 percent；`delay` 用 `grown×100/p` 把『完成度%』当『token 增长比例』线性外推。更硬的问题：默认 softGrowthRatio 0.4 对 forceFoldAt 0.8，软提醒几乎吃掉一半到折叠天花板的余量，使小窗口（≲256k）必须自称 >55–70% 完成才排得进 delay——阶段机制在中小窗口上基本失效。作为软启发式可留，作为可判定边界不成立。

## 定义的真实来源与机制
- 唯一“定义”：`plugin/index.js` 的 `delay` 工具描述（模型可见）。README 的「思想」小节与 design.md 的「对外接口」小节只是转述，无更严格的谓词或可测试判据。
- 用途单一：`delay` 只在第 1 档软提醒之后、每周期最多一次，把第 2 档（半强制）提醒重排到 `next = grown×100/p`。grown = 当前 token − 上次折叠后的基线。
- 阶梯其余部分与阶段无关：第 3 档起按 `T1/step` 纯增长升级，`forceFoldAt`（默认 0.8）与压缩引擎阈值到点直接强制折叠，都不看阶段。

## 合理之处
- 折叠被定位为“检查点而非收工”（R7），在连贯工作单元结束时折，比“增长恰好越过阈值就折”更贴近可丢弃过程的自然边界。
- 只有工作模型知道任务拆解，把边界判断交给它是合理的委派；插件无需也无法自行推断。
- 有安全阀：delay 每周期一次、软提醒只一次、不理睬就升半强制，阶段机制只是在硬增长阈值之上的一次“可推迟”，不会导致永不折叠。

## 风险 / 薄弱处
- 无可判定界：同一模型对不同任务的“大阶段”粒度可差一个量级，机制行为非确定、难测试难调参（M-19 实测也是模型自估 ~90%）。
- 线性外推假设：`next=grown×100/p` 把“完成度”当“token 进度”。上下文增长通常突发（前期读文件涨得多、后期收尾涨得少），两者不同轴，导致阶段末尾被系统性高估或低估。
- 边界≠压缩边界：下一阶段若强依赖上一阶段的原始细节（如 test 依赖 modify 的逐行上下文），在边界折要用 unfold/recall 取回的代价换空间。
- 覆盖面窄：只有第 2 档一次机会带阶段感知；阶段长于一次 delay 能覆盖时，仍会在阶段中折。

## 量化：软提醒到折叠天花板的“跑道”（2026-12-20 推演）
delay 要把整个阶段投影到天花板（`delayCeiling = forceFoldAt·window`，默认 0.8W）以下，即要求 `grown×100/p < 0.8W − baseline`。软提醒消费的跑道越多，模型越不敢/不能推迟。设 baseline≈30k、forceFoldAt=0.8：

| 窗口 W | 软提醒 T1=min(0.4W,100k) | 到天花板余量 H=0.8W−30k | 排进 delay 需报完成度 p>T1/H |
|---|---|---|---|
| 128K | 51K | 72K | >71% |
| 256K | 100K | 175K | >57% |
| 512K | 100K | 380K | >26% |
| 1M | 100K | 789K | >13% |

含义：中小窗口上，模型必须已经“自称干完大半”才排得进第二次提醒；真正的早期阶段一律被 over-ceiling 拒绝。M-19 真机是 1M 窗口（p>14%，恰好过），所以未暴露此病。修法：把 T1 从“窗口比例”改成“到天花板剩余空间的比例”，`T1 = max(minFoldTokens, min(softGrowthCeiling, η·(forceFoldAt·W − baseline)))`，η≈0.2，则任意窗口都回到“报 >20% 即可排、跑道恒定 ~80%”；应急可先把 softGrowthRatio 默认 0.4 降到 ~0.2。

## 改进建议（待用户定夺，非定稿）
1. 优先：修 T1 的跑道公式（见上），或把产品定位“仅服务大窗口”写清。
2. 把 delay 描述补一句自检判据：“阶段结束时你不再需要它中间过程的逐字上下文，并明说这是估计、不是测量。**粒度是关键**：阶段不能贪大——太大则模型自估完成度偏低，投影变长，更容易 over-ceiling 被拒（与跑道问题同源）。合适的“大阶段”约等于「一次提醒间隔（~T1 量级）的一段活」，不是「整个模块连同验证」、也不是「一个 bug 修到验证通过」那样宽；原 modify/test/docs/commit 例子既偏向流水线相位、又偏窄，也要换。
3. 先测量再优化：真机日志记 p、投影 next、实际折叠点、over-ceiling 拒绝率，别为未量化的假设预加护栏或换估计器。
4. 不做：自动阶段检测、放开多次 delay、为阶段加新事件/存储。

## 落地（2026-12-20）
- delay 工具描述已按建议 #2 改写（`plugin/index.js`），`TOOL_CONTRACTS` 快照随之重出；插件 495 例全绿。跑道公式（建议 #1）尚未动。
