# knowledge / dsh-host

4 条 · 2026-12-30 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | 关联服务键继续写点号（`remote.session`、`remote.<namespace>`），不跟着 0.4.0-alpha.1 改成冒号——点号在 0.4.0-alpha.1 被静默归一为冒号照常工作，在 0.3.x 是唯一能用的写法；等 DSH 移除 P19 兼容层的那个破坏性发布再改成冒号并把 `engines.dsh` 下界抬到那一版。 | `cordis-associated-service-keys-colon.md` |
| confirmed | DSH 0.4.1-alpha.1 与 0.4.0-alpha.2 一样，对本插件没有要改接口代码的破坏：17 条升级导引逐条不适用，engines.dsh 照旧覆盖，只需把 TESTED_DSH 提到 0.4.1-alpha.1 并重建 0.49.2 内核；真机健康检查 正常 12 / 尚未验证 1 / 异常 0。0.4.1 的隐雷是 session-modes 把默认改成 PTC 后暴露的 run_code slim 帧不匹配（见 findings/ptc-run-code-frame-mismatch）。 | `dsh-0.4.0-compat.md` |
| confirmed | `tools.read` 返回文件内容时会截断超长单行的字符数（不是整行省略，而是把这一行切短后按完整行返回）；拿 `read` 出来的整行去当 `edit` 的 `old_string`，若该行已被截断，字面替换会匹配不上而报「未命中 / old 与 new 相同」等错。 | `read-long-line-substring-edit.md` |
| confirmed | 在这台 Windows 机器上跑子进程和解压包时，三条边界已实测复现，按对应方式选路可以避免空等和误判： | `windows-sandbox-spawn-and-zip-tools.md` |
