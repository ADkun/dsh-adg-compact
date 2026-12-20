---
title: dsh-adg-compact 发布与维护
owner: adg
status: current
last_reviewed: 2026-12-19
---

# 发布与维护

一次发布 = 打一个 Tag。CI 把 Tag 变成 Release：先验版本与可自动化的测试，再在四个平台各自编译、各自自检，最后由一台机器统一打包、算校验和、挂到 Release 上，并把同一份插件包发上 npm。人只做三件事：改版本号、打 Tag、验收产出的四份内核 zip、插件 tgz（版本名一份，市场指的那个稳定名一份，同一份字节）与 npm 上的同名同版本包。

适用范围：发版、坏版本处置、依赖与平台维护。日常改动怎么验，见 [testing-guide](testing-guide.md)；插件是什么、怎么装，见 [README](../README.md)。

## 版本号只有一处可改

| 位置 | 谁写 | 谁校验 |
| --- | --- | --- |
| `Cargo.toml` 的 `[workspace.package].version` | 人，唯一的真相源 | `scripts/check-version.mjs`，CI 第一道 |
| `plugin/package.json` 的 `version` | `node scripts/check-version.mjs --sync` 生成，不手改 | 同一个脚本 |
| `plugin/package-lock.json` 的根版本（顶层 `version` 与 `packages[""].version`） | 同一条 `--sync` 一并写，不手改 | 同一个脚本 |
| git Tag `vX.Y.Z` | 人打 | CI 的 verify 阶段拿它和上面各处比对 |

每个 `crates/*/Cargo.toml` 必须写 `version.workspace = true`——脚本会遍历 `crates/` 逐个检查，拒绝任何硬编码的 crate 版本。这样一次发布不可能发出两个版本号。

插件**发 npm 包** `dsh-adg-compact`（首个版本 0.25.3）：publish 阶段把 `npm pack ./plugin` 出的版本名那份 tgz 原样 `npm publish`——包里带 `LICENSE`，与挂 Release 的那份同一份字节。`plugin/package.json` 与 `plugin/package-lock.json` 的根版本仍随每次发版一起走：`node scripts/check-version.mjs --sync` 一并写、同一脚本校验（顶层 `version` 与 `packages[""].version` 两处一起改，避免它悄悄停在旧版本）。

用户拿到它的入口有三个，同一份字节：**dsh-market 的条目**（见下）、**npm 包**（`dsh plugin --profile web add dsh-adg-compact`）与**设置页的自更新**（认版本名那份 tgz）。流水线仍每次多挂一份不带版本号的稳定名副本 `dsh-adg-compact.tgz`（`releases/latest/download/dsh-adg-compact.tgz`）：它是市场条目原先指向的地址，也是直装用的稳定地址；但只把版本名那份算进 `SHA256SUMS.txt`。

条目本身在 `awesome-dsh-plugin/awesome-dsh-plugin`：一个 YAML 就是一个插件（`data/plugins/<owner>__<repo>--<子目录>.yml`），dsh-market 读的就是这份目录——改条目＝去那个仓库提 PR，本仓库里只有这份条目的底稿（`_tmp/`，不进版本控制）。**这条已经合并**：PR #22665 于 2026-12-13 并入该仓库 `main`（合并提交 `817e256`，只加一个文件 `data/plugins/ADkun__dsh-adg-compact--package.yml`），合并后的 YAML 与本仓库底稿逐字节相同、`tarball` 仍是浮动别名；拿 dsh-market 的 `sources.js` + `release-updates.js` 对着线上这份文件复探，解出 `{repo: ADkun/dsh-adg-compact, asset: dsh-adg-compact.tgz, manifest: package/package.json}`、版本 `0.21.2`、升级目标 `releases/download/v0.21.2/dsh-adg-compact.tgz`。

**条目随子目录改指（PR #22748，待合入）**：插件包目录由 `package/` 改名 `plugin/`，这条目录也随之从 `data/plugins/ADkun__dsh-adg-compact--package.yml` 改名为 `…--plugin.yml`，`url`、`name`、`icon` 的末段一并由 `package` 换成 `plugin`。为什么子目录叫 `plugin` 不叫 `package`：dsh-market 的 `pluginName()` 从条目的 `#子目录` 取市场卡片标题——只有子目录名是 `dsh`、`plugin` 这类容器名时才回退成仓库名；`package` 不在这个集合里，目录名就被当成标题、在卡面上显示成 "package"。改叫 `plugin` 后标题就落回仓库名。

**条目的版本号从 npm 来**：awesome-dsh-plugin 的 `scripts/probe-npm.mjs` 每晚读仓库里 `plugin/package.json` 的 `name`，到 npm registry 查同名包并核对 `repository` 回指本仓库，通过就写 `data/npm-map.json` 的 `npm` / `version`，构建时进 `plugins.json`。0.25.3 之前没有 npm 包，那条的 `npm` 与 `version` 都是 `null`，卡片上不显示版本号；发布后下一轮探针会写上 `dsh-adg-compact` / `0.25.3`。

**npm 字段为空时**，更新能力不受影响，但走的是另一条路：dsh-market 对「按 URL 装」的插件单独有一套判定（v1.88 的 `lib/release-updates.js`）——条目的 tarball 只要是 `releases/latest/download/<asset>.tgz` 这个**浮动**形状，它就 HEAD `github.com/<repo>/releases/latest`，从 302 的 Location 里取出 tag（要求形如 `v1.2.3`），读该 tag 下的 `plugin/package.json` 校验 `name` 对得上、`version` 与 tag 一致，再把升级目标换成 `releases/download/<tag>/<asset>` 与已装版本比较。v0.21.1 对着真实 Release 实测：别名条目解出 `{repo: ADkun/dsh-adg-compact, asset: dsh-adg-compact.tgz, manifest: package/package.json}`，版本判为 `0.21.1`。

**npm 字段为空时**，稳定名不只是给人复制的地址：它同时是「市场认可的形状」和升级目标里的文件名。**别把条目改成钉死版本号**——钉死之后这套判定直接解不出（实测返回 `null`），市场从此不再检查这一条的更新，而卡片上那点版本号并不值得这个代价。

**npm 字段为空时**，同一个稳定名地址还会被 pnpm 钉死在 lock 里。这条是 v0.21.1 实测出来的，别再凭直觉写升级指引：`add` 同一个 URL、`update <包名>`、`add --force <URL>` 三种都不会重新解析（输出是「Lockfile is up to date, resolution step is skipped」），装着的仍是旧版本；只有 `remove` 之后重 `add` 才取到新的（0.21.0 → 0.21.1 ✓）。所以那时市场装法的老用户升级有两条路，都不靠 `add` 同一个地址：**设置页的「更新到 vX.Y.Z」**——它直接替换安装副本里的文件，实测把 0.21.0 换成 0.21.1，之后普通 `dsh plugin install` 报 already up to date、不会把它拉回去（pnpm 不校验已装文件的内容）；**在市场里点更新**——它换的是钉死 tag 的 URL，pnpm 看到新地址必然重新解析。命令行仍是 `remove` + `add` 两步。

条目有 npm 字段后，dsh-market 的 `installTargetFor` 改走 npm 名（安装命令 `dsh plugin --profile web add dsh-adg-compact`），更新检查看 registry 的 latest；`catalogReleaseSourceOf` 见 `entry.npm` 非空直接返回 null，上面那条 URL 判定就此让位——所以 `npm publish` 必须每版都跑，`latest` 不能停在 0.25.3。

## 一次发布

1. **预检**：跑 [AGENTS](../AGENTS.md) Quality Gates 里可执行的那几行（插件用例、内核用例、`selftest`、版本一致性、`check-docs`）与人工项 M-1；[评] 类的「对抗评审」「冷启动三问」只在发布流程本身改过时补做。M-4 按 [testing-guide](testing-guide.md) 的人工 review 表执行。
2. **改版本**：编辑 `Cargo.toml` 的版本，然后
   `node scripts/check-version.mjs --sync`（一并写 `package.json` 与 `package-lock.json` 的根版本）。`--sync` 只动 package 两处；`Cargo.lock` 里三个 path crate（`adgc` / `adgc-core` / `adgc-store`）的版本也要一起走——改完版本跑一次 `cargo build --release` 让 lock 跟上（随后 `cargo build --release --locked` 应直接通过），否则 verify 的 `cargo build --locked` 会报 `cannot update the lock file … because --locked was passed`（v0.18.1 首发即踩过）。提交 `release: vX.Y.Z`。
