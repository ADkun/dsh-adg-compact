---
kind: question
status: open
topic: skill-reinject
sources: "用户 " + today + " 会话（/grill-me）；plugin/lib/skill-reinject.mjs 的 judge / messagesFor / plan；plugin/lib/skill-mute.mjs；plugin/client.js 的 SessionStatsDock；docs/design-skill-reinject.md 的「会话级白名单」"
updated: 2026-12-27
---

**结论**：会话级技能屏蔽是永久的——一次取消管到本会话结束；而长会话分阶段、各阶段要的 skill 不同，于是面板逼人预测「下一阶段还用得上吗」，这件事人做不到。再叠加 `reinjectSkillsMax` 默认 0（不限条数、每次折叠把全部仍存活的正文重喂一遍），名单越长、决定越难。方向未定，候选是把语义从「永久屏蔽」改成可自愈的「先收起」，并给被收起的名字留一行指针。

## 症状

- 取消勾选 = 写进 state 槽 `skills`（`session_skills` 表）的 `muted` 集合；`judge` 在 `reinjectSkillsMax` 名额之前按名剔除，此后本会话不再自动补回，只有模型再调 `skill`、用户再敲 `/名` 才把正文带回上下文。
- 多阶段长会话：上一阶段的 skill 到下一阶段无用，但用户不知道下一阶段用什么，勾与不勾都像赌博。
- 面板每行只有「名字 + 类别(user/model) + 四态之一」，没有描述、没有体积、没有「上次什么时候用过」，判断依据只剩名字（`client.js` 的 SessionStatsDock）。
- 默认不限条数 → 「关掉」还带着省 token 的动机。

## 待定的设计岔口

1. 判断权：人预测（现状）/ 模型在 fold 自报（`fold` 有 `focus`，可加结构化参数）/ 证据（再被加载即证据，k 次折叠没用就退休）/ 不判断（全留但载体便宜）。
2. 收起的载体：彻底消失 / 一行指针（名 + 描述 + 取回方式）/ 首段摘要。
3. 恢复条件：永久 / 再被加载即自愈 / N 次折叠后 / 下一次阶段。
4. 阶段边界：折叠即边界 / 显式阶段手势 / 纯衰减计数。
5. 面板形态与默认值（依赖 1–4）：分节方式、行内信息、user 与 model 两类是否用不同默认。

## 已在查（第 1 轮发起的两个子代理）

- 真实长会话里每次折叠重注入的 token 量与不同 skill 数的分布（决定「删掉会话级开关」是否可行）。
- 宿主对 `disable-model-invocation` skill 的可见性与可加载性（决定「一行指针」对 `/bro` 这类 skill 是否有效）。
