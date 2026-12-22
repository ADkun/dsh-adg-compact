# knowledge / verification

3 条 · 2026-12-22 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | 本机安全软件会把 cargo 刚编出来的 build script 二进制（`target/**/build/**/out/build_script_build.exe`）当恶意查杀并锁住，编译随即报 `拒绝访问 (os error 5)`／`另一个程序正在使用此文件 (os error 32)`；判定是启发式误报，处理是请用户暂停实时防护、或把 `target/` 与 cargo registry 加进排除项后重跑。 | `av-kills-build-script.md` |
| confirmed | 在 DSH 的 workspace-write 沙箱里跑内核用例，必须先把 `TMP`／`TEMP` 指进工作区（`export TMP=$PWD/_tmp/cctemp TEMP=$PWD/_tmp/cctemp`），否则 `adgc-store` 那 13 条用例（v0.35.0 起）会在 `std::env::temp_dir()` 里建目录被拒而全红——是观测方式的问题，不是代码坏了。 | `cargo-test-temp-sandbox.md` |
| confirmed | 界面级验收自己起一台 `dsh web` 拿它打印的 token、用 magpie 开自己的标签看；只验 `client.js` 里的纯函数与 DOM 行为时还有更短的一条——headless Chrome 加 `__ModuleLoader__` 桩，不开 GUI、不需要装 React。用户那台正在跑的主机没有 token 进不去，别去试它的路径。 | `client-ui-verification-route.md` |