3. **打 Tag 并推**：
   `git tag -a vX.Y.Z -m "vX.Y.Z"`，`git push origin HEAD --follow-tags`（用 HEAD 而不是写死分支名）。
4. **看 Actions**：`release` 工作流依次跑 verify → build（四平台并行）→ publish。红了先看「坏版本」：瞬时故障用 Re-run failed jobs，确需改内容才删 Tag 重打。
5. **验收 Release**：四份内核 zip、插件 `dsh-adg-compact-<版本>.tgz`、市场指向的稳定名 `dsh-adg-compact.tgz`（与版本名那份字节相同，`cmp` 一下）与 `SHA256SUMS.txt` 齐全；插件 tgz 里有 `LICENSE`；任取一份 zip 解压，`adgc selftest` 14 项全过；带 `-` 的 Tag 应被自动标成 Pre-release。npm 上 `npm view dsh-adg-compact dist-tags` 对得上：正式版的 latest 与本次版本同号，预发布则 next 是本次版本、latest 仍停在上一个正式版；`npm view dsh-adg-compact@<版本> repository.url` 回指本仓库。
6. **干净 profile 装一遍**：市场条目现在认 npm 名（`dsh plugin --profile <新名字> add dsh-adg-compact`），稳定名 URL 与设置页自更新各走各的；只有这一步能证明市场那条真能装上。
   `dsh plugin --profile <新名字> add dsh-adg-compact` 与 `dsh plugin --profile <新名字> add https://github.com/ADkun/dsh-adg-compact/releases/latest/download/dsh-adg-compact.tgz` 都应落在这次发布的版本号上，且不需要 `allowBuilds` 授权；再 `dsh --profile <新名字> --dump-config` 里 `dsh-adg-compact` 已挂载、`compaction-basic` 让位。已有 `link:` 的开发树不算数，那个 profile 留着当下一版的试验田就行。
   **新版本刚发布时，裸名 `add dsh-adg-compact` 可能仍落到上一个稳定版**：这是 pnpm `minimumReleaseAge` 的供应链保护，不是发布失败；验收新版本用 `add dsh-adg-compact@<版本>` 或稳定名 URL，窗口过去后再核裸名。
7. **装一版试**：把配置项 `binary` 指到解压出的绝对路径（目标机没有本地 `target/` 时才放进 `plugin/bin/`），起一个 headless 会话折一次。

## CI 的三个阶段

| 阶段 | 机器 | 做什么 | 失败通常意味着 |
| --- | --- | --- | --- |
| verify | ubuntu-latest | 版本一致（Cargo / package.json / package-lock / Tag）；`cargo test --release --locked`；`adgc selftest`；`npm ci --prefix plugin`；`node --test "plugin/test/*.test.mjs"`（跑的就是刚编出来的内核） | 代码没全绿，或 Tag 与版本号对不上 |
| build | 每个目标一台机器（macOS 两架构都在 Intel runner 上交叉编译） | `cargo build --release --locked --target …`；能本机执行的跑 `selftest`，arm64 用 `lipo` 验 Mach-O 架构 | 某个平台的编译链或平台相关代码坏了 |
| publish | ubuntu-latest | 下载四份二进制，逐平台打 zip；打包前把仓库根的 `LICENSE` 复制进 `plugin/`（MIT 要求随副本走，而 npm 只收包根那份），`npm pack ./plugin` 产出插件 tgz，版本名那份算进 `SHA256SUMS.txt`，再复制一份稳定名 `dsh-adg-compact.tgz` 给市场（不进校验和，用 `[0-9]` 限制只命中版本名那份）；先 `gh release create` / `upload` 把资产挂上 Release，再把版本名那份 tgz `npm publish "./dist/…"` 上 npm（路径必须带 `./`，否则 npm 把它读成 GitHub 短名去 clone；正式版 `latest`、带 `-` 的预发布 `next`；凭据由 npm 受信发布者按 OIDC 签发，仓库里不存密钥） | 资产命名或权限问题（`contents: write` / `id-token: write`） |

**Release 先、npm 后，这个次序是行为不是风格**：npm 上的版本收不回来，Release 可以重跑补齐。反着排，Release 那一步失败就留下一台「npm 装得上、内核却下不到」的版本——`downloadCore` 打 `/releases/tags/vX` 拿 404、报 `no-release`，用户没有绕路，只能等重跑。现在的次序把同样的失败降成「Release 已有资产、npm 还看不到新版」：市场探针与 `dsh plugin add` 晚几分钟，装上的机器内核照常可下。两步重跑都幂等（npm 先 `npm view` 预检、Release 存在则 `--clobber` 上传），所以 Re-run failed jobs 就能走到终态。`scripts/check-release-order.mjs` 在 verify 里盯着这两步的先后，改乱了当场红。

插件用例只在 verify 跑一次（Linux）；Windows、Linux、macOS x86_64 各跑 `selftest` 作为本机烟测——它是 14 条端到端不变量，不依赖 Node。macOS arm64 在 Intel runner 上交叉编译，无法本机执行，改用 `lipo -archs` 确认产物真是 arm64。

墙钟预期：正常约 8 分钟。GitHub 的 macOS arm64 runner 很紧缺，排队超过 15 分钟会被取消，所以 arm64 不排 arm runner，而在 Intel runner 上交叉编译；这是为交付稳定性做的取舍，不是省测试。

`publish` 的 npm 一步不存任何密钥：npm 上给包 `dsh-adg-compact` 建了**受信发布者**（GitHub Actions · `ADkun/dsh-adg-compact` · `release.yml` · 勾了允许 `npm publish`），job 的 `id-token: write` 让它用 OIDC 换一张只活一分钟的发布凭据。npm 账号已开两步验证（Windows Hello 安全密钥）；发布这一步用 node 24，因为受信发布要 npm ≥ 11.5.1，node 22 自带的 npm 还不够。改了 workflow 文件名就等于改了信任对象——npm 包设置里那一项要同步改，否则下一次发布认不上。

不放心可以先空跑：Actions → release → Run workflow（`workflow_dispatch`）只跑 verify，`build` / `publish` 带 `if: startsWith(github.ref, 'refs/tags/')` 会跳过，不会产出半套资产。

**平台契约那条用例在 CI 会 skip**：`fold-e2e` 里「平台能加载这份日志」需要宿主安装包 `@deepseek-ai/dsh-session-format-v3-to-v4`，Linux runner 上没有，用例自动跳过、`node --test` 仍然 exit 0。所以 R1 在 CI 是「未执行」而不是「已通过」——发版必须真机跑 M-1，别把 CI 绿当成 R1 的证明。

## 产物长什么样

| 目标 | 资产名 | 里面 |
| --- | --- | --- |
| Windows x64 | `adgc-<version>-x86_64-pc-windows-msvc.zip` | `adgc.exe` |
| Linux x64 | `adgc-<version>-x86_64-unknown-linux-gnu.zip` | `adgc` |
| macOS Intel | `adgc-<version>-x86_64-apple-darwin.zip` | `adgc` |
| macOS Apple Silicon | `adgc-<version>-aarch64-apple-darwin.zip` | `adgc` |
| 任意平台（插件本体） | `dsh-adg-compact-<version>.tgz` | 设置页「更新」按钮安装的 npm pack 包 |
| 任意平台（插件本体） | `dsh-adg-compact.tgz` | dsh-market 条目指向的稳定名，地址 `releases/latest/download/dsh-adg-compact.tgz` 不随版本变；与上一行同一份字节 |

另有 `SHA256SUMS.txt`：只列版本名的那份 tgz（稳定名副本是同一份字节，不重复计入）。下载后先校验再解压——Linux 用 `sha256sum -c SHA256SUMS.txt`，macOS 自带的是 `shasum -a 256 -c SHA256SUMS.txt`。

