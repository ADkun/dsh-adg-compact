---
kind: knowledge
status: confirmed
topic: dsh-host
sources: "npm @deepseek-ai/dsh@0.4.0-alpha.1、0.4.0-alpha.2 包内 docs/upgrade-guide（README.md、v0.4.0-alpha.1、v0.4.0-alpha.2）；@deepseek-ai/dsh-app-boot/lib/index.js evaluatePluginCompatibility；@deepseek-ai/cordis 4.2.2-alpha.4 normalizeServiceName；dsh-agent-loop 0.4.0-alpha.1 与 0.4.0-alpha.2 的 src/index.ts；2026-12-26 本机临时 DSH_HOME（工作区外）起 0.4.0-alpha.2 web（link: 开发树，adgc 0.44.0）的健康检查页面与报告；2026-12-24 0.4.0-alpha.1 真机记录；2026-12-30 0.4.1-alpha.1 包内 docs/upgrade-guide（17 条）与逐包 diff、工作区外临时 DSH_HOME 真机健康报告（正常 12 / 尚未验证 1）"
updated: 2026-12-30
---

**结论**：DSH 0.4.1-alpha.1 与 0.4.0-alpha.2 一样，对本插件没有要改接口代码的破坏：17 条升级导引逐条不适用，engines.dsh 照旧覆盖，只需把 TESTED_DSH 提到 0.4.1-alpha.1 并重建 0.49.2 内核；真机健康检查 正常 12 / 尚未验证 1 / 异常 0。0.4.1 的隐雷是 session-modes 把默认改成 PTC 后暴露的 run_code slim 帧不匹配（见 findings/ptc-run-code-frame-mismatch）。

## 0.4.1-alpha.1 核对（2026-12-30）

- 17 条导引逐条对照，均不需要改接口：agent-preset-select（不调 agentPresets.recompose）、auto-review-response-review、browser-binary-results（client 不用 Uint8Array）、cordis-bail-result（插件没有 bail/serial 监听器，唯一 serial 的 agent/created 返回 undefined，也没 import isBailed）、cordis-fiber-error（不用 CordisError/INACTIVE_EFFECT）、cordis-fiber-liveness（不用 fiber.uid/assertActive/runtime.fibers）、cordis-fiber-signal（不取 fiber.signal）、cua-preset-tools、deepseek-credential-sources、file-creation-mode（不调 writeText/writeBytes）、inbox-admitting-projection（client 不读 SessionSnapshot.pendingSubmissions / conversation.chat.flow）、local-shell-providers、pi-ai-1-12-model-catalog、schedule-cleanup、sidebar-text-preview、workspace-installation-directory。
- 逐包 diff：dsh-tools 仅 type import 与 types.ts 新增；dsh-agent 只改 internal fiber.isLive 与类型；dsh-agent-loop 新增 admitting 投影、runtime-context 改类型 import；dsh-session / dsh-llm / dsh-compaction 只把 @deepseek-ai/dsh-llm 的类型导入改到 /types；dsh-token-meter 无改动；dsh-tool-registry-ptc / dsh-ptc-runtime-node 与 alpha.2 相同。
- **0.4.1 的隐雷**：session-modes 把 Web、桌面端、sdk-preset、headless 默认改成 PTC 之后，`run_code` 的 slim 路径成了默认路径上的静默失效（见 `findings/ptc-run-code-frame-mismatch.md`）。
- 本次改动：`plugin/lib/health.mjs` 的 TESTED_DSH `0.4.0-alpha.2` → `0.4.1-alpha.1`；`health.test` 的 newer 夹具 0.4.0-beta.1 → 0.4.1-rc.1；docs/design-slimming 的 PTC 帧描述、docs/testing-guide-slimming T-S22 同步；插件用例 678 → 680。
- 真机（2026-12-30，临时 DSH_HOME 在工作区外，link 开发树）：健康检查 总状态 正常，异常 0 / 正常 12 / 尚未验证 1（事件被动计数）；宿主版本项 正常（tested 0.4.1-alpha.1）。本地 `target/release/adgc.exe` 原为 0.47.0（旧于插件 0.49.2，健康项 失效），`cargo build --release` 重建后 0.49.2、selftest 14/14。

## 0.4.0-alpha.2 核对要点

