---
title: 健康检查的用例与验证
owner: adg
status: current
last_reviewed: 2026-12-16
---

# 健康检查 · 用例

清单、判定口径与不变量见 [design-health](design-health.md)；红线的理由见 [design](design.md) 的 R30；真机判据见 [testing-guide](testing-guide.md) 的 M-22。

| ID | 对象 | 断言 | 不变量 | 载体 |
| --- | --- | --- | --- | --- |
| T-H01 | 清单 | 13 个 id 不重、各自带标题 / 期望 / 失去什么 / 怎么办与所属一侧；只有「六个工具」与「内核」是核心项；清单里的服务名就是各服务模块真正导出的键，客户端命名空间与座位数（槽位数与座位数以 `CONTRACTS` 为准）也对得上；客户端为每个 id 备了中英两套话 | R30 / I55 | `health.test`「the checklist names each contract once, and the service keys are the ones shipped」/「the checklist prose is generated from the contracts, so a renamed or dropped name cannot hide」/「one host-service table feeds the probe and its prose, and the probe roster is the checklist」；`client.test`「every check the Host reports has its own words in both languages」 |
| T-H02 | 宿主版本 | 区间内且等于验证过的那版 = 正常；区间内但版本不同 = 尚未验证（提示，不拉低总态）；区间外 = 部分降级；读不出 = 无法判定；区间读不懂时不猜 | R30 | `health.test`「a host inside engines.dsh but past the tested release is unverified, not a failure」 |
| T-H03 | 探针 | 六个工具任一注册抛错 = 失效且总态失效；事件被动计数没触发过 = 尚未验证且不计入；未知配置键 / 未进 commands / 未登记接缝 / 缺服务方法 = 部分降级；探针自己出错只让该项变「无法判定」，其余照常出报告；浏览器那一半没上报 = 四项全「无法判定」，绝不猜绿；非 JSON 的上报按「没报」处理 | R30 / I55 / I56 | `health.test`「a host where nothing is wired says so item by item, and the tools make it failed」/「a probe with every record filled is ok, and one unknown record only makes it degraded」/「an event that never fired is "not verified", never a failure, and never counted」/「a compaction registration nobody reported is "cannot judge", and an unresolved seam is degraded」/「a host service with a missing method is degraded, and the detail names the method」/「a detector that cannot answer makes that one item "cannot judge", and the rest still reports」/「the client half is graded from what the browser reported, and never guessed green」/「a findings string that is not JSON is taken as "did not report", not as a pass」 |
| T-H04 | 内核 | 完整检查报内核自报的版本、路径、sha256 与 selftest：就绪且自检 0 = 正常；缺 / 过期 / 版本读不出 / 自检失败 = 失效（总态失效）；启动轻量检查不测内核，标「尚未验证」 | R25 / R30 | `health.test`「the full probe reports the kernel it would run: version, sha256, selftest」/「a kernel that is missing, stale or fails its selftest is failed - the overall too」/「the selftest is started with the archive, and its FAIL line becomes the detail」 |
| T-H05 | 报告 | 一份中文 Markdown：总状态 + 环境事实（插件 / 宿主 / 内核版本、插件目录、内核路径与 sha256、归档目录、报告路径、生成时间与档位）；异常项逐条给状态 / 能力 / 期望 / 实际 / 失去什么 / 怎么办，正常项压成一行；维护者指向仓库与测试，非维护者指向 Agent 先修再贴 Issue；覆盖写同一路径，写不进去只记账不抛 | R30 / I58 | `health.test`「the report spells out the broken items, folds the healthy ones, and splits maintainer from release」/「an all-clear report still says what it is, and a light one says the kernel was not measured」/「the report is written over one path, and an unwritable path is reported instead of thrown」 |
| T-H06 | 服务 | `adgcHealth.snapshot()` 零参、只读内存里上一次结论（不跑检查）；`refresh(findings)` 跑完整检查、合并浏览器那一半、写报告并回同一张表；宿主没有网关时静默不注册、插件其余照常；apply 之后服务就在，启动结论是轻量那一份 | R30 / I56 | `health.test`「the service answers the dock from memory and the panel from a full check that writes the report」/「a host with no Gateway keeps the plugin and answers nothing」/「applying the plugin records what it wired and leaves a light verdict to read」 |
| T-H07 | 界面 | 设置区打开即跑完整检查、把浏览器那一半（座位 / 命名空间 / configForms / locale）随调用送上去、异常项逐条展开、尚未验证单独列、正常项压成一行、给出报告路径与「可交给 Agent」那句；没有健康服务时说清而不是空着；浏览器上报的座位键与清单逐一对应 | R30 | `client.test`「the health panel checks when it opens, sends the browser half, and checks again on demand」/「the health panel turns one verdict into a summary, the broken items spelled out, and the pending list」/「a health service that is not there says so instead of showing an empty verdict」/「the browser reports every seat the manifest names, from what actually registered」 |
| T-H08 | 界面 | 输入框上方那条窄条只在「有核心项失效且不是内核」时出现（内核缺 / 旧已有自己的行与按钮），只读 `snapshot()` 不跑检查，30 秒一拍，叉掉或点条身（整条都是命中区，I61）即止且不再轮询 | R30 / I59 / R26 / I61 | `client.test`「the health row speaks only for core failures the kernel row does not already carry」/「the health row closes from a click anywhere on it, not only from its ×」/「the two thirty-second docks skip their poll while the page is hidden too」 |