## 安装一份发布二进制

- **验收发布二进制**：把配置项 `binary` 指向解压出的绝对路径——它是候选顺序的第一位。别只看 `plugin/bin/`：同一台机器上若存在本地 `target/release/`，那一档会抢先，你测到的其实是自己刚编的版本。
- 只有目标机没有本地 `target/` 时，放进 `plugin/bin/` 才会被选中（它排在 `target/debug` 之后、`PATH` 之前）。
- macOS / Linux 解压后记得 `chmod +x`（CI 打包时已带上可执行位，个别解压工具会丢）。
- 无论放哪，插件都会先把它 stage 到 `~/.dsh/state/dsh-adg-compact/bin` 再运行：工作区里的可执行文件会以受限身份被拉起，写 `~/.dsh` 一律"拒绝访问"（设计里的 I21）。
- **设置页的两个动作**：内核行报的是 `bin/adgc` 自己 `--version` 的版本，缺内核时显示「下载内核」、比插件旧时显示「更新内核」，两者都按 asset digest（缺失时 SHA256SUMS）校验后放进上述 `bin/`，写完停一次内核子进程让新的接管（不需要重启宿主）；配置里钉死了「内核二进制路径」时只给说明、不给按钮，属预期行为。插件行是「检查更新 / 更新到 vX」：下载插件 tgz、校验后替换安装副本，然后要求重启。开发者本地的 `link:` 安装与含 `.git` 的源码树会被拒绝，同属预期行为。

## 版本号语义

- 0.x 期间：有行为变化或破坏性改动 → 进 minor（`0.2.0`）；只修缺陷 → patch（`0.2.1`）。
- 预发布：`v0.2.0-rc.1` 这种带横线的 Tag，CI 会自动标 Pre-release，不占「Latest」。`[workspace.package].version` 也要写成同一个 `0.2.0-rc.1`（含 `-rc.N`）再 `--sync`：Tag 与 Cargo 版本逐字比对，差一个后缀就是 MISMATCH。预发布也是「只验发布链、不动用户手里那版」的正规办法：`latest` 不动，dsh-market 卡片读的就是 latest，所以一次空版本不会推到卡片上。
- 1.0 的判据写在 [roadmap](roadmap.md)：四个平台连续两次发布无需改动本工作流、M-4 在 Linux 与 macOS 各有留档、工具 schema / 配置键 / 归档块格式 / `adgcUpdate` 四方法契约稳定。

## 坏版本与回滚

- **已发布的 Tag 不移动、不重打**：删 Tag 只对本地有效，已经下载的人手里仍留着那个版本号，重打只会让同名 Tag 指向不同内容。
- 坏版本的处理是**发下一个 patch**，并在旧 Release 的说明里写清「建议升级到 x.y.z+1」；需要时把它改成 Pre-release 或编辑说明，资产与 Tag 都保留。
- **CI 红了、Release 没建出来**：此时还没有任何人下载过这一版，先试 Actions 的「Re-run failed jobs」（瞬时故障、镜像抽风）；只有确定要改内容时才删远端与本地 Tag 重打同一版。
- **任一平台构建失败，publish 不会运行**：`publish` 依赖整个 `build` 矩阵，矩阵里一条腿红了，整个 build 判失败，Release 一个资产都不会产出——不会出现「其余平台照常发布」或半套资产。好在这时按上一条走重跑或重打即可，不必为此进一个 patch。

## 维护例行

| 何时 | 做什么 | 算通过 |
| --- | --- | --- |
| 每次发版 | 上面的发布流程 | Release 四资产 + 校验和齐全 |
| 依赖升级 | `cargo update`，必要时调 `workspace.dependencies` | Quality Gates 全绿；发版流程照常 |
| 升 Rust 底线 | 改 `Cargo.toml` 的 `rust-version` 与 [README](../README.md) 的构建说明 | 四个平台都能编译 |
| 加平台 | `release` 工作流的 matrix 加一行；[testing-guide](testing-guide.md) 的 M-4 补该平台留档 | 该平台资产出现在 Release |
| 改图标 | 改 `scripts/gen-icon.mjs` 的表 → `--png` 重出位图 → 插件页与设置页各看一眼 | `node scripts/gen-icon.mjs --check` exit 0 |
| 动归档格式 | 先读设计里的 Block 不变量：块 id 不可复用、只增不减；改变旧归档可读性属破坏性改动 | 旧归档仍能 `unfold` / `recall` |
| 改文档 | 同步 design / roadmap / testing-guide / 本文与 [AGENTS](../AGENTS.md) | `check-docs` 退出码 0 |
| 改更新 / 下载逻辑 | 保证 Release 仍带 tgz；跑 `update.test` 与真机 M-8 / M-9 | 设置页三个动作都在真机上走通 |

## 首发之后仍欠什么

- **v0.1.0 已发布**（2026-12-09）：四平台 zip 与 `SHA256SUMS.txt` 齐备，校验和全部对得上；Windows 资产解压后 `adgc selftest` 14/14 通过，Unix 资产保留 0755 可执行位。这次踩过的两个坑已写进 CI：Node 22 不认 `node --test <目录>`（改文件 glob）、表单用例缺 `@deepseek-ai/schemastery`（verify 先 `npm ci --prefix plugin`）。
- **v0.2.0 已发布**（2026-12-09）：四平台 zip、插件 `dsh-adg-compact-0.2.0.tgz` 与 `SHA256SUMS.txt` 齐全，校验和全对；Windows 资产 `selftest` 14/14，两个 macOS 产物经 Mach-O 头确认分别为 arm64 / x86_64，Linux 产物为 ELF。发布路径踩过两个坑：publish 先下载 artifacts 再 checkout 会被 `clean:true` 删掉，macOS arm runner 排队 15 分钟会被取消（改在 Intel runner 交叉编译并用 `lipo` 验架构）。
- **v0.2.0 起**：Release 必须同时带插件 tgz，设置页才能自更新；`publish` 已加 `npm pack`，验收时把 tgz 也列入清单。
- **v0.18.1 已发布**（2026-12-12）：五个内部重构（提醒模块 / 22 键配置单一描述源 / 折叠裁决 `plan.mjs` / slim 字节接缝 `slim-protocol.mjs` / 内核提示条 `kernelBannerView`）后首发；四平台 zip + 插件 `dsh-adg-compact-0.18.1.tgz` + `SHA256SUMS.txt` 齐全，Windows 资产校验和一致、`selftest` 14/14。踩坑：版本 bump 后忘更新 `Cargo.lock`，verify 因 `--locked` 失败（已补进「一次发布」第 2 步）。
- **v0.19.0 已发布**（2026-12-12）：四平台 zip、插件 `dsh-adg-compact-0.19.0.tgz` 与 `SHA256SUMS.txt` 齐全；这一版带 302 例插件用例与 95 例内核用例。
- **v0.20.0 已发布**（2026-12-13）：切口标记描述符化（内核只写「切了什么」，取回把手归 JS 渲染）、手动钉死半强制阈值、免减重工具列表 `slimSkipTools`、低频键收进高级组、还原默认两击填表；四平台 zip + 插件 `dsh-adg-compact-0.20.0.tgz` + `SHA256SUMS.txt` 齐全，五份校验和逐一比对一致，Windows 资产 `selftest` 14/14 且自报 `adgc 0.20.0`；Linux 产物为 ELF，两个 macOS 产物为 Mach-O（cputype `0x0100000C` / `0x01000007`），zip 内 unix 资产带 0755——用 PowerShell 的 `Expand-Archive` 解压会丢掉可执行位，那是解压工具的行为，不是资产的问题。插件 tgz 只装运行所需文件（`index.js` / `client.js` / `cordis.patch.yml` / `lib/` / `package.json`），版本 0.20.0。
- **v0.21.0 已发布**（2026-12-13）：图标收敛成一枚几何三处产物——`scripts/gen-icon.mjs` 的一张表同时产出 `package/assets/icon.svg`、`icon-180.png` 与 `client.js` 的 `MARK` 块，`--check` 逐字比对（CI 的 verify 里跑），`--png` 用无头 Chrome 出位图；插件页读 `package.json` 的 `icon`，设置页正文是 28px 填充版，导航槽（宿主给的 size 是 16）与横幅 13px 用 `currentColor` 描边版。`package/package.json` 补 `icon` / `license` / `author` / `homepage` / `repository`（`directory: "package"`）/ `keywords`，`files` 收进 `assets`；Release 除版本名那份外多挂一份不带版本号的稳定名 `dsh-adg-compact.tgz` 给市场。四平台 zip + 插件 tgz + `SHA256SUMS.txt` 齐全，稳定名与版本名 `cmp` 字节相同，五份校验和与 GitHub 报的 asset `digest` 逐一相同；verify 里 310 例插件用例、95 例内核用例、`selftest` 14 项全过。市场条目（PR #22665）落地后另在一个全新 profile 里安装验了一遍：`dsh plugin --profile marketcheck add <稳定名 URL>` 2.3 秒装到 0.21.0、无需 `allowBuilds` 授权，`--dump-config` 里 `dsh-adg-compact` 已挂载且 `compaction-basic` 让位。
- **v0.21.1 已发布**（2026-12-13）：评审回来那批修正。只有一处动了运行时——导航槽图标按宿主实际传的 size 16 写；其余是「产物与守门」：
  位图不再是没人看的那份产物，`--png` 把 SVG 的 sha256 写进 PNG 的 `tEXt` 块，`--check` 要求它等于当前表（三种坏法都验过会红：改表不重出、位图没戳、戳来自别的表；渲染是本机行为，所以比来源哈希不比像素）；
  tgz 补上 `LICENSE`（publish 打包前从仓库根复制，MIT 要求随副本走），`files` 不再带 `icon-180.png`（市场读仓库 raw URL），包从 122.3 KB 降到 118.9 KB；补 `engines.dsh`。
  四平台 zip + 插件 tgz + `SHA256SUMS.txt` 齐全，稳定名与版本名 `cmp` 一致、118,863 字节，五份校验和与 GitHub 报的 asset `digest` 逐一相同。
