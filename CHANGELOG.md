# Changelog

## v0.44.1

### 功能
- 新增真实 DSH 宿主验收入口 `scripts/verify-dsh-host.mjs`：自动建外部临时 `DSH_HOME`、最小 profile、link 插件、启动 web，并轮询健康报告。

### Bug 修复
- 真机验收的临时 `DSH_HOME` 明确放在工作区外，避免内核按 R6 以工作区受限身份运行后健康检查误报 `adgc version: unreadable`。
- 压缩接缝测试强制从本仓 `plugin/node_modules` 解析 `@deepseek-ai/dsh-compaction`，防止静默使用全局宿主包。

### 维护
- `TESTED_DSH` 更新为 `0.4.0-alpha.2`，健康清单与真实 alpha.2 宿主对齐。
