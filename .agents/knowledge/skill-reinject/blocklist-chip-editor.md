---
kind: decision
status: confirmed
topic: skill-reinject
sources: "用户 2026-12-24 /grill-me 第 1 轮答复（Q2–Q6 全采纳建议，Q1 改为「从空白处按住拖动框选」）＋第 2 轮答复（Q7=做原型）; plugin/client.js SkillBlocklistField / blocklistKey / blocklistBackspace / splitBlocklistNames; plugin/test/client.test.mjs「clicking anywhere on a selected chip removes that skill」; 一次性原型 _tmp/skill-blocklist-proto/index.html"
updated: 2026-12-24
---

**结论**：设置页「不重注入的 skill」的 chip 框升级成列表编辑器：点 chip 整块仍是直接删，多选靠从框的空白处按住拖动框选（加 Ctrl+点 加减一个、Ctrl+A 全选），搜索框空着时键位才归列表（Ctrl+A / Backspace·Delete 删选中 / Ctrl+C / Ctrl+V / Ctrl+Z / Ctrl+Shift+Z·Ctrl+Y / Esc），粘贴有选中就地替换、没选中追加末尾，导出「逗号 + 空格」，撤销一步一改、栈深 50。

## 已定（用户 2026-12-24 第 1 轮）

- **鼠标多选＝从空白处按住拖动框选**（用户自己提的手势，不是 Ctrl+单击那一套）：chip 之间的空隙就是起手处，鼠标一移动就成了橡皮筋，扫过哪片选中哪片。
- **键位边界**：搜索框里没字 → Ctrl+A 全选、Backspace/Delete 删选中、Ctrl+C 复制、Ctrl+V 粘贴、Ctrl+Z（Ctrl+Shift+Z / Ctrl+Y 重做）撤销，全归 chip 列表；搜索框里有字 → 全部交回浏览器原生（选字、删字、粘贴到搜索框、撤销打字、中文输入法组字都不受影响）。
- **粘贴语义**：有选中就替换掉选中的那几个，没选中就追加到末尾；按名忽略大小写去重；目录里没有的名字照收（与手输同规矩）。一个都没选时 Ctrl+C 什么也不复制。
- **剪贴板格式**：导出 `bro, grill-me`（与 config.yaml 里存的一字不差）；导入放宽到逗号 / 空格 / 换行 / 制表符，名字前多余的 `/` 剥掉。
- **撤销**：每次改动一步（删一个 chip、面板里勾一行、删掉选中一堆、粘贴一次），栈深 50，Ctrl+Z 撤销、Ctrl+Shift+Z / Ctrl+Y 重做；改动本来就只落在表单（按「保存」才写盘），所以撤销只是换回表单值、不碰磁盘；保存后仍可撤销（表单重新变脏），刷新或离开设置页即清空。
- **可发现性**：平时不占地方，键位只写进标题旁 ? 气泡；一旦有选中，框下面冒一行「已选中 N 项 · Backspace 删除 · Ctrl+C 复制 · Ctrl+A 全选 · Ctrl+Z 撤销」。选中的 chip 用主色边框 + 淡底色（与面板高亮行同一套 token）。
- **先做原型再落码**：一次性 HTML 原型在 `_tmp/skill-blocklist-proto/index.html`（git 忽略，用完删），确认手感后才写进 plugin/client.js。

## 第 2 轮（用户 2026-12-24 答 Q8）

- **单击 chip 的本体＝仍直接删（乙）**：甲（点本体选中、只有点 11px 的 × 才删）被否——删一个才是这列表最常做的事，整块可点比瞄 11px 的 × 省事。多选就靠拖动框选与 Ctrl+点。
- 原型在 `_tmp/skill-blocklist-proto/index.html`（一次性，摸完删）。

## 落地（2026-12-24，feat/blocklist-editor）

- 形状：一个纯 reducer `blocklistApply({names, sel, undo, redo}, action)` + `blocklistImport` / `blocklistExport` / `blocklistShortcut` / `blocklistBandHits`，组件只把 DOM 事件译成动作（plugin/client.js）。
- 用两个 arena 候选并排写同一份东西（各自 worktree），交叉评审后取 c1 为底、并入 c2 的两条测试（焦点离开框清选中、改动后焦点留在框里）与 c2 的禁用态 `tabIndex -1`。
- design 写在 docs/design-skill-reinject.md「设置页的名单编辑器」一节，用例 T-SK30–T-SK37 与真机 M-28 在 docs/testing-guide-skill-reinject.md。

## 事实（落码前就查过的）

- 字段是受控组件：`SkillBlocklistField` 从 `value`（逗号串）派生 `selected`，任何改动走 `onEdit(fieldKey, names.join(", "))`，父级只 `setEdits`，所以撤销栈放字段内即可，不碰宿主配置。
- 现状的删除入口是整块 chip 一个 button（onClick 移除），× 只是 `aria-hidden` 的装饰 span。
- 现有退格行为（`blocklistBackspace`）：搜索框空、光标在 0 且没有选中时，Backspace 把最后一个 chip 退回搜索框变成可编辑文字。新规矩下它在「没有选中」时才生效。
- 客户端测试把组件当纯函数调（React 被 stub），所以新逻辑仍要拆成纯函数导出（键位判定、导入解析、撤销步）才能钉住。