- **v0.21.2 已发布**（2026-12-13）：深色徽记换一档底色——`tile` `#0F1620` → `#1B2534`、`ring` `#1E2A38` → `#33455C`、纸页 `#16202C` → `#1B2633`，折角与横线不动；只改 `gen-icon.mjs` 的表，SVG / 位图 / `client.js` 的 `MARK` 一次重出。这是审美取舍，不是可读性修正，实测数字要说清：tile 对设置卡片 1.30 → 1.11:1（更融进去）、5px 描边对 tile 2.06 → 1.75:1、琥珀折角 9.90 → 8.41:1——小尺寸下唯一稳的识别点仍是折角。四平台 zip + 插件 tgz + `SHA256SUMS.txt` 齐全，稳定名与版本名 `cmp` 一致、118,860 字节，五份校验和与 asset `digest` 逐一相同；干净 profile 里 `remove` + `add` 2.4 秒装到 0.21.2（顺带验了「`remove` 后重 `add` 才换版本」这条），市场探针解出 `0.21.2`。同版修文档：市场那条更新链路写清楚了（浮动别名是它认的形状，钉死 tag 会让判定解不出东西）。
- **v0.22.0 已发布**（2026-12-13，文案与守卫）：五工具里三条 `description` 补上一路一直存在却没人说的取回——`fold` 首句改成「keeping the original in the local archive, retrievable with unfold」；`unfold` 改成「read back verbatim what fold archived or what a tool spilled」，把触发条件从「a note is too vague」改判为「you think what you need has been folded or trimmed away」（笔记含糊是主观的，信息被折叠/被裁剪才是可观察的）；`recall` 末句从「you need if you want more」改成「to pass to unfold if you want more」。事实依据：`archive.get` 在 `block_missing` 时转查 `tool_spill`（`get_call`），与 `cutClause` 打印的 `[unfold <block> …]` 把手是同一条路，`design.md`「负责」第 4 条早已写明，落后的只是工具描述。同时补 `unfold` 的 `block` 参数说明（加「or a spill handle」）、`index.js` 文件头那份摘要、README 中英两行。新增守卫：`plugin.test` 的 `TOOL_CONTRACTS` 把五工具的 description / parameters / output.schema 逐字钉住——此前这块在测试里连存在性都不查，改一个字不会报警，而同义的笔记头却有条文断言。310 例插件用例（含 `TOOL_CONTRACTS` 逐字守卫）、95 例内核用例、`adgc selftest` 14 项全过；check-docs、check-readme-pair、gen-icon --check 全绿。四平台 zip + 插件 `dsh-adg-compact-0.22.0.tgz` 与稳定名副本 `cmp` 一致（118,892 字节）+ `SHA256SUMS.txt` 齐全，五份校验和全对；Windows 发布版 `adgc --version` 报 0.22.0、`selftest` 14/14。
- **v0.22.1 已发布**（2026-12-13，PTC 参数类型修复）：PTC（run_code 呈现模式）下 `unfold` / `recall` / `delay` 的参数在模型可见签名里塌成 `unknown`——根因是参数 schema 用了 `minimum` / `maximum`，超出 dsh-tools 的 JSON-Schema 子集；其 `jsonSchemaToTs` 先跑 `assertSupportedJsonSchema`，任一关键字越界即把整个参数节点降级成 `unknown`。删掉这些界，把范围/默认移进描述（`unfold` 的 `from_line` / `to_line` 1-based、`recall` 的 `limit` (1-50) 与 `context_lines` (0-10)、`delay` 的 `percent` 0-100）。这些 `maximum` 此前从未被执行——本插件用裸 `ctx.tools.register` 只校验 `output.schema`、不校验参数，真强制在 `delay` 的 `Math.max(0, Math.min(100, …))` clamp 与内核侧 `from.max(1)`——故删除不丢约束。同版含 `package/` → `plugin/` 目录改名。版本从 `Cargo.toml` workspace 0.22.0 → 0.22.1 起、经 `check-version --sync` 拉齐 `plugin/package.json` 与 `package-lock` 根版本，`Cargo.lock` 三个 path crate 同步。四平台 zip + 插件 `dsh-adg-compact-0.22.1.tgz`（118,872 字节，digest `ec9cbac2…`）+ 稳定名 `dsh-adg-compact.tgz`（同 digest）+ `SHA256SUMS.txt`（五份校验和）齐全、与 GitHub asset `digest` 逐一相同；Windows 发布版 `adgc --version` 报 0.22.1、`selftest` 14/14，Windows zip 的 sha256 `d590b2a2…` 与 `SHA256SUMS.txt` 一致。其后在 `main` 上追加、未含于本版资产：PTC 关键字子集回归守卫单测，及把 `delay` 工具级描述里残留的 1-100 纠回 0-100。
- **v0.23.0 已发布**（2026-12-13，delay 投影上限与设置页打磨）：`delay(percent)` 的投影落点改按「基线 + next 的绝对 token」与天花板 `min(forceFoldAt, thresholdRatio)×window` 比较——越过即硬拒绝（不 clamp、不消耗本周期唯一一次 delay），报落点 / 上限 / 可填完成度下限与拆细建议，`past` 变体劝 fold；窗口未知时不设上限（沿用 I31）。此前用相对增长 `next` 直接比绝对阈值，量纲错、基线>0 时会把提醒排到强制折叠/引擎接管之后还白耗唯一一次 delay，故必须扣基线并对不可行硬拒绝（失败可见、可换百分比重试）。同版：`thresholdRatio` 由 `folding` 组移入 `advanced`（显示名「压缩引擎阈值」，运行时语义不变、客户端字段随 `gen-config-fields` 重生成）；设置页头部 `AppIcon` 28→40 且顶对齐、间距收紧；`over-ceiling` 文案按 `currentAbs`（「你在 ~N token 上下文，grown grown on baseline」）表述，避免 baseline=0 时误读成上下文只有 0 token。版本从 workspace 0.22.1 → 0.23.0 起、经 `check-version --sync` 拉齐 `plugin/package.json` 与 `package-lock` 根版本，`Cargo.lock` 三个 path crate 同步。四平台 zip + 插件 `dsh-adg-compact-0.23.0.tgz`（120,696 字节，digest `459595b4…`）+ 稳定名 `dsh-adg-compact.tgz`（同 digest、`cmp` 一致）+ `SHA256SUMS.txt`（五份校验和）齐全、与 GitHub asset `digest` 逐一相同；Windows 发布版 `adgc --version` 报 0.23.0、`selftest` 14/14，Windows zip 的 sha256 `5b172773…` 与 `SHA256SUMS.txt` 一致。
- **v0.23.1 已发布**（2026-12-13，首周期基线含地板）：新会话首步 `measure()` 返回 0（`system`/`tools` 尚未落日志），旧逻辑以 0 播种基线，于是整个地板（system prompt + tool schema）被当作增长——首周期软提醒提前一个地板触发、且与折叠后（`reset` 读完整 measure、基线含地板）不一致。`reminder.mjs` 现只在「就绪」测量（`totalTokens>surfaceTokens` 或 provider usage 锚）上播种，空/半测量推迟；旧 0 基线在首个就绪测量一次性上锚；下调重锚只信就绪读数；`index.js` 的 measure 包装多透出 `surfaceTokens`+`kind`。新增 reminder 4 例 + 真接线 1 例（插件用例 315→320），文档同步 I29/I30、T-T11/T12。四平台 zip + `dsh-adg-compact-0.23.1.tgz`（121,449 字节，digest `86db34b1…`）+ 稳定名 `dsh-adg-compact.tgz`（同字节，`cmp` 一致）+ `SHA256SUMS.txt`（五份校验和）齐全；Windows 发布版 `adgc --version` 报 0.23.1、`selftest` 14/14，Windows zip 的 sha256 `c369c410…` 与 `SHA256SUMS.txt` 一致。
- **v0.24.0 已发布**（2026-12-14，指令注入 diff 化）：宿主在 AGENTS.md 这类文件改动后整份重发；本插件在 `agent/pre-step` 最外层（`prepend`）把 `content[].text` 的正文段换成相对上次注入的行级 diff，`source` 一字不动。正文归属由 `source.changes[].digest` 说（解框转义与原样两个候选、0..N 个尾部换行逐一比 sha1，没有 digest 的路径同样拒）；快照只认日志（bodies/pending 两级、每步无条件 drop、折叠按 `surfaceOp:replace` 的 `sourceEventSeqs` 求交且只摘被覆盖的路径）；认不出就整条原样放行，「九个退回全文的时机」与六条已知限制写进 `docs/design-instruction-diff.md`。两个新配置项 `instructionDiff`（默认 true）/ `instructionResyncEvery`（默认 0），设置页字段由 `scripts/gen-config-fields.mjs` 生成（24 键）。同版修 `check-doc-claims`：此前只读每条标签的第一行，命中的是命令区注释，插件/内核/自检三处用例数实际只查了一处；现在读所有「标签 + N 通过」的行，多值即报错。插件用例 320→359。开发树的真机（本机 web 会话）：改 AGENTS.md 一行后 seq 3060 收到全文 8965 字符，把它还原后 seq 3072 收到 diff 583 字符（hunk 尾挂 `## Quality Gates`），`source.changes[0].digest` 与当时磁盘上那份文件的 sha1 相同。四平台 zip + `dsh-adg-compact-0.24.0.tgz`（132,596 字节，digest `14a18dc5…`）+ 稳定名 `dsh-adg-compact.tgz`（同字节，`cmp` 一致）+ `SHA256SUMS.txt`（五份校验和全部 OK）齐全；Windows 发布版 `adgc --version` 报 0.24.0、`selftest` 14/14，Windows zip 的 sha256 `0b2a14d5…` 与 `SHA256SUMS.txt` 一致；干净 profile 用稳定名 URL 装出 0.24.0（不需要 `allowBuilds`），`--dump-config` 里 `compaction-basic` 已让位、`instructionDiff` 默认 true。
- **v0.25.0 已发布**（2026-12-14，健康检查）：新增宿主契约健康检查（R30 / M-22）——期望清单单一来源 `plugin/lib/health.mjs`（`CONTRACTS` 5 工具 / 2 命令 / 3 事件 / 4 宿主 Remote / 5 客户端命名空间 / 3 宿主服务 / 接缝包 / 6 槽位 8 座位，`CHECKS` 13 项：宿主 9 + 浏览器 4）；五态 ok / degraded / failed / unknown / unverified（未触发的事件标「尚未验证」且不计入总态），只有 tools 与 kernel 能 failed；启动只跑内存 `light()`，设置页打开与「重新检查」跑 `full()`（`localStatus` + `--version` + sha256 + 异步 spawn 的 selftest），dock 每 30 秒只读快照；`adgcHealth` 的 `snapshot` / `findings` 两个 Remote 把浏览器那一半（座位 / Remote / 挂载 / 表单 / 词典）合入并覆盖写 `~/.dsh/state/dsh-adg-compact/health-report.md`（中文、本机绝对路径与宿主接口原名、不含会话内容、维护者与非维护者分流）；设置页底部 HealthCard 与输入框上方窄条 HealthDock（只在有核心项失效且不是内核时出现，叉掉停轮询）。真机踩到的根因写进 I60：健康检查此前把 selftest 跑在 `target/release/adgc.exe` 上——工作区内的可执行文件带工作区受限身份，写不了会话工作区之外（R6），归档候选也进不去，14 项挂 2 项；修复是 selftest 跑 `stageBinary` 的副本并带 `--archive`，报告里的路径、sha256 都取这份副本（该问题只在真机上出现，普通 node 进程测不出）。新增 `plugin/test/health.test.mjs` 21 例，`client.test` 加 6 例并改七处槽位断言，插件用例 359→386（文档机检三处数字同步）；新增 `docs/design-health.md`（I55–I60）与 `docs/testing-guide-health.md`（T-H01–T-H08），design / testing-guide 卡在行预算只留指针与 R30 / M-22。四平台 zip + `dsh-adg-compact-0.25.0.tgz`（158,236 字节，digest `13b2189e…`）+ 稳定名 `dsh-adg-compact.tgz`（同字节，`cmp` 一致）+ `SHA256SUMS.txt`（五份校验和全部 OK，与 GitHub asset `digest` 一致）齐全；Windows 发布版 `adgc --version` 报 0.25.0、`selftest` 14/14，Windows zip 的 sha256 `7d32efd2…` 与 `SHA256SUMS.txt` 一致；干净 profile `rel25` 用稳定名 URL 装出 0.25.0（不需要 `allowBuilds`），`--dump-config` 里 `compaction-basic` 已让位、`dsh-adg-compact` 已挂载。第 7 步（干净 profile 起 headless 折一次）与 v0.24.0 同因未跑（无可用模型凭据）；本版未动内核与折叠路径，R1 由本机 web 会话与既有留档覆盖。
- **v0.25.3 已发布**（2026-12-15，指令 diff 的宿主名后缀修复）：0.3.0 起模型可切换执行主机后，宿主把段头渲染成 `AGENTS.md on host "local"`，而 `source.changes[].path` 仍是纯路径；插件原用整串段头路径对账，故判未知路径、整条放行，表现为每条注入静默退回全文。`instruction-diff.mjs` 的 `headOf()` 现先剥掉段尾 ` on host "<id>"` 再对账，下游 digest 校验、快照键、`seq→path` 映射继续用纯路径。插件用例 388 / 内核 95 / 自检 14；四平台 zip + 插件 `dsh-adg-compact-0.25.3.tgz` + `SHA256SUMS.txt` 齐全，稳定名与版本名 `cmp` 一致（158,878 字节），五份校验和与 asset `digest` 逐一相同，Windows 发布版 `adgc 0.25.3`、`selftest` 14/14；干净 profile 从市场稳定名 URL 装出 0.25.3（无需 `allowBuilds`），`--dump-config` 里 `compaction-basic` 已 `disabled: true`、`instructionDiff` 默认 true。第 7 步（headless 起会话折一次）同前无可用模型凭据未跑；本版未动内核折叠路径，R1 由既有留档覆盖。
- **npm 首发（2026-12-16）**：`dsh-adg-compact@0.25.3` 上 npm——`npm view dsh-adg-compact version` 报 0.25.3、`dist-tags.latest` 同号、`repository.url` 回指本仓库；25 个文件、158,878 字节、shasum `dc9fe02e…`，含 `LICENSE`，与 `npm pack ./plugin` 的字节相同。此前目录的 `npm`/`version` 都是 null，卡片不显示版本号；发布后 awesome-dsh-plugin 的 nightly probe 会补上 `npm: dsh-adg-compact`、`version: 0.25.3` 并改走 npm 安装命令。
- **v0.25.4-rc.2 预发布（2026-12-16，受信发布第一次真跑）**：这一版没有运行时代码变化，只为把 npm 受信发布（OIDC）跑通。`v0.25.4-rc.1` 先红在 `npm publish`：脚本传的是 `dist/dsh-adg-compact-<版本>.tgz`，npm 把它读成 GitHub 短名（`user/repo`）去 `git ls-remote`，加 `./` 指明是包文件后通过；同版把 `kernel.test` 里 hello 版本的断言从严格 `X.Y.Z` 放宽成允许 `-rc.N`（`lib/binary.mjs` 本来就这么读，Tag 与 Cargo 版本仍逐字比对）。产物：四平台 zip + `dsh-adg-compact-0.25.4-rc.2.tgz`（158,918 字节，sha256 `629d0fbe…`）+ 稳定名副本 + `SHA256SUMS.txt`，Release 标 Pre-release、不占 Latest；npm 上 `next` = 0.25.4-rc.2（25 个文件、解包 510,552 字节、`dist.shasum` `9d5e08b2…` 与挂在 Release 的那份 tgz 的 sha1 逐位相同、带 SLSA provenance），`latest` 仍是 0.25.3——市场卡片因此不动。verify 里插件 388 例、内核 95 例、`selftest` 14 项全过。
- **v0.26.0 已发布**（2026-12-16，闲置预热/冷折叠与缓存失效警告，正式版）：新增 `idleFoldMode` 三选一（off / warm / cold）与共用 `idleFoldAfterMinutes`；warm 在上一轮 `turn/end` 后按闲置时间用 `agent.followup` 投一次英文合成 user 消息，预热轮 fold 成功/deferred 以 `concludeTurn()` 硬停；只信预热折叠自己的 usage，`actual` 同时低于 `expected` 与 `mean5` ≥20 点时挂一条仅本会话可见的缓存失效警告，`session_idle` 一会话一条、只有 × 消失；旧 `coldCompactAfterMinutes > 0` 迁移为 cold + 该分钟；警告条宽度与输入框对齐，`dismiss` wire 用 `sessionId`。验证：插件 424 例、内核 95 例、`selftest` 14 项全过；Release 四平台 zip + `dsh-adg-compact-0.26.0.tgz`（172,350 字节，sha256 `12cd5235…`）+ 稳定名副本（cmp 相同）+ `SHA256SUMS.txt` 齐全，Windows zip 解压后 `adgc 0.26.0`、`selftest` 14/14，Release 非 Pre-release。npm：`latest` = 0.26.0、`next` 仍 0.25.4-rc.2，27 个文件、解包 561,474 字节、shasum `66bf7af6…` 与 Release 的 tgz 相同；新 profile 用 `add dsh-adg-compact@0.26.0` 与稳定名 URL 均装出 0.26.0。裸名安装刚发布时仍按 pnpm `minimumReleaseAge` 留在 0.25.3，见排障。
- **v0.27.0 已发布**（2026-12-17，提示词措辞与闲置预热直发选择，正式版）：预热折叠新增 `idleFoldWarmTrigger` 二选一——`session`（默认，投英文合成 user 消息，主会话模型自己折）或 `direct`（插件直接跑与 `/hotfold` 空输入相同的折叠，不写合成消息、不开轮、`turn:null`）；提醒文案补 `You may first save important work to a file.`（半强制两种、强制各自独立成句，软提醒只在 `call fold` 分支的括号里），后台 `BODY` 的 Ask yourself 改为「只能看到自己写的笔记时，什么必须留下、什么过时错误该丢」。验证：插件 432 例、内核 95 例、`selftest` 14 项全过；四平台 zip + `dsh-adg-compact-0.27.0.tgz`（174,124 字节，sha256 `3e6939b8…`）+ 稳定名副本（`cmp` 相同）+ `SHA256SUMS.txt` 齐全，Windows zip 解压后 `adgc 0.27.0`、`selftest` 14/14，Release 非 Pre-release。npm：`latest` = 0.27.0、`next` 仍 0.25.4-rc.2，27 个文件、解包 567.4 kB、`dist.shasum` `1ff425c0…` 与 Release 的 tgz 的 sha1 相同；新 profile 用 `add dsh-adg-compact@0.27.0` 与稳定名 URL 均装出 0.27.0，`--dump-config` 里 `compaction-basic` 让位、`instructionDiff: true`。第 7 步（headless 折一次）仍因干净 profile 无模型凭据未跑；本版只改提示词文案与预热发起方式选择，折叠事件路径未动。
- **v0.28.0 已发布**（2026-12-18，默认值调整与 skill 内置免减重，正式版）：四项默认值改到各自合理位置——`softGrowthRatio` 10%→40%（软提醒首次阈值＝窗口 40%，T1 仍受 `softGrowthCeiling` 100k 上限约束）、`slimThresholdTokens` 4096→8192、`slimSkipTools` 默认回空、`idleFoldWarmTrigger` 默认 `session`→`direct`（预热折叠由插件直接发起）；内核 `Options::default` 与 `server` 缺省同步 8192，随发行二进制一起重建。`skill` 不再进配置默认，改走内置常豁免 `READ_WHOLE`：入口放行整份指令、不削中间行（配置默认只在键未设置时生效，用户存过 `slimSkipTools` 就会盖掉；内置层无条件生效才可靠），R4/R11 已写明。验证：插件 432 例、内核 95 例、`selftest` 14 项全过；四平台 zip + `dsh-adg-compact-0.28.0.tgz`（174,367 字节，sha256 `475a8688…`）+ 稳定名副本（`cmp` 相同）+ `SHA256SUMS.txt` 齐全，五份校验和全对；Windows zip 解压后 `adgc 0.28.0`、`selftest` 14/14，Release 非 Pre-release。npm：`latest` = 0.28.0、`next` 仍 0.25.4-rc.2，27 个文件、解包 567,919 字节、`dist.shasum` `5afbb0ba…`，`repository.url` 回指本仓库；CI run 50100615048 全绿。干净 profile（`DSH_HOME` 隔离）用 `add dsh-adg-compact@0.28.0` 与稳定名 URL 均装出 0.28.0，`--dump-config` 里 `compaction-basic` 让位。第 7 步（headless 折一次）仍因无可用模型凭据未跑；本版只改默认值、免减重名单与提醒阈值，折叠事件路径未动。
- **v0.28.1-rc.1 预发布（2026-12-18，PTC 下字符截断可逐字取回）**：修 PTC（run_code 呈现）下单行超长工具结果被「头 260 + 尾 100」字符截断后无法取回的缺陷——内核 C 切口改为携带字符区间坐标（`C:行号:start:endA:endB`，按归一化后的可见行计），插件 `unfold` 新增 `char_from`/`char_to` 并支持跨页取回（单页上限 `unfoldPageChars=max(200,⌊0.8×slimThresholdTokens⌋)`），回 `next_char` 续页；检索类结果与 `skill` 整份指令仍免削。本机验证：内核 98、插件 444、`selftest` 14、`check-docs`/`check-doc-claims`/图标/双语/发版顺序全 0。Release（Pre-release，CI run 50197661317 全绿）：四平台 zip + `dsh-adg-compact-0.28.1-rc.1.tgz`（177,871 字节，sha256 `39857bbd…`）+ 稳定名副本（同 177,871 字节）+ `SHA256SUMS.txt`；npm：`next` = 0.28.1-rc.1、`latest` 仍 0.28.0，27 文件、解包 579,351 字节、`dist.shasum` `d9871555…`、`repository.url` 回指本仓库。已知限制不变：单行结构化 JSON 的结构收缩、第三方来源不可辨认者仍不收敛。
- **v0.28.1 已发布**（2026-12-18，PTC 下单行结构化 JSON 与整块取回全收敛，正式版）：把 `unfold` 的整块取回统一封顶为一页——`unfoldPageChars`（单行按 `char_from`/`next_char` 字符页，多行按 `from_line`/`next_line` 行页，行内超长行再字符续切），单页落在 slim 阈值下、回灌 `run_code` 不再被削，于是「取回→再削→换块」的死循环被打破；按**原始字节**还原（含块尾那个换行，显式行区间的合成尾换行不计入）。结构化 JSON 的 `I`/`S` 把手去重为整篇一个 `[unfold <block> from_line 1]`（其余省略处留 `…`）；`B` 把手统一 `from_line 1`；无块可存时退回原文——行类仅对可重读工具留重读提示，字符削即便可重读（read/glob）也原样交付（字符削无法靠重读收窄），非可重读一律原样；删掉死参 `keepOriginalWhenUnrecoverable`。**这解决了此前列为已知限制的「单行结构化 JSON 结构收缩在 PTC 下取不回」**；第三方来源不可辨认（`run_code` 内层结果无逐块来源）仍不覆盖。验证：插件 447、内核 98、`selftest` 14、`check-docs`/`check-doc-claims`/图标/双语/发版顺序/契约全 0；真机（重启后新代码）：39,404 字单行 JSON 结构收缩为单把手后经真实 `unfold` 分 7 页还原、len 39,404 / fnv `6a6d803c` 逐字相等，2,000 行尾换行块整块分页逐字节还原（等于存储块）。Release（非 Pre-release，CI run 50209398477 全绿）：四平台 zip + `dsh-adg-compact-0.28.1.tgz`（179,295 字节，sha256 `ccd11bb5…`）+ 稳定名副本（同 179,295 字节、同 sha256）+ `SHA256SUMS.txt`；npm：`latest` = 0.28.1、`next` 仍 0.28.1-rc.1，27 文件、解包 584,783 字节、`dist.shasum` `09bebb28…`、`repository.url` 回指本仓库、带 provenance。
- **v0.29.0-rc.1 预发布（2026-12-18，图片支持 + 纯图片闲置活动修复）**：图片支持把图片坐标保留到归档/笔记——归档占位符带附件 id、尺寸与可读路径，摘要引用落成 `[图1]`/`[image 1]` 与图片列表（含归档行号、来源 snippet、path），冷摘要按 `inputModalities` 预检、图片/多模态错误只剥图重试一次；同版修复闲置活动判定——`user/message` 排除 `dsh-rewind` 后，非空文字块或任一非文字内容块（纯图片、文件等）都算活动，不再跳过纯图片消息。验证：插件 465、内核 99、`selftest` 14、`check-docs` 0 ERROR、`check-doc-claims` 465/99/14、图标/双语/发版顺序全 0。Release（Pre-release，CI run 50252618034 全绿，targetCommitish main）：四平台 zip（aarch64-darwin 1,538,068 / x86_64-darwin 1,723,388 / windows 1,519,380 / linux 1,909,634）+ `dsh-adg-compact-0.29.0-rc.1.tgz`（184,272 字节，sha256 `9186b893…`）+ 稳定名副本（`cmp` 相同）+ `SHA256SUMS.txt`（五份校验和全 OK）；Windows zip 解压后 `adgc 0.29.0-rc.1`、`selftest` 14/14。npm：`next` = 0.29.0-rc.1、`latest` 仍 0.28.1，27 文件、解包 601,859 字节、`dist.shasum` `b8732ecf…` 与 Release tgz 的 sha1 相同、`repository.url` 回指本仓库。干净 profile `rel29rc` 用 `dsh plugin --profile rel29rc add dsh-adg-compact@0.29.0-rc.1` 装出 0.29.0-rc.1，`--dump-config` 里 `compaction-basic` 已 `disabled: true`、`dsh-adg-compact` 已挂载；第 7 步 headless 折一次未跑（该干净 profile 无模型配置）。
- **v0.29.0 已发布**（2026-12-18，正式版，闲置预热提示词补「先存盘」并转正）：内容含 rc.1 的图片支持与纯图片闲置活动修复；本版新增——闲置预热合成 user 消息 `renderIdlePreheat` 由 `call the fold tool once now with a focus you choose, and do nothing else.` 改为 `You may first save important work to a file, then call the fold tool once with a focus you choose, and do nothing else.`（首字母大写；「先存盘」排在折叠前，使结尾 `do nothing else` 只约束折叠之后，消解与存盘的字面矛盾；措辞与三档提醒逐字一致），并同步 `design-idle-fold` / `testing-guide-idle-fold` 与两处用例断言（新增「首字母大写」断言）。验证：插件 465、内核 99、`selftest` 14、`check-docs` 0 ERROR、`check-doc-claims` 465/99/14、`check-version` 五处均 0.29.0、图标/双语/发版顺序全 0。Release（CI run 50298276844 全绿，targetCommitish main）：四平台 zip（aarch64-darwin 1,537,704 / x86_64-darwin 1,723,136 / windows 1,519,607 / linux 1,910,142）+ `dsh-adg-compact-0.29.0.tgz`（184,273 字节）+ 稳定名副本 `dsh-adg-compact.tgz`（同 184,273 字节）+ `SHA256SUMS.txt`（510 字节）；Windows zip 解压后 `adgc --version` 报 0.29.0、`selftest` 14/14，zip 的 sha256 `5e05cdd5…` 与 `SHA256SUMS.txt` 一致。npm：`dsh-adg-compact@0.29.0` 已发且 `latest` 指向 0.29.0（`next` 仍 0.29.0-rc.1），27 文件、解包约 602.0 kB、`dist.shasum` `6d2d7fa9…` 与 Release tgz 的 sha1 相同、带 provenance（sigstore）。未跑：干净 profile 安装验证与第 7 步 headless 折一次（后者因干净 profile 无模型凭据）。
- **v0.30.0 已发布**（2026-12-19，正式版，两项默认值调整）：预热折叠的发起者默认从 `direct` 改回 `session`——未显式设置的会话到点后投英文合成 user 消息、由主会话模型自己挑 focus 调 `fold`；显式 `direct` 的配置不受影响。冷折叠摘要的 `summaryEffort` 默认从空串改为 `minimal`——未指定摘要模型时也用第二低档；空串仍保留原自动规则（选了摘要模型用 `low`，没选跟随会话）。同版修 `buildConfig` 的 effort 读取：缺键取 descriptor 默认、显式空串原样保留（原先两者都塌成空串，默认改了也读不出），设置页提示与「恢复默认」同步（恢复默认写入 `minimal`、模型选择器仍 `unset`）。验证：插件 465、内核 99、`selftest` 14、`check-docs` 0 ERROR、`check-doc-claims` 465/99/14、`check-version` 五处均 0.30.0、图标/双语/发版顺序全 0。本版只改默认值与配置读取，折叠事件路径未动；第 7 步（headless 折一次）仍因无可用模型凭据未跑。
- **v0.31.0 已发布**（2026-12-19，正式版，折叠后重注入 skill R33）：每个 fold 后被折走的 skill 正文按需补回（用户优先取最早、模型取最新、上限可配）；暖折叠原样带护缓存、冷折叠丢弃；新增配置 reinjectSkills / reinjectUserSkills / reinjectModelSkills / reinjectSkillsMax（默认全开、0=不限）与新设置组 skill。四平台 zip、插件 `dsh-adg-compact-0.31.0.tgz`（190,347 字节，稳定名 `dsh-adg-compact.tgz` 同字节）与 `SHA256SUMS.txt` 齐全；npm 已接受 `dsh-adg-compact@0.31.0`（tag latest、带 sigstore provenance，读侧副本数分钟后可见）。verify 插件 495 / 内核 99 / selftest 14 全过；本版只加 skill 重注入路径，折叠事件四件套未动。
- **v0.32.0 已发布**（2026-12-20，正式版，折前暂存 stash 第 6 工具 R34）：新增 `stash`——模型折前把重要原文存进内核第 4 个 state 槽 `session_stash`，下一次折叠（summary.seq ≥ savedSeq）后以一条普通 user 消息（source form `stash-reinvoke`，正文 = `Important info you stashed before the fold:` + 原文逐字）原样带回一次，落地确认或再折叠即删行（one-shot），未落地则本拍重注入不丢；暖前缀原样带上、预热轮不注入、空串清空、无体量上限无开关。内核新增 `state.delete` 命令（只删 stash 槽）；cleanup 的 orphan+超期两路回收 stash 并计数；`state.get` 大值改走载荷（修 >64KB stash 重载后 `response_too_large` 静默丢失，补 2 条回归）。ptc delegate 上下文工具表加 stash，子代理自动获。同版含上一提交 `feat(delay)`（大阶段定义改最小干净检查点）。版本 0.31.0→0.32.0。验证：插件 511 / 内核 101 / selftest 14、check-docs 0 ERROR、check-doc-claims 511/101/14、check-version 五处均 0.32.0、图标/双语/发版顺序/契约/`--locked` 全绿；另经零上下文子代理对抗评审（发现并修复大体积丢失）与真机两条验收（tools:[] 子代理可见 stash；stash→fold 原样注入）。Release（非 Pre-release，CI run 50542785994 全绿，targetCommitish main）：四平台 zip（aarch64-darwin 1,540,291 / x86_64-darwin 1,725,600 / windows 1,522,001 / linux 1,911,990）+ `dsh-adg-compact-0.32.0.tgz`（193,637 字节）+ 稳定名副本 `dsh-adg-compact.tgz`（同 193,637 字节、`cmp` 一致）+ `SHA256SUMS.txt`（510 字节）；Windows zip 解压后 `adgc --version` 报 0.32.0、`selftest` 14/14，tgz 内含 `LICENSE` 与 `lib/stash-reinject.mjs`。npm：`dsh-adg-compact@0.32.0` 已发且 `latest` 指向 0.32.0（`next` 仍 0.29.0-rc.1），`repository.url` 回指本仓库、带 provenance。
- **v0.33.0-rc.1 预发布（2026-12-20，SKILL 屏蔽重注入 + 用户级 skill 目录）**：新增配置 `reinjectSkillsBlocklist`（`list` 串、按 skill 名精确匹配且大小写不敏感、不占 `reinjectSkillsMax` 名额），设置页「技能重注入」组用 chip 多选 + 就地搜索（方案 A，含 combobox 键盘语义与空框退格回退末项），目录由新增只读服务 `adgcSkills`（文件系统扫描 `~/.dsh/skills`、`~/.agents/skills`、项目层 + registry 快照合并，任一成功即 available）供给；每条重注正文前加固定英文框定 `REINJECT_FRAMING`，并修「自注入副本再折叠致框定层层累积」（`stripFraming`）。修健康检查 `missing: adgcSkills`——远端描述符之外补客户端 `ctx.inject` 命名空间注入（`clientRemotes` 7/7）。四平台 zip、插件 `dsh-adg-compact-0.33.0-rc.1.tgz`（201,332 字节，与稳定名 `dsh-adg-compact.tgz` 经 `cmp` 字节一致）与 `SHA256SUMS.txt` 齐全，五份校验和全对；带 `-` 的 Tag 自动标 Pre-release。npm `dsh-adg-compact@0.33.0-rc.1` 已发（`dist-tags.next=0.33.0-rc.1`、`latest` 仍 0.32.0，市场卡片不动），`repository.url` 回指本仓库、带 provenance。verify 插件 531 / 内核 101 / selftest 14 全过。未跑一次发布的第 7 步（干净 profile headless 折一次，无模型凭据）。
- **v0.33.0-rc.2 预发布（2026-12-20，修黑名单下拉展开时勾选跳动）**：rc.1 的「技能重注入」多选里 `skillBlockRows` 每次渲染把已选行置顶，面板展开时点一下行 → 选中态变化触发重排，被点的行连同滚动一起弹回顶部（用户实测：翻到下面勾选，列表跳回顶部已选部分）。改为：展开时用 `skillBlockRows(skills,selected,"")` 生成一次顺序快照（`order`），展开期间由新增纯函数 `orderBlockRows(rows, order)` 按快照定序、勾选只改该行状态，DOM 顺序稳定（React key 不变）故滚动不跳；快照未含的行（新加 / 搜索新出现）排在已知行之后；关闭后重新展开才重新按「已选优先」排序。`client.test` 加反例用例（原地勾选 + 重开置顶）→ 插件 532。四平台 zip、`dsh-adg-compact-0.33.0-rc.2.tgz`（201,867 字节，与稳定名 `dsh-adg-compact.tgz` 经 `cmp` 字节一致）与 `SHA256SUMS.txt` 齐全、校验和全对、自动 Pre-release；npm `dsh-adg-compact@0.33.0-rc.2` 已发（`next` 指向它、`latest` 仍 0.32.0）。verify 插件 532 / 内核 101 / selftest 14 全过；本版仅改设置页客户端渲染，折叠事件路径未动。
- **未执行的一条**：一次发布的第 7 步（把 `binary` 指到解压出的绝对路径、起 headless 折一次）。那份干净 profile 没有可用的模型凭据，headless 起来后一直不返回，已中止；v0.24.0 没有动内核，R1 的真机折叠由本机 web 会话与开发树里的 headless 冒烟覆盖。
- M-4（受限会话下能折）仍只有 Windows 真机记录；Linux / macOS 的留档补上之前，[roadmap](roadmap.md) 的 1.0 判据 ② 不算满足。
- 许可证已就位：MIT，`LICENSE` 在仓库根，与 `Cargo.toml` 的 `license = "MIT"` 一致。

