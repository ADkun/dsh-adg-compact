---
kind: knowledge
status: confirmed
topic: release
sources: "2026-12-28 v0.49.1 发版实测：带 TMP=_tmp/cctemp 跑 verify-release 报 FAIL temp download dir must be outside the workspace；`env -u TMP -u TEMP` 后 PASS；gh api 偶发 TLS handshake timeout，重试即过"
updated: 2026-12-28
---

**结论**：跑 `node scripts/verify-release.mjs <版本>` 前撤掉仓库为 cargo 设的 `TMP`／`TEMP`（它们指进 `_tmp/cctemp`，脚本拒绝在工作区内的下载临时目录），用 `env -u TMP -u TEMP node scripts/verify-release.mjs <版本>`，与跑内核用例时的要求正好相反。

## 证据
- 带 `export TMP=$PWD/_tmp/cctemp TEMP=$PWD/_tmp/cctemp` 跑：`FAIL temp download dir must be outside the workspace: …\_tmp\cctemp\adgc-verify-release-…`。
- `env -u TMP -u TEMP node scripts/verify-release.mjs 0.49.1`：五步全 PASS（校验和、两 tgz 同字节、Windows zip selftest、npm latest、两套干净 profile）。
- 期间 `gh` 访问 api.github.com 偶发 `net/http: TLS handshake timeout`，`GODEBUG=http2client=0` 无济于事，重试几次即过。

## 关联
- 内核用例反而需要把 `TMP`／`TEMP` 指进工作区，见 [cargo-test-temp-sandbox](../verification/cargo-test-temp-sandbox.md)。
