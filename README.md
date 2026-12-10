<div align="center">

# dsh-adg-compact

一款缓存友好的DSH tok节省插件

</div>

## 四个工具

- **fold** —— 将当前上下文折叠成一条笔记，只留现状事实，原文进本地归档，**模型可指定必须保留的信息**。
- **unfold** —— 把归档原文整块或按行读回来。
- **recall** —— 在归档里做全文检索，带上下文行。
- **budget** —— 报当前占用、归档内容，以及这次折叠会保护什么内容。

## 自动行为

- **增长提醒**：上下文涨满一个台阶就提醒大模型折叠。
- **强制折叠**：窗口占用到阈值（默认 90%）就强制折叠一次。
- **唤醒时折叠**：会话闲置超过时限阈值，下一轮首步先冷折叠一次（默认关闭，见设置页）。
- **工具结果减重**：过长工具输出按预算缩减（默认预算 4096 tokens），尽可能保留重要信息，原文归档可取回。
- **状态条与会话账**：输入框上方报折叠进度，下方报整个会话的「折 / 裁 / 压」累计。
  - 折：折叠次数
  - 裁：工具输出裁剪次数
  - 压：节省的上下文 token 数量

## 思想

- 上下文折叠只保留当前还成立的事实以及重要的历史，去除繁杂的过程、过时的信息。
- 工具输出在进入下一步 API 调用的上下文之前即被裁剪，避免不可预期的过长工具输出进入未命中缓存的上下文，且忠实于预算，尽可能保留有用的信息。
- 冷折叠仅在能够确认缓存过期的场景下，用更便宜的模型进行折叠以节省冷启动输入费用。该功能默认关闭，仅当您知道该功能的局限性时自行开启。

## 安装

插件入口是 `package/` 目录（`cordis.patch.yml` 所在处）——无论哪种方式，指到这里即可。远程地址末尾的 `#path:package` 就是指向这个子目录。

| 方式 | 操作 |
| --- | --- |
| 设置页 · 远程 | 「插件 → 添加插件」，填 `https://github.com/ADkun/dsh-adg-compact#path:package` |
| 设置页 · 本地 | 「插件 → 添加插件」，填 `package` 目录的绝对路径 |
| 命令行 · 远程 | `dsh plugin add --profile <profile> 'github:ADkun/dsh-adg-compact#path:package'` |
| 命令行 · 本地 | `dsh plugin add --profile <profile> link:<package 目录绝对路径>` |

尚未收录进 dsh-market；收录后可直接在市场里点击安装（见 [路线图](./docs/roadmap.md)）。

## 使用

- 让模型自己决定何时折叠;
- 在会话中告诉模型让其fold；
- 在输入框敲 `/fold [保留什么]` 立即折叠一次。（不推荐，如需手动触发更加推荐直接在会话里让模型fold）

## 文档

- 当前真相（设计）：[docs/design.md](./docs/design.md)
- 下一步做什么（路线图）：[docs/roadmap.md](./docs/roadmap.md)
- 怎么算没改坏（测试与验收）：[docs/testing-guide.md](./docs/testing-guide.md)
- 发版与维护：[docs/releasing.md](./docs/releasing.md)

## 许可证

MIT，见 [LICENSE](LICENSE)。
