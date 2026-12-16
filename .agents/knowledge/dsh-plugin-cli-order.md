---
kind: knowledge
status: confirmed
sources: "dsh CLI 实测（2026-12-16，profile npmprobe / npmprobe2 / npmprobe3）；README.md 安装表；docs/releasing.md 第 6 步"
updated: 2026-12-16
topic: plugin-cli
---

`dsh plugin` 的 `--profile` 是**子命令的选项**，必须写在 `add` 之前：`dsh plugin --profile web add <包>`。写成 `dsh plugin add --profile web <包>`（甚至 `dsh plugin add --help`）一律报 `required option '--profile' <name> not specified`——那个报错说的是参数顺序，不是包装不上。

- 2026-12-16 实测：`dsh plugin --profile npmprobe add dsh-adg-compact` 1.8 秒装到 0.25.3（走 npm registry，pnpm 12.8.1）；`… add dsh-adg-compact@next` 599ms 装到 0.25.4-rc.2；`dsh plugin add --profile npmprobe2 dsh-adg-compact` 直接报上面那句。
- 装完 `--profile npmprobe --dump-config` 里 `compaction-basic` 是 `disabled: true`，说明插件补丁生效。包本身不带 `adgc`，内核仍由提示条／设置页单独下载。
- README 两版原本把这条命令写成 `dsh plugin add --profile …`（错的），已改成 `dsh plugin --profile … add …`；dsh-market 卡面的安装命令本来就是对的形（plugin 在 add 前）。