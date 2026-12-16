---
kind: knowledge
status: confirmed
sources:
  - 2026-12-16 本机实测：`dsh web --no-open --port 3099` 的 stdout 里那行 `dsh web: http://…/?token=…` 就是带 token 的入口
  - 2026-12-16 实测：token 进得去、路径 `/settings` 被 403 挡回，之后同一标签的 `/` 也 403；用户自己那台 3080 的标签不受影响
updated: 2026-12-16
topic: verification
---

# 客户端改动怎么在真机 GUI 里验收（不碰用户正在用的那台）

**结论**：自己起一台 `dsh web` 拿它打印的 token，用 magpie 浏览器开自己的标签看设置页；用户那台正在跑的主机没有 token 进不去，别去试它的路径。

## 步骤

1. `mkdir -p _tmp/verify-ui && (nohup dsh web --no-open --port 3099 > _tmp/verify-ui/host.log 2>&1 &)`，等 10~12 秒（装插件要时间）。
2. `grep 'http://' _tmp/verify-ui/host.log` 拿到 `http://127.0.0.1:3099/?token=…`。token 是进程内的，磁盘上没有，只能从 stdout 拿。
3. 同一个 DSH_HOME 起的第二台主机读的是同一份 `settings.yaml` 与凭据，所以模型目录是真的（不需要凭空造 provider）；只读设置页、不跑会话，就不会碰用户的会话日志。
4. magpie 浏览器 `tab_new` 那个 URL（自己的标签，开在用户标签后面），走 账号菜单 → 设置 → 侧栏目标插件那一节。
5. 截图后要裁剪：`getBoundingClientRect` 乘 `devicePixelRatio` 拿到像素框，再用 web profile 里那个 sharp（`<DSH_HOME>/profiles/web/node_modules/sharp`，require 时写 Windows 盘符路径，别用 `/c/...` 的 bash 路径）`extract().png()` 出图；过程件都收在 `_tmp/verify-ui/`。
6. 收尾：关掉自己的标签（设置页的改动没点保存就随标签一起丢，绝不能顺手点保存），`taskkill //PID <pid> //F` 杀掉 3099 那台的 node。

## 边界

- 用户那台主机（本机是 3080，`dsh web --no-open` 起的）没有 token 就进不去：它的 cookie 在用户浏览器里，换个标签碰运气会撞 403，而且撞过之后连 `/` 都可能 403——别拿在跑的主机做实验。
- 第二台主机与本机同端口会冲突；端口 0 可以交给系统挑，但 url 要再从日志里读一次。
- 这台主机的设置页读写的是**用户真实配置**：只看不动，改完不保存。