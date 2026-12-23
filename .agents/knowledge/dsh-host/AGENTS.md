# knowledge / dsh-host

2 条 · 2026-12-24 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | 关联服务键继续写点号（`remote.session`、`remote.<namespace>`），不跟着 0.4.0-alpha.1 改成冒号——点号在 0.4.0-alpha.1 被静默归一为冒号照常工作，在 0.3.x 是唯一能用的写法；等 DSH 移除 P19 兼容层的那个破坏性发布再改成冒号并把 `engines.dsh` 下界抬到那一版。 | `cordis-associated-service-keys-colon.md` |
| confirmed | DSH 0.4.0-alpha.1 的升级导引里唯一真正挡住本插件的是 `engines.dsh` 上界（`<0.4.0-0` 把 0.4.0-alpha.1 挡在门外，宿主直接跳过整个 bundle），已拓宽为 `>=0.2.2-rc.1 <0.5.0-0`；其余宿主契约逐项比对一致，真机 0.4.0-alpha.1 web 上健康检查正常 12 项、尚未验证 1 项（事件被动计数）、失效 0 项。 | `dsh-0.4.0-alpha.1-compat.md` |
