---
kind: knowledge
status: confirmed
topic: verification
sources: "2026-12-22 本地发 v0.35.0 时 cargo build 报 rustversion 的 build script 无法执行（拒绝访问 os error 5）+ 另一个程序正在使用此文件（os error 32）；用户上传的样本 sha256 758b25df729119f6bd31f9868a40aac5eaf379d74ee131d73cac0010b797729a 实测等于本仓库 target/release/build/constant_time_eq/d54bf9e6600c3992/out/build_script_build.exe（138,752 字节）；VT 报告 1/70，唯一报毒的 Bkav Pro 报 W32.Malware.5E4DC1B5，Kaspersky / Microsoft / ESET / Symantec 全 Undetected；源码 D:/rust/pro/bin/registry/src/mirrors.ustc.edu.cn-*/constant_time_eq-0.6.2/build.rs；同一份源码两次编译的 build script 哈希不同（d353efb7… / 17905c29…）；SecurityCenter2 列出 Kaspersky 两条 + Symantec Endpoint + Defender"
updated: 2026-12-22
---

**结论**：本机安全软件会把 cargo 刚编出来的 build script 二进制（`target/**/build/**/out/build_script_build.exe`）当恶意查杀并锁住，编译随即报 `拒绝访问 (os error 5)`／`另一个程序正在使用此文件 (os error 32)`；判定是启发式误报，处理是请用户暂停实时防护、或把 `target/` 与 cargo registry 加进排除项后重跑。

## 证据
- **同一个文件**：用户从卡巴斯基报告里提出来的样本 sha256 `758b25df…` 与本仓库 `target/release/build/constant_time_eq/d54bf9e6600c3992/out/build_script_build.exe` 逐字节相同（138,752 字节 = VT 报的 135.50 KB），是本地 `cargo build --release` 自己编的，不是下载来的。
- **VT**：1/70。唯一报毒的是 Bkav Pro 的 `W32.Malware.5E4DC1B5`（带十六进制后缀的通用启发式）；Kaspersky 自己的引擎、Microsoft、ESET、Symantec、BitDefender、CrowdStrike、SentinelOne、TrendMicro、Sophos 全部 Undetected。VT 自己的 Code insights 也写着这是 `constant_time_eq` 0.6.2 的编译版 `build.rs`、扫的是 Cargo 环境变量。
- **源码无恶意行为**：`constant_time_eq` 的 `build.rs` 只读 `CARGO_CFG_TARGET_ARCH` 等环境变量、`println!("cargo:rustc-cfg=…")`，不联网、不写文件、不起进程。（同一批被拦的还有 `rustversion` 的 build script，它只跑一次 `rustc --version`。）
- **报错链**：`could not execute process …\out\build_script_build (never executed)` → `os error 5` → 重试时 `os error 32`；`target/release/build/rustversion/767040049f5cf937/out/` 只剩 `.d` 与 `.pdb`，`.exe` 被吃掉——12 月 8 日那批也发生过。

## 判断依据
- 判断「误报」用的是三条独立证据：来源（我们自己编的、源码可读）、绝大多数引擎不报（1/70 且报的是启发式）、公开 VT 的行为结论与源码一致。任何一条单独都不够，尤其不该只凭「我信这个文件」下结论。
- VT 上 Kaspersky 引擎不报这个哈希，但本机 Kaspersky 拦了：VT 跑的是它的查毒引擎，本地拦的是实时防护/主动防御那一层，版本与启发式阈值也不同。所以「VT 上 Kaspersky 未报」不等于「本机 Kaspersky 没拦」。
- 机器上同时注册了 Symantec Endpoint，所以「是卡巴斯基干的」只能算用户目击 + 目录证据（被删的正是 build script），别把根因写死到单一厂商。

## 副作用与边界
- Rust 的 build script 二进制**不可复现**：同一份源码两次编译，哈希就不同（实测 `d353efb7…` 与 `17905c29…`），所以这类文件永远攒不到「已见过」的云信誉，天然容易被启发式判黑；也意味着别指望用「现在的文件哈希」去和 VT 样本对齐——重编一次哈希就变了。
- 这不是仓库代码或构建脚本的缺陷：同一份代码在 CI（干净 runner）上照常绿，本地换个防护状态就能过。别为此改 `build.rs`、加 `allowlist` 注释或改 release 工作流。
- 症状与 `cargo-test-temp-sandbox.md` 记的 `%TEMP%` 拒绝访问是两回事：那条是 DSH 沙箱的文件策略（`std::env::temp_dir()` 在工作区外），这条是杀软主动查杀编译产物。看到 `拒绝访问` 先看报错路径：路径在 `target/**/build/**` 就用本条，在 `%TEMP%` 就用那条。

## 处理
- 编译前请用户暂停实时防护（或给 `target/`、`~/.cargo` / `D:\rust\pro\bin` 的 registry 与 toolchain 目录加排除项），再重跑 `cargo build --release`。
- 重跑时用 `cargo build --release 2>&1 | tail -40` 确认那一步不再报 `never executed`；插件与内核用例仍照 AGENTS.md 的命令跑。