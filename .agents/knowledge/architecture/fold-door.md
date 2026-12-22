---
kind: decision
status: confirmed
topic: architecture
sources: "用户 2026-12-23 两轮 grill 全部同意（第 1 轮六问、第 2 轮七问，均取推荐 A）；代码 plugin/lib/fold-door.mjs、plugin/index.js、plugin/lib/compaction-engine.mjs、plugin/test/fold-door.test.mjs；文档 docs/glossary.md、docs/adr/0001-fold-door.md、docs/design.md 的 FoldRun 入口句"
updated: 2026-12-23
---

**结论**：c1「一道折叠门」已落地——新建 `plugin/lib/fold-door.mjs` 的 `createFoldDoor(...)`，返回 `{ fold(session, options) }`；门拥有按会话一把锁、`foldSpan` 的 16 参装配、`folded` 时一次 `reminder.reset`、按门给参数的闲置预热上报；`foldSpan` 与 `summarise` 留在 index.js 不动措辞与 surface 规划；唯一行为变化是强制折叠与冷折叠撞上在跑的折叠时跳过。

## 敲定的取舍
- 接缝停在 `foldSpan` 之前（不搬 `foldSpan`/`summarise`）：79edee0 曾为暖折叠缓存回归整批回滚 7dcfca4 的 c1–c5；已记 ADR-0001，未来评审会再提搬 `foldSpan`。
- 门收下 12 项依赖（foldSpan + cfg/kernel/meter/llm/news/stats/imagePath/filePath + reminder/idleFold/log），自己拼 16 参数；否决 index.js 绑闭包只传 4 项。
- 门返回 `{ status: 'folded' | 'deferred' | 'busy' }`，出错就抛；门不管阈值判断、不管 `concludeTurn`（留 fold 工具，需要 exec）、不写各门的日志与文案。
- 忙时各门自己说：fold 工具与两命令同一句 `A fold is already running in this session.`（`FOLD_BUSY`，command.test / plugin.test 断言 /already running/）；强制与冷各记一行跳过日志（否决静默）；引擎三门各答各的：`compactNow` → `ManualCompactionError('busy')`、`compactRegion` 抛、`compactIfNeeded` 当没折成返回 last。
- 闲置直发：门返回 busy 时在 index.js 那处转回 `{ busy: true }`，`idle-fold.mjs` 与其用例不动。
- 本轮只做 c1；三条发现（health 清单期望文本、budget 的 plan 请求、idle 提示条缺 visibilityState 守卫）各开一笔，不接 c2、不顺手改。

## 落地的形状
- 一把锁管七扇门：fold 工具、/hotfold、/coldfold、强制折叠、冷折叠、idle 直接发起、压缩引擎；`let door` 建在 idleFold 之后（foldNow 闭包读它）。
- 新增 `plugin/test/fold-door.test.mjs` 8 条：按会话一把锁与 busy、另一会话不挡、抛错释放锁、reset 只在 folded 一次、16 参装配与默认值、idle 上报矩阵（fold/direct/none）、抛错上报矩阵、busy 不上报不 reset。插件用例 571 → 579。
- 文档：新建 `docs/glossary.md`（只写「折叠门」一条）与 `docs/adr/0001-fold-door.md`；`docs/design.md` 的 FoldRun 入口句、依赖关系段、对外接口两处（命令与压缩引擎）与 `docs/design-idle-fold.md` 的 I10（session 支现在也走这把锁）同步改口，`docs/design-reminders.md` 的 reset 收口改成折叠门。
