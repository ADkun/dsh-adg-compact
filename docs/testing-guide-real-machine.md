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

## 没有现成 adgtry 时：临时实例全自动跑 M-1

没有 `adgtry` profile（或不想碰本机任何既有 profile）时，按下面步骤在**工作区外的系统临时目录**建一次性 `DSH_HOME` 与 headless profile，全自动跑完折叠与续接，跑完删除整个临时目录。它已在 Windows + Magpie 网关实测通过。

前置同上一节：`MAGPIE_GATEWAY_KEY` 在环境里已设、`http://127.0.0.1:3425/v1/models` 可达，且模型 `group/never-stuck` 在网关里存在（可用 `curl` 该接口核对模型 id）。所有命令在 Git Bash（Windows）或 shell（Linux / macOS）里执行；`BIN` 指向当前安装的 dsh 入口（全局 npm 安装时可用 `$(npm root -g)/@deepseek-ai/dsh/lib/bin.js`，也可用 `which dsh` 顺藤摸瓜找到真实 `lib/bin.js`）。

1. **建外部临时 `DSH_HOME`、link 插件并加 headless**（临时目录必须在工作区外，否则内核按 R6 以工作区受限身份运行；`add` 会自动初始化 profile 并把包加进 `bundles`）：

```sh
TMPHOME=$(mktemp -d "${TMPDIR:-$LOCALAPPDATA/Temp}/adgc-m1-home-XXXXXX")
BIN="$(npm root -g)/@deepseek-ai/dsh/lib/bin.js"
PKG_DIR="$PWD/plugin"
DSH_HOME="$TMPHOME" node "$BIN" plugin --profile m1test add "link:$PKG_DIR"
DSH_HOME="$TMPHOME" node "$BIN" plugin --profile m1test add link:"$(npm root -g)/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-headless"
```

确认 `profiles/m1test/package.json` 的 `dsh.profile.bundles` 里有 `@deepseek-ai/dsh-headless`（`add` 没写进去就手工补上），且 `dependencies` 里的 `dsh-adg-compact` 是 `link:` 指向本仓库 `plugin/`。

2. **写 profile 的 `cordis.patch.yml`**（密钥只写环境变量名 `apiKeyEnv`，绝不把密钥值写进文件；`binary` 指向你要验的那一份内核可执行文件）：

```yaml
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      magpie:
        displayName: Magpie
        apiKeyEnv: MAGPIE_GATEWAY_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:3425/v1
        models:
          - id: group/never-stuck
            name: Magpie Never Stuck
            contextWindow: 1048576
            maxTokens: 8192
            input: [text]
            reasoningEfforts: { "off": none, low: low, medium: medium }
        defaultMaxTokens: 8192
- id: agent-default-model
  config: { provider: magpie, model: group/never-stuck, reasoningEffort: low }
- id: dsh-adg-compact
  config:
    minFoldTokens: 200
    slimThresholdTokens: 300
    protectMessages: 0
    summaryEffort: low
    binary: "<绝对路径>/adgc.exe"
```

先用 `DSH_HOME="$TMPHOME" node "$BIN" --profile m1test --dump-config` 核对：`- id: dsh-adg-compact` 在，且其 `compaction-basic` 条目块里是 `disabled: true`。

3. **折叠、核对日志并续接**（在本仓库根目录跑，prompt 让模型读文件后调 `fold`）：

```sh
DSH_HOME="$TMPHOME" node "$BIN" --profile m1test "Use the read tool to read plugin/package.json and plugin/lib/config.mjs, then call the fold tool once with focus='M-1 release probe'; if refused, read AGENTS.md and fold again; finally output the exact text returned by fold."
```

期望末段出现 `folded N messages ...`。随后在 `$TMPHOME/sessions/*/session-*/session.v4.jsonl.zstd` 里找刚生成的会话文件（用 `zstd -dc` 解压核对：`compaction/start` → `compaction/summary` → 带替换正文的 `user/message` → `compaction/end` 顺序齐全），取目录名 `session-<uuid>` 再重开一次：

```sh
DSH_HOME="$TMPHOME" node "$BIN" --profile m1test --session-id session-<uuid> "Reply with exactly one word: RESUMED"
```

输出 `RESUMED` 即证明平台日志读取器接受该折叠日志且能续接。最后清理临时目录：`rm -rf "$TMPHOME"`（连同它自己的 state 槽与 stage 内核一起删掉，不碰真实 `~/.dsh`）。

## 注意
- 踩过的坑（当时 `softGrowthRatio` 下限是 0.01；2026-12-21 起下限为 0，0 即关）：overlay 用非法值（如 `softGrowthRatio: 0.0002` < 当时的下限 0.01）会让整个插件条目不激活（平台 schema 校验只 warning）；调参必须用合法值。
- 这是 [人] 项；自动化的对应物是 `fold-e2e`（用平台校验器）与 `adgc selftest`。