## 排障

| 症状 | 先看哪里 |
| --- | --- |
| verify 报 `MISMATCH` | `node scripts/check-version.mjs vX.Y.Z` 的输出；缺的通常是 `--sync` 那一步 |
| 某平台编译失败，其余绿 | 该死平台的 build job 日志；常见是缺系统库（`rusqlite` 用 bundled，`zstd` 自带源码）或 runner 镜像过期 |
| Release 没有资产 | publish job：`gh release create` 的权限（`contents: write`）与资产路径 |
| Release 建了、npm 上没有这个版本 | 现在的次序下 npm 那步失败的正常残缺：Release 资产齐全、内核可下，重跑 publish 即可（`npm view` 预检会照常跑） |
| `npm publish` 报 `git ls-remote … Permission denied (publickey)` | 传给 npm 的 tgz 路径没带 `./`：`dist/x.tgz` 被读成 GitHub 短名（`user/repo`）去 clone。写成 `./dist/x.tgz` |
| 刚发完 `npm view` 报 E404 / 看不到新版本 | 读侧副本比写入口晚几分钟；`npm view … --prefer-online`，或 `curl 'https://registry.npmjs.org/<包名>?write=true'` 看写入口 |
| 刚发完，新 profile 裸名 `add dsh-adg-compact` 仍装上一版 | pnpm 的 `minimumReleaseAge` 保护窗口：用 `add dsh-adg-compact@<版本>` 或稳定名 URL 验收，窗口过后再核裸名 |
| publish 重跑报 Release 已存在 | 已有兜底：存在则 `gh release upload --clobber`；若仍失败看 gh 鉴权与 tag 名 |
| verify 卡在 `npm ci --prefix plugin` | registry 可达性与鉴权；版本锁在 `package-lock.json`，不要手改 |
| 本地 Windows 构建报 LNK1104 | 只影响本地：把 `TMP` / `TEMP` 指进 `_tmp/`，CI 不需要 |
| 设置页更新报 checksum mismatch | 下载的资产与 `SHA256SUMS.txt` 不一致：看是否镜像返回了旧内容，重试或临时设 `ADGC_GITHUB_MIRRORS` 为空只走直连 |
| 「更新」按钮说 dev-link | 当前是 `link:` 安装或源码树：这是拒绝覆盖开发树的预期行为，用 `git` 更新 |
