<div align="center">

<img src="./plugin/assets/icon.svg" width="96" height="96" alt="">

# dsh-adg-compact

**一款缓存友好、任务友好的 DSH token 节省插件**

<p>
<a href="https://github.com/ADkun/dsh-adg-compact/releases"><img src="https://img.shields.io/github/v/release/ADkun/dsh-adg-compact?label=release&amp;color=2ea44f" alt="release"></a>
<a href="https://github.com/ADkun/dsh-adg-compact/stargazers"><img src="https://img.shields.io/github/stars/ADkun/dsh-adg-compact?label=stars&amp;color=6e7681" alt="stars"></a>
<a href="./LICENSE"><img src="https://img.shields.io/github/license/ADkun/dsh-adg-compact?label=license&amp;color=0969da" alt="license"></a>
</p>

<p>
<img src="https://img.shields.io/badge/Windows-X64-0078D6?logo=windows&amp;logoColor=white" alt="Windows x64">
<img src="https://img.shields.io/badge/Linux-X64-FCC624?logo=linux&amp;logoColor=333333" alt="Linux x64">
<img src="https://img.shields.io/badge/macOS-X64-333333?logo=apple&amp;logoColor=white" alt="macOS x64">
<img src="https://img.shields.io/badge/macOS-arm64-333333?logo=apple&amp;logoColor=white" alt="macOS arm64">
</p>

简体中文 · [English](./README.en.md)

</div>

## 六个工具

- **fold** —— 将当前上下文折叠成一条笔记，只留现状事实，原文进本地归档，**模型可指定必须保留的信息**。
- **unfold** —— 把归档的原文读回来：折叠成的块，或被裁剪暂存的工具输出，整块或按行。
- **recall** —— 在归档里做全文检索，带上下文行。
- **budget** —— 报当前占用、归档内容，以及这次折叠会保护什么内容。
- **delay** —— 报当前「大阶段」的完成度（1–100），半强制提醒推到阶段末尾。
- **stash** —— 折叠前把重要内容存起来：下一次折叠后原样带回上下文一次，带过这次折叠后即删（一次性）；传空串清空。

## 自动行为

- **渐进升级提醒**：上下文涨满一个台阶就提醒折叠——第 1 次软提醒（问大阶段是否结束）、第 2 次半强制、第 3 次及以后强制；档位逐级上升，软提醒与半强制只出现一次。
- **软提醒与 delay**：软提醒追问「大阶段是否结束」，模型可用 `delay` 报完成度把第 2 次提醒推到阶段末尾；`delay` 每周期只能用一次。
- **强制折叠**：窗口占用到阈值（默认 80%）就强制折叠一次。
- **闲置折叠**：会话闲置到「闲置时间」后自动折一次，三选一、默认关——**闲置预热折叠**趁缓存还没过期折一次：默认由主会话模型发起（`idleFoldWarmTrigger` 为 `session`，投一条英文合成消息请模型自己调 `fold`，focus 自定，多一圈前台往返）；也可设为 `direct`，改由插件直接跑与 `/hotfold` 空输入相同的那次折叠（不写合成消息、少一圈前台往返、无 focus）。**闲置唤醒冷折叠**在缓存已过期后的下一轮首步，用 `summaryModel` 冷折一次。预热折叠若发现缓存失效，会在输入框上方提示。
- **折叠后补回 skill**：用户 `/名称` 调用、模型经 `skill` 工具或 PTC 加载过的 skill 一旦在效，只有 fold 把它的正文带走之后，下一步若正文不在上下文才原样补回（固定英文框定行 + 原文）；刚加载、还没被折走时不补重复副本。释放：在输入框下方统计条（`▾`）的 skill 账本里取消勾选，或让模型在 `fold` 的 `release` 参数点名；同名再被真实加载一次即复活，永久不要的放进设置页「不重注入的 skill」名单。
- **工具结果减重**：过长工具输出按预算缩减（默认预算 8192 tokens），按预算尽可能保留信息，原文归档可取回。
- **指令变更发 diff**：AGENTS.md 这类指令文件改了一行，只把相对上次注入的那份的改动发出去（行级 diff，前后各三行上下文），不再每次重发整份——小文件、改动过大、或宿主给的校验说这段正文不是那份文件时仍发全文：前两者 diff 不省，后者宁可不省也不发错的。
- **官方压缩接管**：DSH的 `/compact` 命令按平台节奏驱动折叠（压力接口留给外部宿主与评测台），效果同 `fold`；宿主自带的 compaction-basic 为它让位。
- **状态条与会话统计**：输入框上方报折叠进度，下方报整个会话的「折 / 裁 / 压」累计。
  - 折：折叠次数
  - 裁：工具输出裁剪次数
  - 压：节省的上下文 token 数量

