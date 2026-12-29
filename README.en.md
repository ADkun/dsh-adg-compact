<div align="center">

<img src="./plugin/assets/icon.svg" width="96" height="96" alt="">

# dsh-adg-compact

**A cache-friendly, task-aware token-saving plugin for DSH**

<p>
<a href="https://github.com/ADkun/dsh-adg-compact/releases"><img src="https://img.shields.io/github/v/release/ADkun/dsh-adg-compact?label=release&amp;color=2ea44f" alt="release"></a>
<a href="https://github.com/ADkun/dsh-adg-compact/stargazers"><img src="https://img.shields.io/github/stars/ADkun/dsh-adg-compact?label=stars&amp;color=6e7681" alt="stars"></a>
<a href="./LICENSE"><img src="https://img.shields.io/github/license/ADkun/dsh-adg-compact?label=license&amp;color=0969da" alt="license"></a>
</p>

<p>
<img src="https://img.shields.io/badge/Windows-X64-0078D6?logo=windows&amp;logoColor=white" alt="Windows x64">
<img src="https://img.shields.io/badge/Linux-X64-FCC624?logo=linux&amp;logoColor=333333" alt="Linux x64">
<img src="https://img.shields.io/badge/macOS-X64-333333?logo=apple&amp;logoColor=white" alt="macOS x64">
<img src="https://img.shields.io/badge/macOS-arm64-333333?logo=apple&amp;logoColor=white" alt="macOS arm64">
</p>

[简体中文](./README.md) · English

</div>

## The idea and the features

Let the model itself decide when to fold and what to keep, and reuse the prefix cache as much as possible.
The goal is to keep a long task going and the cache hit rate high — sustained long-horizon work at lower cost.

What it does:
- Defines the task as a series of "big stages": at the first reminder the model estimates how far the current stage has come, and the fold position is estimated from the tokens grown this round (since the last fold or a new session).
- A fold keeps only the facts still in force and the history that matters, dropping the laborious process and stale information.
- A fold turns everything after the un-foldable system prompt up to the latest foldable point (such as the newest user message) into one checkpoint, cutting the context to a minimum so the first post-fold cache miss re-pays less.
- Besides the fold summary, before a fold the model can hand its important notes on the current work to its post-fold self, so the work stays continuous.
- Re-attaches loaded skills automatically, and lets the model name, at fold time, which skills it does not want re-attached.
- Trims tool output to a given budget; the full output is kept locally and the model can recall it.
- At summary time the summary model may name the images to keep; those images go into the folded block as recallable links.
- When the upstream model API's cache expiry time is known, optionally turn on one of these (choose one):
  - Idle pre-warm fold: after the session has been idle for the given time, wake the session and ask for a fold (or start a background fold directly); the fold uses the session model and all the original context, so the prefix cache is reused.
  - Idle wake cold fold: after the session has been idle for the given time, start a background fold directly; the fold uses the given model and part of the context, and does not reuse the prefix cache. (Not recommended)
- Disables DSH's basic compaction plugin and DSH's tool-slimming plugin;
- Takes over DSH's /compact command and provides the two manual fold commands /hotfold and /coldfold.

What it does not do:
- No fixed limits by parameter: e.g. the number of re-attached skills is not capped by a fixed parameter, and tool results are not re-attached by a fixed parameter.

## Limitations

This plugin is currently maintained by one person; the main use case is long-horizon programming / project tasks with a 1M-context model, and support and coverage for other scenarios are not guaranteed.
- It is not known whether this plugin suits RP scenarios.
- It is not known whether this plugin suits models with very short context windows; in that case the parameters need tuning for the best result.

## Install

The plugin entry is the `plugin/` directory (where `cordis.patch.yml` lives) — whichever way you install, point there. The `#path:plugin` at the end of the remote address is what points at that subdirectory.

| Way | What to do |
| --- | --- |
| Marketplace · one click | On dsh-market's plugin page, click Install: an entry carrying an npm name installs the npm package `dsh-adg-compact`, one without it uses the stable release asset `dsh-adg-compact.tgz` — the same content either way |
| Settings · remote | Plugins → Add plugin, then enter `https://github.com/ADkun/dsh-adg-compact#path:plugin` |
| Settings · local | Plugins → Add plugin, then enter the absolute path of the `package` directory |
| CLI · npm | `dsh plugin --profile <profile> add dsh-adg-compact` — the package CI publishes; pin a version with `dsh-adg-compact@<version>`, or take a prerelease with `dsh-adg-compact@next` |
| CLI · remote | `dsh plugin --profile <profile> add 'github:ADkun/dsh-adg-compact#path:plugin'` |
| CLI · local | `dsh plugin --profile <profile> add link:<absolute path of the package directory>` |

