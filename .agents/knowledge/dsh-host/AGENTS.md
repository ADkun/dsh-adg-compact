# knowledge / dsh-host

2 条 · 2026-12-26 · 由 `sediment.mjs index` 生成，别手改。

| 状态 | 结论 | 文件 |
|---|---|---|
| confirmed | 关联服务键继续写点号（`remote.session`、`remote.<namespace>`），不跟着 0.4.0-alpha.1 改成冒号——点号在 0.4.0-alpha.1 被静默归一为冒号照常工作，在 0.3.x 是唯一能用的写法；等 DSH 移除 P19 兼容层的那个破坏性发布再改成冒号并把 `engines.dsh` 下界抬到那一版。 | `cordis-associated-service-keys-colon.md` |
| confirmed | DSH 0.4.0-alpha.2 对本插件没有需要改接口代码的破坏：既有 engines.dsh（`>=0.2.2-rc.1 <0.5.0-0`）在宿主的 includePrerelease 判定下已覆盖它，关联服务键保留点号仍有效，只需把 TESTED_DSH 提到 0.4.0-alpha.2；真实 alpha.2 宿主健康检查正常 12 项、尚未验证 1 项（事件被动计数）、异常 0。0.4.0-alpha.1 当年的唯一阻断是上界 `<0.4.0-0`，已在 v0.39.0 放宽为 `<0.5.0-0`。 | `dsh-0.4.0-compat.md` |