- **导引目录要连目标版本目录一起读**：alpha.2 包里的 `dsh-agent-loop` 0.4.0-alpha.2 源码已删掉 `create(id, options, meta)`（0.4.0-alpha.1 还在），对应导引位于 `docs/upgrade-guide/v0.4.0-alpha.2/agent-loop-create/`；README 写的「vT 是被离开的版本」与实际包内容对不上。本次同时读了 `v0.4.0-alpha.1`（12 条）与 `v0.4.0-alpha.2`（14 条）两节，避免漏掉已进 alpha.2 的变更。
- **alpha.2 变更逐条对照后不适用本插件**：`agent-loop-create`（不用 `ctx.agentLoop.create()`，只用 `ctx.get('agents').get/list`）；`cordis-std-timer`（闲置计时用全局 `setTimeout`，不注入 `timer`、不读 `ctx.timer`）；`client-commands` / `input-trigger`（只影响自定义 Web 组合，本插件是标准 Web bundle 上的一层 bundle，也不用 commandUi/inputTriggers）；`conversation-scroll-marks`（不贡献 `conversation.view`、不用那三个属性）；其余 `cua-helper-build`、显式 hostId workspace files、forge 域名分组、ptc executionMode 移除、session search 流式端点与服务、`subagent-fork-step`、`team-menu-default`、多会话 `workspace/session-stop` 都不碰。
- **关联服务键与监听参数**：0.4.0-alpha.2 仍带 `@deepseek-ai/cordis` 4.2.2-alpha.4，`normalizeServiceName` 把 `.` 静默归一为 `:`，点号键照用；保留点号是为了 0.3.x（只认点号），触发改冒号的条件仍见 `cordis-associated-service-keys-colon.md`。插件的 `prepend` 已写 `{ prepend: true }`。
- **逐包契约比对**：`dsh-compaction/lib/index.js` 0.4.0-alpha.1→alpha.2 无实质改动（仅导出引号格式），导出与 `CompactionEngine` 契约不变；`dsh-tools` lib 完全一致；`dsh-session` surface/validation 与 `dsh-llm` content/assistant-stream 类型差异为格式或注释；`dsh-client-ui-conversation` 只新增了 `conversation.input.reference.icon` 槽位，插件使用的 6 个槽位 9 个座位声明不变；`compaction-pressure-trigger` 改的是 `dsh-compaction-basic`，而本插件用自有 `thresholdRatio`（默认 0.8）并在 patch 里禁用 compaction-basic，不套用其默认值。

## 本次改动与验证

- 功能改动仅 `plugin/lib/health.mjs` 的 `TESTED_DSH`：`0.4.0-alpha.1` → `0.4.0-alpha.2`。`engines.dsh`、`devDependencies` 未动；0.2.2-rc.5 的 `@deepseek-ai/dsh-compaction` 与 alpha.2 实现差异仅注释/引号，继续可用。随后 `v0.44.1` 发布只 bump 版本号并带上验收脚本/更新说明，折叠与压缩事件路径未动。
- 机检：本机 `cargo build --release` 后 `adgc --version` 报 0.44.0；`node --test plugin/test/*.test.mjs` 652 通过、0 失败；`check-doc-claims` 通过（652/102/14）；`check-docs` 0 ERROR（既有 `docs/releasing.md` 未归类 WARN）。
- 真实宿主：在 npm 的 `@deepseek-ai/dsh@0.4.0-alpha.2` 上，用工作区外临时 `DSH_HOME` 新建独立 profile（`link:` 开发树，bundle 已挂载），web 页面确认宿主版本 0.4.0-alpha.2。设置 → 上下文折叠 → 健康检查：总状态正常，异常 0、正常 12（含宿主版本、六工具、折叠命令、宿主 7 Remote、ctx.compaction、宿主服务形状、内核 0.44.0 + selftest、6 槽位 9 座位、客户端 8 Remote、configForms、locale）、尚未验证 1（事件被动计数）。设置页各组表单与模型选择器正常渲染。
- 零上下文对抗复核：PASS（阻断 0、严重 0、一般/建议 4）。子代理独立重跑 652、逐条核对 alpha.1+alpha.2 导引与插件实际用到的宿主面、核对健康报告与进程确系 alpha.2 实例。一般项：本次无功能代码改动；点号键依赖 P19 临时兼容（未来撤 P19 需按版本迁移，见决策条）；压缩接缝单测实际从全局 npm 加载 alpha.1 的 dsh-compaction（契约 alpha.1→alpha.2 未变，真机 compaction=ok 已证）；`docs/releasing.md` 是历史记录不随本次改。未验证：三事件端到端、真实折叠回合、全量源码 diff。

## 边界与踩坑

- 临时 profile 没有模型凭据，`tools/post-execute` 与完整会话折叠未触发；事件被动计数因此保持「尚未验证」（不计入异常，符合 R30）。要补 M-1 需在配置了可用模型的 profile 里再折一次并用平台读取器重开。
- 把临时 `DSH_HOME` 放在 agent 工作区内并由受限沙箱里的命令启动 DSH 时，内核健康探针 `spawnSync` 报 version unreadable；换到工作区外并以非受限身份运行同一插件后内核项立刻正常。这是验收进程的沙箱副作用，不是 alpha.2 的兼容问题；以后复验直接用工作区外临时 `DSH_HOME`。
- 未触碰用户现有 `~/.dsh` profile（它正跑着开发树 link），验收全程用临时 profile。

## 历史：0.4.0-alpha.1（2026-12-24）

- 当时唯一挡路的是 `engines.dsh` 上界 `<0.4.0-0`：`includePrerelease: true` 下 0.4.0-alpha.1 被拒、整个 bundle 被跳过；放宽到 `<0.5.0-0` 后 0.2.2-rc.1、0.3.x、0.4.x 预发布与正式版均通过，0.5.0 起拒绝。
- `agent/pre-step`、`agent/created`、`tools/post-execute` 类型当时与 0.3.0-rc.4 逐字相同；真机 0.4.0-alpha.1 web 健康检查也是正常 12、尚未验证 1。0.4.0-alpha.1 导引其余项（agentCarrier、布尔 third arg、JobRegistry、workspace 存储 v3 等）同样不适用。