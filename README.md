<div align="center">

# dsh-adg-compact

把一段已经收工的对话折成一条自己看得懂的笔记，原文留在本地、随时原样取回——是折叠，不是有损压缩。

</div>

DSH 的上下文折叠插件。

## 四个工具

- **fold** —— 把一段已沉降的对话折成一条笔记，原文进本地归档。
- **unfold** —— 把归档原文整块或按行读回来。
- **recall** —— 在归档里做全文检索，带上下文行。
- **budget** —— 报当前占用、归档内容，以及这次折叠会保护谁。

## 自动行为

- **增长提醒**：上下文涨满一个台阶就在下一步开头提醒——催你折，且明说"折叠是检查点、不是收工"。
- **强制折叠**：窗口占用到阈值（默认 90%）就自己折一次，先归档、可回滚。
- **唤醒时折叠**：会话静默超过阈值，下一轮首步先走冷路折一次（默认关闭，见设置页）。
- **工具结果减重**：超大的工具输出按形状削短，只改模型看到的文字，工具的规范值不动。
- **状态条与会话账**：输入框上方报折叠进度，下方报整个会话的「折 / 裁 / 压」累计（落归档、重载仍在）。

## 安装

在 profile 的 `package.json` 里加依赖，并挂进 `dsh.profile.bundles`：

```json
"dsh-adg-compact": "link:<本仓库>/package"
```

再在 `node_modules` 建同名软链（Windows 用 `mklink /J`）。内核随插件发布；从源码构建用 `cargo build --release`（Windows 沙箱下先设 `TMP=$PWD/_tmp/cctemp TEMP=$PWD/_tmp/cctemp`）。

## 使用

- 让模型自己决定何时折；也可以在输入框敲 `/fold [保留什么]` 立即折一次。
- **设置 → 上下文折叠** 调全部选项（每行标签后带 `?` 说明，配置项与默认值也可在 [docs/design.md](./docs/design.md) 查），保存即生效、不用重启。
- **清理**：同一页的「清理」面板按天数清掉工具输出暂存，并一并删除本地已删会话对应的归档数据；清理按钮需点两次确认。

## 文档

- 当前真相（设计）：[docs/design.md](./docs/design.md)
- 下一步做什么（路线图）：[docs/roadmap.md](./docs/roadmap.md)
- 怎么算没改坏（测试与验收）：[docs/testing-guide.md](./docs/testing-guide.md)
- 发版与维护：[docs/releasing.md](./docs/releasing.md)

## 许可证

MIT，见 [LICENSE](LICENSE)。