`--profile` goes before `add`: `dsh plugin add --profile …` fails with `required option '--profile' <name> not specified` — argument order, not a package that will not install.

The plugin also needs a kernel. This npm/git package does not carry `adgc`. With no kernel, a red strip appears above the composer — click Install to fetch it once (about 3 MB, verified, then copied to `~/.dsh/state/dsh-adg-compact/bin`); the next tool call uses it, no DSH restart. Settings → Updates and kernel → Download kernel does the same. It never downloads on its own.

## Six tools

- **fold** — folds the current context into one note that keeps only the facts still in force; the originals go to the local archive, and **the model can name what must be kept**.
- **unfold** — reads a span back verbatim: a folded block, or a trimmed tool output, whole or by line range.
- **recall** — full-text search across the archive, with the lines around each hit.
- **budget** — reports current usage, what the archive holds, and what a fold would leave alone.
- **delay** — reports how far the current "big stage" has come (1–100), so the half-forced reminder lands at the stage's end.
- **stash** — save important work before a fold: after the next fold it is carried back into context verbatim, exactly once, then dropped; an empty string clears it.

## Automatic behaviour

- **An escalating reminder**: each step of context growth nudges the model to fold — the first a soft reminder (it only asks whether the big stage has ended), the second half-forced, the third and later forced. The rungs only get firmer, and the soft and half-forced ones appear once each.
- **Soft reminder and `delay`**: the soft reminder asks whether the big stage has ended; the model may answer with `delay`, which pushes the second reminder to the stage's end. `delay` lands once per cycle.
- **Forced fold**: at the threshold (80% of the window by default) the plugin stops asking and folds once itself.
- **Idle folding**: a session idle past the idle time folds once on its own — three choices, off by default: **idle pre-warm fold** folds once while the cache has not expired — by default the main session model starts it (`idleFoldWarmTrigger` is `session`: one synthetic English message asks the model to call `fold` itself, choosing the focus, at the cost of one more foreground turn); set it to `direct` and the plugin runs the same fold `/hotfold` runs with no focus, writing no synthetic message and spending no foreground turn. **idle wake cold fold** folds once, cold, on the first step of the next turn after the cache has expired, with `summaryModel`. If a pre-warm fold finds the cache has expired, a warning appears above the composer.
- **Skills re-attached after a fold**: once a skill is in effect (invoked with `/name`, or loaded by the model through the `skill` tool or a PTC dispatch), only after a fold has taken its body away does a step where it is missing get it back verbatim (a fixed framing line, then the body); a fresh load is never duplicated before a fold takes it. Release it by unticking its row in the `▾` skill ledger below the composer, or by naming it in `fold`'s `release` argument; a fresh load brings it back, and a skill never to re-attach goes in the settings list.
- **Tool-result slimming**: oversized tool output is cut to a budget (8192 tokens by default), keeping as much as the budget allows; the original is archived and can be read back.
- **Instruction changes as a diff**: when an instruction file such as AGENTS.md changes by a line, only the change against the copy last sent goes out (a line diff, three lines of context) - not the whole file again. A small file, a change that rewrites most of it, or a body the host's own checksum will not vouch for still goes whole: the first two save nothing as a diff, and the last one is where not saving beats sending something wrong.
- **Official compaction**: DSH's `/compact` command drives folding at the platform's pace (the pressure interface is left to external hosts and test benches), with the same effect as `fold`; the host's own compaction-basic steps aside for it.
- **Status row and session totals**: above the composer, fold progress; below it, the session's running totals:
  - fold: how many times the context was folded
  - trim: how many tool outputs were cut
  - saved: how many context tokens were saved

## Docs

The documents below are written in Chinese. This page translates [README.md](./README.md); if the two disagree, the Chinese version is right.

- What is true now (design): [docs/design.md](./docs/design.md)
- What comes next (roadmap): [docs/roadmap.md](./docs/roadmap.md)
- How to know nothing broke (tests and acceptance): [docs/testing-guide.md](./docs/testing-guide.md)
- Releasing and maintenance: [docs/releasing.md](./docs/releasing.md)

## License

MIT, see [LICENSE](LICENSE).
