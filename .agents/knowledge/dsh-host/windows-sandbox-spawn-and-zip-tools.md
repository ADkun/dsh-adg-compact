---
kind: knowledge
status: confirmed
topic: dsh-host
sources:
  - 2026-12-27 发版与 /reflect 实测：pwsh 后台 job 内 18 次 spawnSync 全 status=null（stdout undefined），同一命令在 bash 内正常返回 registry 输出
  - scripts/lib/run-cmd.mjs（runCommand 透传 shell）与 plugin/test/release-scripts.test.mjs（.cmd 无 shell 失败、有 shell 成功的单测）
updated: 2026-12-27
---

**结论**：在这台 Windows 机器上跑子进程和解压包时，三条边界已实测复现，按对应方式选路可以避免空等和误判：

1. **`pwsh` 工具（尤其后台 job）沙箱会拦截 `spawnSync` 子进程**：子进程根本没启动时返回 `{ status: null, stdout: undefined }`（不是退出码非零）。任何解析子进程输出的脚本都要先判 `status === null` 或 `!stdout` 并报「子进程未执行」，否则会当成功或空结果空轮询数分钟。**跑 node / npm / dsh 这类含子进程或 `.cmd` 调用的命令，优先用 `bash` 工具执行**（同环境 `bash` 下正常）。
2. **无 shell 直接 spawn `.cmd` 在 Windows 必报 EINVAL**：Node 对 `.cmd`/`.bat` 要求经 shell 执行（或改调 `node <npm-cli.js>` 纯 Node 路径绕开 `.cmd`）。抽公共封装时必须显式把 `shell` 透传给 `spawnSync`（本仓已由 `scripts/lib/run-cmd.mjs` 统一并有回归测试锁定）。
3. **解 zip 不要用 msys 的 `/usr/bin/tar` 或受限沙箱下的 `Expand-Archive`**：前者是 GNU tar 不支持 zip，且把反斜杠路径里的 `C:` 当成远程主机（`Cannot connect to C: resolve failed`）；后者在受限 `pwsh` 下解嵌套目录报拒绝访问。正确做法：在 `bash` 里调 `/c/Windows/System32/tar.exe`（bsdtar）并传 **Windows 原生路径参数**；脚本里解包统一在目标目录设 `cwd` 后用**相对文件名/相对目录名**传参，并检查子进程退出码非零即抛错（见 `scripts/verify-release.mjs`）。
