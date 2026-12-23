---
kind: decision
status: confirmed
topic: dsh-host
sources: "0.4.0-alpha.1 的 docs/upgrade-guide/v0.4.0-alpha.1/cordis-associate-colon（remote:<namespace>、connection:authentication、uiSession:sessionStatus，附 P19 兼容层「后续破坏性发布移除」）；@deepseek-ai/cordis 4.2.2-alpha.3 lib/index.js 的 normalizeServiceName（`.`→`:`）与 4.2.1（0.3.0-rc.4 所带）`${associate}.${prop}` 只认点号；2026-12-24 真机 0.4.0-alpha.1 web 里 clientRemotes 8/8 解析成功"
updated: 2026-12-24
---

**结论**：关联服务键继续写点号（`remote.session`、`remote.<namespace>`），不跟着 0.4.0-alpha.1 改成冒号——点号在 0.4.0-alpha.1 被静默归一为冒号照常工作，在 0.3.x 是唯一能用的写法；等 DSH 移除 P19 兼容层的那个破坏性发布再改成冒号并把 `engines.dsh` 下界抬到那一版。

## 理由

- 宿主 0.4.0-alpha.1 的 cordis `normalizeServiceName` 把任何含 `.` 的服务键换成 `:`，不告警；本插件的 `client.js` 里只有 `inject` 与 `ctx.inject(\"remote.\" + name)`、`ctx.get(\"remote.models\")` 这类键受影响，真机验过 8 个命名空间全部解析成功。
- 反过来，0.3.0-rc.4 所带的 cordis 4.2.1 拼的是 `${associate}.${prop}`，冒号写法在那边解析不到：现在改成冒号就等于把 `engines.dsh` 下界抬到 0.4.0-alpha.1、砍掉 0.3.x 用户，而用户手上装的还是 0.3.0-rc.4。

## 触发条件（什么时候再动）

- 宿主的 upgrade guide 出现「remove the dot compatibility」或运行时报服务找不到 `remote:<name>` 一类错误：那时把 `client.js` 的 `inject`、`ctx.inject`/`ctx.get` 里的 `remote.` 全部改成 `remote:`，同时把 `engines.dsh` 下界改成那一版（`dsh-doc` 的 dsh-version 一节点名要用运行版本当下界）。
- `health.mjs` 里 `clientRemotes` 那条的 expect 文案也写着 `ctx.inject([\"remote.<名字>\"])`，改键名时一起改，别留两份说法。
