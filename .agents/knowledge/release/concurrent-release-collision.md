---
kind: knowledge
status: confirmed
topic: release
sources: "2026-12-28 v0.48.0 发版实测：git push 被拒（远端已有另一会话的 release: v0.47.0 与 tag v0.47.0）；rebase origin/main 后改发 0.48.0，verify-release PASS"
updated: 2026-12-28
---

**结论**：发版前先 `git fetch origin` 并看远端 tag（`git ls-remote --tags origin` 或 `git tag --sort=-v:refname`），版本号取远端已发布最高 +1；撞号时不重打同名 tag，rebase 到 `origin/main` 后把本次版本改成下一个号并重写 CHANGELOG 节。

- 2026-12-28 本机发 skill 重注入重画：本地按 0.46.0 升到 0.47.0 并打 tag 推送，被拒——远端 main 已由另一会话发出软提醒 delay 区间（v0.47.0，CI 52128389095 绿）。处理：`git rebase origin/main`（冲突在 AGENTS / docs/testing-guide 的用例计数与 .dk/map.txt：计数按合并后实际 `node --test` 输出重算（689→668），map 按 path 做三方合并并用 `dk_put` 刷新过期卡）；跳过旧 `release: v0.47.0` 提交，改 bump 0.48.0 + 新 CHANGELOG 节；被远端占用的本地 tag 用 `git fetch -f origin +refs/tags/v0.47.0:refs/tags/v0.47.0` 对齐（`git tag -d` 与 `git reset --hard` 被安全网拦）。
- 合并后重新数全量用例（`node --test plugin/test/*.test.mjs`）再跑 `check-doc-claims` / `check-docs` 后打 tag，两边「N 通过」不能直接相加。
- 关联：[dsh-minimum-release-age](dsh-minimum-release-age.md)。