## 思想

- 将整个任务区分成“大阶段”，由工作模型预估大阶段的完成进度，本插件根据预估值计算折叠的位点。
- 上下文折叠只保留当前还成立的事实以及重要的历史，去除繁杂的过程、过时的信息。
- 工具输出在进入上下文之前即被裁剪，避免不可预期的过长工具输出进入未命中缓存的上下文，且忠实于预算，尽可能保留有用的信息。
- 冷折叠仅在能够确认缓存过期的场景下，用更便宜的模型进行折叠以节省冷启动输入费用；预热折叠则在缓存还没过期时，趁热请主会话模型自己折。两者默认关闭，仅当您知道该功能的局限性时自行开启。

## 安装

插件入口是 `plugin/` 目录（`cordis.patch.yml` 所在处）——无论哪种方式，指到这里即可。远程地址末尾的 `#path:plugin` 就是指向这个子目录。

| 方式 | 操作 |
| --- | --- |
| 市场 · 点击 | dsh-market 的插件页点「安装」：条目带 npm 名时装的是 npm 包 `dsh-adg-compact`，没带时用 Release 的稳定名 `dsh-adg-compact.tgz`——同一份内容 |
| 设置页 · 远程 | 「插件 → 添加插件」，填 `https://github.com/ADkun/dsh-adg-compact#path:plugin` |
| 设置页 · 本地 | 「插件 → 添加插件」，填 `package` 目录的绝对路径 |
| 命令行 · npm | `dsh plugin --profile <profile> add dsh-adg-compact`——从 npm 装 CI 发布的那份；钉版本写 `dsh-adg-compact@<版本>`，要预发布写 `dsh-adg-compact@next` |
| 命令行 · 远程 | `dsh plugin --profile <profile> add 'github:ADkun/dsh-adg-compact#path:plugin'` |
| 命令行 · 本地 | `dsh plugin --profile <profile> add link:<plugin 目录绝对路径>` |

`--profile` 要写在 `add` 前面：写成 `dsh plugin add --profile …` 会报 `required option '--profile' <name> not specified`，那是参数顺序，不是装不上。

装完还要有内核：这份 npm/git 包里不带 `adgc`。缺内核时输入框上方会出现一条红色提示，点「安装」下载一次（约 3 MB，校验后落到 `~/.dsh/state/dsh-adg-compact/bin`），下一次调用工具即生效，不用重启 DSH；也可以到设置页「更新与内核」点「下载内核」。它不会自己下载。

## 使用

- 让模型自己决定何时折叠;
- 在会话中告诉模型让其fold；
- 在输入框敲 `/hotfold [保留什么]`（热折叠，复用会话缓存前缀）或 `/coldfold [保留什么]`（冷折叠，强制冷请求、不复用缓存）立即折叠一次。（不推荐，因为模型更知道需要保留什么）

## 文档

本节文档均为中文；英文版 [README.en.md](./README.en.md) 是译文，如有出入以本页为准。

- 当前真相（设计）：[docs/design.md](./docs/design.md)
- 下一步做什么（路线图）：[docs/roadmap.md](./docs/roadmap.md)
- 怎么算没改坏（测试与验收）：[docs/testing-guide.md](./docs/testing-guide.md)
- 发版与维护：[docs/releasing.md](./docs/releasing.md)

## 许可证

MIT，见 [LICENSE](LICENSE)。
