---
kind: knowledge
status: confirmed
topic: verification
sources: "2026-12-22 发 v0.35.0 时 `cargo test --release` 首跑 12 条 adgc-store 用例全红（create C:/Users/<user>/AppData/Local/Temp/adgc-store-* 拒绝访问，os error 5），把 TMP/TEMP 指到工作区 _tmp/cctemp 后 101 条全过；同日 v0.35.0 收尾再复现 13 条全红（含 skills 槽用例），指到 _tmp/cargo-test-tmp 后 2+87+13=102 全过；DSH 文件策略 workspace-write"
updated: 2026-12-22
---

**结论**：在 DSH 的 workspace-write 沙箱里跑内核用例，必须先把 `TMP`／`TEMP` 指进工作区（`export TMP=$PWD/_tmp/cctemp TEMP=$PWD/_tmp/cctemp`），否则 `adgc-store` 那 13 条用例（v0.35.0 起）会在 `std::env::temp_dir()` 里建目录被拒而全红——是观测方式的问题，不是代码坏了。

## 证据
- 失败形态：`cargo test --release` 报 `panicked at crates/adgc-store/src/lib.rs:764`（`put_and_fetch_round_trips`，其余同因） → `create C:\Users\…\AppData\Local\Temp\adgc-store-roundtrip-<pid>` → `拒绝访问。(os error 5)`；同一批用例在 `tests::session_keys_are_filesystem_safe`（不建临时目录的那条）照常过。
- 修法：`mkdir -p _tmp/cargo-test-tmp && TEMP=$PWD/_tmp/cargo-test-tmp TMP=$PWD/_tmp/cargo-test-tmp cargo test --release` → 2 + 87 + 13 = 102 全过，与 docs/testing-guide 记的内核 102 一致。
- 同因：插件侧 `node --test plugin/test/*.test.mjs` 也吃同一套临时目录，发布预检时一并指进工作区最省事。

## 判断依据
- 沙箱只放行工作区写入，`%TEMP%` 在工作区外；用例用进程级临时目录是正常写法，不该为此改代码（也不该据此判「内核坏了」）。
- 症状是「同一份代码、同一台机，换个 TMP 就绿」，属于 `principle-prove-it-works` 说的「先怀疑观测方式」那一类。
