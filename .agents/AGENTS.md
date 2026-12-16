# .agents — 工作记录索引

- confirmed · dsh-market 的卡片版本号来自 awesome-dsh-plugin 的 npm 探针 → [knowledge/dsh-market-version-source.md](knowledge/dsh-market-version-source.md)
- confirmed · npm 受信发布（OIDC）已真跑过一次：v0.25.4-rc.2 在 next、latest 仍 0.25.3 → [knowledge/npm-publish.md](knowledge/npm-publish.md)
- confirmed · `dsh plugin` 的 `--profile` 必须写在 `add` 前 → [knowledge/dsh-plugin-cli-order.md](knowledge/dsh-plugin-cli-order.md)
- confirmed · 插件客户端读宿主 Remote namespace 的三种读法与 inject 陷阱；旧门牌不留 shim（目录已搬到 `models.catalog`） → [knowledge/dsh-remote-namespace-access.md](knowledge/dsh-remote-namespace-access.md)
- confirmed · 客户端改动怎么在自己起的第二台 `dsh web` 里真机验收（token 在哪、别碰在跑的主机） → [knowledge/client-ui-verification-route.md](knowledge/client-ui-verification-route.md)
- confirmed · rc 只活在「按 Tag 精确取」那条路上：检查更新看不见它，内核下载看得见（已实测跑通 v0.25.4-rc.2） → [knowledge/release-channels-and-rc.md](knowledge/release-channels-and-rc.md)
- confirmed · .agents\AGENTS.md 更新走全量不是路径没覆盖，是「diff 不划算」阈值（chars(diff)×2 ≥ 正文）挡的；2026-12-16 决定维持现状、不扩范围 → [knowledge/instruction-diff-cost-threshold.md](knowledge/instruction-diff-cost-threshold.md)
- resolved · dsh-market 条目的 version 为空：没有 npm 包（已处置） → [findings/dsh-market-version-empty.md](findings/dsh-market-version-empty.md)
- confirmed · 删掉被引用的 .md 之后必须跑 check-docs（死链报 ERROR 并 exit 1）；grep 默认跳过隐藏目录 → [knowledge/dead-links-and-hidden-greps.md](knowledge/dead-links-and-hidden-greps.md)
- confirmed · 「闲置预热折叠」已实现并全量验证：idleFoldMode 三选一（off/warm/cold）、英文合成 user 消息 agent.followup、缓存 usage 三桶算术与 20 点双阈值警告；预热轮 fold 成功后 concludeTurn 硬停、按 message.id 认轮；警告条 dismiss 的 wire 必须是 `sessionId`、宽度走 composer 卡 → [knowledge/idle-preheat-fold.md](knowledge/idle-preheat-fold.md)
