---
kind: knowledge
status: confirmed
topic: dsh-host
sources: "npm @deepseek-ai/dsh@0.4.0-alpha.1 包内 docs/upgrade-guide/v0.3.0-rc.3、v0.3.0-rc.4、v0.4.0-alpha.1（11 条）；_tmp/dsh040 安装树的 lib/types/*.d.ts 与 0.3.0-rc.4 逐包比对（dsh-agent / dsh-agent-loop / dsh-tools / dsh-session / dsh-skill / dsh-llm / dsh-typert-protocol / dsh-agent-instructions / dsh-compaction）；dsh-app-boot/lib/index.js 的 evaluatePluginCompatibility（semver.satisfies + includePrerelease）；2026-12-24 本机真机启动 dsh 0.4.0-alpha.1 web（临时 DSH_HOME）后的健康检查报告与浏览器界面"
updated: 2026-12-24
---

**结论**：DSH 0.4.0-alpha.1 的升级导引里唯一真正挡住本插件的是 `engines.dsh` 上界（`<0.4.0-0` 把 0.4.0-alpha.1 挡在门外，宿主直接跳过整个 bundle），已拓宽为 `>=0.2.2-rc.1 <0.5.0-0`；其余宿主契约逐项比对一致，真机 0.4.0-alpha.1 web 上健康检查正常 12 项、尚未验证 1 项（事件被动计数）、失效 0 项。

## 证据

- **挡路的那一条**：`DSH_HOME=_tmp/dshhome040 dsh --profile adg040 --dump-config` 报 `skipping profile bundle \"dsh-adg-compact\": Plugin dsh-adg-compact@0.38.0 is incompatible with dsh 0.4.0-alpha.1: requirements {\"engines.dsh\":\">=0.2.2-rc.1 <0.4.0-0\"}`。判定实现在 `@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility`：`semver.satisfies(runtimeVersion, range, { includePrerelease: true })`，所以 `<0.4.0-0` 恰好卡住 0.4.0 的预发布（`0.4.0-alpha.1 > 0.4.0-0`）。
- **区间算得对**：改后 `>=0.2.2-rc.1 <0.5.0-0` 用同一套 `includePrerelease` 核过：0.2.2-rc.1 / 0.3.0-rc.4 / 0.3.0-rc.5 / 0.4.0-alpha.1 / 0.4.0-beta.1 / 0.4.0 / 0.4.1 全部 true，0.5.0-alpha.1 / 0.5.0 为 false。
- **真正跑起来的判决**（不是静态推断）：把插件 link 进临时 profile、用 0.4.0-alpha.1 起 `dsh web`，浏览器打开设置 → 上下文折叠 → 健康检查：总状态正常，异常 0、正常 12、尚未验证 1（内核先照 `target/release` 的 0.37.0 判过一版 11/2，换成 0.38.0 内核、且 TESTED_DSH 提到 0.4.0-alpha.1 之后就是 12/1）；正常项含六个工具 6/6、折叠命令 2/2、宿主 7 个 Remote、压缩引擎接缝 `ctx.compaction` 登记成功、宿主服务形状（tokenMeter / llm / pluginManager）、内核、客户端槽位（6 槽位 9 座位）、客户端 Remote（8 命名空间）、configForms、locale；设置页整页渲染、健康卡可点「重新检查」；发一条消息跑了一轮（模型凭据缺失止在请求处），`agent/pre-step ×1`、`session/event ×21` 都触发了。
- **逐包契约比对**（0.3.0-rc.4 对 0.4.0-alpha.1）：`agent/pre-step`、`agent/created`、`tools/post-execute` 的类型逐字相同；`dsh-compaction` 的导出集合与实现只差注释；`dsh-skill` 只多了一个可选 `hostIsOnlyMachine`；`dsh-llm` 多一个可选 `traceId`，且新增 `fitOutputCap`——请求的 `maxTokens` 装不下窗口时宿主会把它调低（本插件冷折叠的 `maxTokens` 是 `被折段 × summaryBudgetPercent`，被调低后 `compaction/summary.maxTokens` 记的仍是请求值，若真以 `max-tokens` 收尾则摘要报 `summariser stopped early`，因摘要先于 `compaction/start`（I15）不写任何事件，属安全失败）；`dsh-plugin-manager` 只有一处等价改写（`OPTIONAL_BUNDLES.includes` → `.some`）；`dsh-commands` / `dsh-typert-protocol` / `dsh-session/surface` 完全一致；六个客户端槽位声明的包没变；`compaction-basic` / `command-compact` / `tool-result-pruner` 的 id 与「每 preset 一个隔离 compaction 组」的结构在 0.3.0-rc.4 就已存在，不是本次变化。
- **0.4.0-alpha.1 导引里不适用本插件的 11 条**：`agentCarrier` 删除（不用）、`agent/request-error`→`agent/request-finish`（不听）、`ctx.on/once` 布尔第三参（本来就写 `{ prepend: true }`）、关联服务键 `:`（另见 dsh-host 的决策条）、`JobRegistry.detach`（不用 jobs）、`newFilePreview`、pi-ai 1.11 模型目录、`parentAgentOptionsForDelegation`、`workspace/follow` 环境、workspace 存储 v3、`schedule` 存储 v3（都不碰）。`session/format` 的 v3→v4 在 0.3.0-rc.4 已有，退役事件只有 `tool-workflow/*`。

## 本次改动

- `plugin/package.json` 的 `engines.dsh`：`>=0.2.2-rc.1 <0.4.0-0` → `>=0.2.2-rc.1 <0.5.0-0`。
- `plugin/lib/health.mjs` 的 `TESTED_DSH`：`0.3.0-rc.2` → `0.4.0-alpha.1`（清单这次就是在这个宿主上逐项验的）。
- `plugin/test/health.test.mjs` 的区间夹具与断言跟着改（断言里的版本号改由 `TESTED_DSH` 生成，少一处硬编码）。
- 未动插件自身版本号（发版是另一件事）；未动 `devDependencies` 里的 `@deepseek-ai/dsh-compaction 0.2.2-rc.5`——实测该包 0.2.2-rc.5 与 0.4.0-alpha.1 的导出与实现只差注释。

## 边界

- `tools/post-execute` 没在 0.4.0-alpha.1 上真触发过：临时 profile 没有模型凭据，发不起工具调用。它的类型契约与 0.3.0-rc.4 逐字相同，插件注册了监听并计入被动计数，下一次真机会话自然补上。
- 真机验收用的是 `link:` 安装 + 临时 `DSH_HOME`（`_tmp/dshhome040`），不是用户那份 `~/.dsh`：后者在升级宿主时会被新版本改写存储，没经同意不动它。
