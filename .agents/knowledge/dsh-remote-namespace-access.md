---
kind: knowledge
status: confirmed
sources:
  - 宿主 0.3.0-rc.2 的 docs/upgrade-guide/v0.2.3-alpha.3/models-remote（remote.session.modelCatalog → remote.models.catalog）
  - 宿主 0.3.0-rc.2：dsh-api-gateway/src/client/index.ts 的 remoteServiceKey、src/utils.ts createTraceable 的 associate 分支
  - 宿主 0.3.0-rc.2：docs/api-gateway.zh.md（Direct 与作用域调用出现在 ctx.remote.<namespace>）
  - 本仓 docs/design-model-picker.md（R31 的细则）与 client.test 的「the catalog is read from the namespace this Host has, and only that one」
updated: 2026-12-16
topic: remote-access
---

# 插件客户端怎么读宿主的 Remote namespace

**结论**：每个 namespace 都是名为 `remote.<namespace>` 的 Cordis 服务。`ctx.remote.foo` 能取到，是因为 `remote` 服务的 tracker.associate 把属性访问转发成对 `remote.foo` 的取值——而这一步会走普通的 inject 检查。所以**不在 inject 名单里的 namespace，属性访问会抛 `cannot get property ... without inject`，不是返回 undefined**。

## 三条读法，按可靠性排序

1. `ctx.get('remote.models')` —— 不走 inject 检查，缺席返回 undefined。要给「宿主可能没有这个能力」的读取用这一条。
2. `ctx.inject(['remote.models'], (scope) => ...)` —— 服务到位才回调；宿主异步挂载 namespace 时，这是唯一不会把「还没挂上」误判成「不支持」的读法。
3. `ctx.remote.models` —— 只在 inject 名单里写了 `remote.models` 时才安全；把它写进 apply 的 inject 数组会让整个客户端半边等它，宿主不给就整块不挂载。

## 取舍

- 可选能力用 1 或 2；必需能力才用 3。
- 宿主版本区间跨越大时别先查版本号再分支：按能力探测（方法是否存在），版本号只会多一个会过期的判断。

## 已知陷阱

- **旧名字不留 shim**：`session.modelCatalog` 在 0.2.3-alpha.3 搬成了 `models.catalog`，0.3.0-rc.2 上旧名彻底没有——命名空间还在、方法不在，所以读旧名不报错、只返回 undefined，两个下拉静默变空。目录挑门与兜底的口径见 docs/design-model-picker.md。
- 用假 ctx 写的用例会把旧接口固化下来：假上下文必须跟真实宿主对齐，否则绿着也只是自证。