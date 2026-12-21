---
title: dsh-adg-compact 真机（独立 DSH 实例）用例
owner: adg
status: current
last_reviewed: 2026-12-12
---

# 真机：在独立 DSH 实例里验证（M-1）

[testing-guide](testing-guide.md) 的 M-1（真机折一次、平台读取器能续接）可以在一个**独立 headless 实例**里跑，不动你在用的 web GUI。下列步骤于 2026-12-12 在 Windows 本机复现通过。

## 前置
- 一个已 `link:` 装本仓库 `plugin/` 的 headless profile。本机用 `adgtry`（`~/.dsh/profiles/adgtry`：`package.json` 依赖 `dsh-adg-compact: link:.../plugin`，bundles 含 `@deepseek-ai/dsh-headless`；`cordis.patch.yml` 配 Magpie 模型）。换机器就在 `~/.dsh/profiles` 下备一个等价的。
- `MAGPIE_GATEWAY_KEY` 已设，`http://127.0.0.1:3425/v1/models` 返回 200。

## 压低阈值（短会话才折得动）
`--patch` 叠加在 profile 之上、不改 profile 本身。写一个临时 patch（放 `_tmp/`，不进版本控制）：

```yaml
- id: agent-default-model
  config: { provider: magpie, model: "group/never-stuck" }
- id: dsh-adg-compact
  config: { minFoldTokens: 200, slimThresholdTokens: 300, protectMessages: 0 }
```

（直连 `i2yun` 端点偶发 502；用 Magpie 路由组 `group/never-stuck` 稳。）

## 跑一次折叠
```sh
dsh adgtry --patch _tmp/real/patch.yml "read plugin/package.json 与 plugin/lib/config.mjs；调用 fold，focus='adgtry real fold probe'；拒绝就再读 docs/design.md 再折；最终只输出最后一次 fold 的原文"
```
期望尾行形如 `folded N messages (turn T): A → B tokens, original in b<id>`。

## 证明平台读取器接受（续接）
```sh
dsh adgtry --patch _tmp/real/patch.yml --session-id session-<id> "Reply with exactly one word: RESUMED"
```
期望输出 `RESUMED`：加载即过平台的 `assertReleasedV4Relationships`，且能在该会话上继续跑一步。

## 事件与块核对（日志是 zstd）
```sh
S=~/.dsh/sessions/<workspace>/session-<id>/session.v4.jsonl.zstd
zstd -dc "$S" | grep -o '"type":"compaction/[a-z]*"' | sort | uniq -c   # start/summary/end 各 1
zstd -dc "$S" | grep -o 'compact-checkpoint' | head -1                  # 替换用的 user/message 在
zstd -dc "$S" | grep -o 'b<id>' | head -1                               # 块号可查
```

## 本次留档（2026-12-12）
独立 headless 实例 `adgtry` 折了 6 条消息、`4,295 → 350` token、块 `b7fea1efc36`；随后 `--session-id session-9fb9b064-…` 复开答出 `RESUMED`（加载+续接通过）。日志解压后 `compaction/start` / `compaction/summary` / `compaction/end` 各一，`compact-checkpoint` 在。

## 注意
- 踩过的坑（当时 `softGrowthRatio` 下限是 0.01；2026-12-21 起下限为 0，0 即关）：overlay 用非法值（如 `softGrowthRatio: 0.0002` < 当时的下限 0.01）会让整个插件条目不激活（平台 schema 校验只 warning）；调参必须用合法值。
- 这是 [人] 项；自动化的对应物是 `fold-e2e`（用平台校验器）与 `adgc selftest`。
