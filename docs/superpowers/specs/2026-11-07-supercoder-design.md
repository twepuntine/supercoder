# supercoder — design

*2026-11-07. Approved by the user in conversation; decisions marked "my call" were made by Claude and can be overridden.*

## Intent

A terminal hub that wraps the two AI coding agents the user already uses, **Codex CLI** and **Claude Code**, so they can pick a project, pick an agent, work in that agent full-screen, and always see a live meter of tokens, estimated cost, latency and throughput. Back in the hub, compare agents on the same project. The itch: the user bounces between these tools and has no view of what each one costs or how it performs.

## Goals

- Zero friction: an agent launched through the hub feels identical to launching it directly (keys, colors, resize, Ctrl-C pass through).
- A one-line live meter on the last terminal row while the agent runs, refreshed within ~1s of each completed turn.
- Numbers come from the agents' own session logs on disk (what they actually billed), never from screen scraping.
- Per-project history: **every** Codex and Claude session ever logged for that folder counts, not only hub launches (user's decision).
- Login state detected per agent; login offered inline.
- New-project creation: folder + `git init`.

## Non-goals (v1)

- Calling model APIs directly; being a chat client.
- Agents other than Codex CLI and Claude Code (the adapter interface must make adding another straightforward).
- Reconciling against ChatGPT / claude.ai subscription billing.
- Windows. macOS first; Linux incidental.
- Choosing the model inside the hub (my call): the agent's own picker is used; the meter reports whatever model the log says.

## Anti-goals

- Breaking the wrapped agent: garbled rendering, swallowed keystrokes, lost resize. If the meter and the agent conflict, the agent wins and the meter degrades (hides) rather than corrupting the screen. **Small quirks are acceptable** (user's decision): cursor shape, mouse selection crossing the bar, brief flicker on full redraws.
- Writing into the agents' config or log directories. Read-only.

## Constraints

- TypeScript on Node 24 (user handed the stack to me). `node-pty` compiled locally (Xcode CLT present).
- Must not require changes to how Codex or Claude Code are configured.

## Facts about the environment (2026-11-07)

| Item | Finding |
|---|---|
| Codex | `codex-cli 0.166.0`, `~/.local/bin/codex`, logged in via ChatGPT. `codex login`, `codex login status` → "Logged in using ChatGPT". Default model `gpt-6-astra`. |
| Claude Code | `2.1.319`, `~/.local/bin/claude`, logged in via claude.ai. `claude auth login`, `claude auth status` → JSON with `"loggedIn": true`. |
| Codex logs | `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`. Line 1 `session_meta` with `payload.cwd`, `payload.originator` (`codex-tui` for the CLI). Per turn: `turn_context` (`payload.model`, `payload.turn_id`); `event_msg` `task_started` / `task_complete` (`payload.turn_id`, ISO `timestamp`); **one `token_usage_record` per model response** (`payload.turn_id`, `payload.usage` = that response; `payload.turn_token_usage` = running total for the turn; fields `input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens, reasoning_output_tokens, total_tokens`); `event_msg` `token_count` (older logs only had this; `payload.info.last_token_usage`). `cached_input_tokens` is a **subset** of `input_tokens`. |
| Claude logs | `~/.claude/projects/<slug>/<sessionId>.jsonl`, slug = cwd with every non-alphanumeric char → `-` (e.g. `-Users-augustineboateng-Projects-Claude-Projects-supercoder`). Subagent transcripts under `<slug>/<sessionId>/subagents/`. `type:"user"` lines carry `timestamp`, `uuid`, `promptId` (same for every line belonging to one human prompt, including tool results), `isMeta`, `message.content` (string, or array; tool returns have a `tool_result` block). `type:"assistant"` lines carry `timestamp`, `requestId`, `message.model`, `message.usage.{input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens}`; several assistant lines share a `requestId` (one per content block) → dedupe by `requestId`. `cache_read_input_tokens` is **separate** from `input_tokens`. Other line types (`api-request`, `attachment`, `system`, `last-prompt`, …) are ignored. |
| Pricing (USD / 1M tokens, Anthropic list) | fable-5-1 10 / 50 / cache-read 0.25; opus-5-5 4 / 20 / 0.20; opus-5 5 / 25 / 0.50; opus-4-8, 4-7, 4-6 5 / 25 / 0.50; sonnet-5-5 2 / 10 / 0.20; sonnet-5 2 / 10 / 0.20; sonnet-4-6 3 / 15 / 0.30; haiku-5-5 0.10 / 0.50 / 0.01; haiku-4-5 1 / 5 / 0.10. Cache write = 1.25 × input. `gpt-6-astra`: unknown → null. Both agents run on subscriptions here, so dollars are **estimated API-equivalent** and labeled so. |

## Definitions

- **Turn** = one human prompt through to the final answer, including every tool call in between, for both agents. Codex: `task_started → task_complete` for one `turn_id`. Claude: a `user` line opens a turn (`turnId = promptId`) only when a human typed it: not a `tool_result` return, not `isMeta` or `isSidechain`, and not harness-injected text (`<command-name>` slash-command records, `<local-command-stdout>`, `<local-command-caveat>`, `<task-notification>`, `<system-reminder>`). Assistant lines carry no `promptId` and attach to the currently open turn, so a reply provoked by a task notification folds into the human turn it interrupted. Start = that user line's timestamp, end = last assistant line before the next human prompt.
- **Session** (history table) = one primary transcript with at least one turn. Claude subagent transcripts (`<sessionId>/subagents/*.jsonl`) count toward tokens and cost but not as sessions; empty transcripts (title-only files) count toward nothing.
- **Latency** = wall time of a turn. **tok/s** = turn output tokens ÷ turn duration. The bar shows the last turn; summaries show averages over turns that have both timestamps.
- **input** = *uncached* input tokens for both agents (Codex adapter subtracts `cached_input_tokens`; Claude's `input_tokens` is already uncached). **cacheRead**, **cacheWrite**, **output**, **reasoning** tracked separately.
- **Hub session** = one launch of an agent from the hub. It may span several agent log files (Claude `/clear`, Codex `/new`, resume). "Run again" is a fresh launch.

## User flow

```
$ supercoder
 Welcome. What are we working on?
 › Existing project / New project / Recent: supercoder, CoMentor, biller
→ existing: path prompt · new: name + parent dir, mkdir, git init

 supercoder · myapp — pick an agent
 › claude   Claude Code 2.1.319   ● logged in
   codex    Codex CLI 0.166.0     ○ not logged in
   Log in to an agent / Change project / Quit
→ picking a logged-out agent, or "Log in", runs that agent's login command in the foreground, then returns here.

[agent runs full-screen on rows 1..N−1]
─────────────────────────────────────────────────────────────────────────────
 codex · gpt-6-astra │ myapp │ ⏱ 14:22 │ in 48.2k  out 6.1k  cache 31k │ ~$0.47 │ last 3.8s · 41 tok/s

[agent exits]
 Session: codex · gpt-6-astra · 14m22s · 7 turns · in 48.2k / out 6.1k / cache 31k · ~$0.47 · avg 3.6s · 44 tok/s
 Project totals (all sessions ever logged for this folder)
  agent   model              sess  tokens  est.$  avg lat  tok/s
  claude  claude-fable-5-1      3   212k   1.84    4.1s     52
  codex   gpt-6-astra           2    96k   —       3.6s     44
  — no price for gpt-6-astra; add one to ~/.config/supercoder/pricing.json
 › Run codex again / Switch agent / Change project / Quit
```

## Architecture

```
src/
  cli.ts                 wizard loop: project → agent → run → summary → loop
  config.ts              paths: ~/.config/supercoder/{index.json,projects.json,pricing.json}, agent log roots
  hub/projectPicker.ts   new / existing / recent; mkdir + git init
  hub/agentPicker.ts     list adapters with install + login state; login action
  hub/summary.ts         this-launch block + per-agent comparison table (pure renderers)
  pty/runner.ts          node-pty spawn (rows−1), raw passthrough, scroll region, resize, bar painter
  pty/filter.ts          pure escape-sequence filter for child output
  pty/statusLine.ts      pure MeterState → one line that fits the width
  agents/types.ts        AgentAdapter, LaunchSpec, ParseContext, Exec
  agents/claude.ts       Claude Code adapter
  agents/codex.ts        Codex CLI adapter
  metrics/types.ts       TokenUsage, TurnEvent, Turn, SessionMetrics
  metrics/aggregate.ts   Aggregator: merge TurnEvents by turnId → SessionMetrics
  metrics/pricing.ts     bundled + user price table; costUsd()
  metrics/tailer.ts      followDir(): tail every accepted *.jsonl created or appended under a dir
  store/index.ts         SessionIndex: scan agent log trees → SessionRecord[], cached by size+mtime
  store/projects.ts      recent projects (max 10)
pricing.json             bundled default prices
```

**Adapter contract.** Each agent adapter knows how to detect itself, report login state, give its login command, describe how to launch (command, args, which log directory to follow, and an `accept(file, firstLine)` predicate for files in that directory), and turn one JSONL line into zero or more partial `TurnEvent`s keyed by `turnId`. The aggregator merges partials: `startedAt` first-wins, `completedAt` last-wins, `model` last-wins, `usage` is summed.

- **Claude adapter.** Launch plain `claude` with cwd = project. Follow `~/.claude/projects/<slug>/` recursively (picks up subagent transcripts). Accept every file. `turnId = promptId`. User line without `tool_result` → `{turnId, startedAt: timestamp}` (the aggregator's first-wins keeps the earliest). Assistant line with an unseen `requestId` → `{turnId: promptId ?? current, usage, completedAt: timestamp, model}`.
- **Codex adapter.** Launch plain `codex` with cwd = project. Follow `~/.codex/sessions/` recursively (midnight rollover; `codex resume` appending to an older file). Accept a file iff its first line is `session_meta` with `payload.cwd` equal to the project path. `task_started` → `{turnId, startedAt}`; `task_complete` → `{turnId, completedAt}`; `turn_context` → `{turnId, model}`; `token_usage_record` → `{turnId, usage}` from `payload.usage` with `input = input_tokens − cached_input_tokens`; `token_count` → usage from `last_token_usage` **only if** no `token_usage_record` has been seen in this file (legacy logs).

**PTY runner.** Real stdin in raw mode. `node-pty` spawn with `cols` = terminal cols, `rows` = terminal rows − 1, `name: 'xterm-256color'`. Emit `CSI 1;{rows−1} r` (scroll region) so the child's scrolling never reaches the last row; paint the bar on row `rows`. Child output passes through unchanged except: alt-screen enter/exit (`CSI ?1049h/l`, `?47h/l`, `?1047h/l`) is swallowed, and `CSI 2J` is rewritten to clear only the region. After any child output chunk, repaint the bar (throttled ≤ 20 Hz) with save-cursor / move / write / restore-cursor. On `SIGWINCH`: resize pty, reset region, repaint. On exit: reset region, restore cursor, leave raw mode. The bar is hidden entirely below 60 columns. **A throwaway spike proves this with both real agents before anything else is built**; if the pass bar is not met, fall back to rendering through `@xterm/headless` (hub owns the whole screen).

**Cost.** `pricing.json` keyed by model id prefix with `input, output, cacheRead, cacheWrite` per 1M tokens, any of which may be `null`. Longest key that is a prefix of the model id wins. User override file `~/.config/supercoder/pricing.json` is merged over the bundled table. Missing `cacheRead` → 0.1 × input; missing `cacheWrite` → 1.25 × input; missing `input` or `output` → cost is `null`, rendered `—`, footnoted. Dollar values are prefixed `~` and labeled *est. API-equivalent*.

**History index.** `SessionIndex.refresh(projectDir)` scans `~/.claude/projects/<slug>/**/*.jsonl` and `~/.codex/sessions/**/*.jsonl`, parses each with its adapter into a `SessionRecord` (agent, model, projectDir, file, startedAt, endedAt, turnCount, totals, avgLatencyMs, avgTokPerSec, viaHub), and caches by file path with `size` + `mtimeMs` in `~/.config/supercoder/index.json`. A file is re-parsed only when size or mtime changed; Codex files for other projects are remembered as "not this project" and skipped. Hub launches tag the files they touched `viaHub: true`. Project comparison groups records by agent for the normalized project path (realpath, trailing slash stripped). `projects.json` holds the 10 most recent project paths.

## Decisions (my calls)

1. Stack: TypeScript, Node 24, `node-pty`, `@inquirer/prompts` for menus, hand-rendered ANSI for bar and tables (no Ink), `vitest`, `tsx` dev, `tsc` build, bin `supercoder`.
2. No hub-level model picker.
3. New project = name + parent folder (default: parent of the last-used project, else `~/Projects`), `mkdir -p`, `git init`. No templates.
4. Storage is JSON under `~/.config/supercoder/`, not SQLite.
5. Turn = per human prompt for both agents; Claude via `promptId`.
6. Directory following for both agents instead of Claude's `--session-id`.
7. `input` means uncached input for both agents.

## Decisions (the user's)

- History covers every session ever logged for the folder, not just hub launches.
- Keep the live bar even if it introduces small rendering quirks in the wrapped agent.

## Open risks

- Scroll-region passthrough may fight one agent's renderer → the spike decides; fallback is headless xterm (~1 extra task).
- Codex's log format is internal and has changed before; the parser accepts both the `token_usage_record` and legacy `token_count` shapes.
- Claude Code may change `promptId` semantics; fallback is "user line without `tool_result` opens a turn".

## Spike result

**Decision: `scroll-region`.** A throwaway wrapper (node-pty child at rows−1, `CSI 1;{rows−1} r`, bar painted on the last row after each output chunk and every second) was driven by an automated harness (outer node-pty + `@xterm/headless`) against both real agents in a fresh folder: startup incl. the trust dialog, a prompt and reply, a 120×40 → 100×30 resize, and exit.

| Check | Claude Code 2.1.319 | Codex CLI 0.166.0 |
|---|---|---|
| Bar on last row after startup | PASS | PASS |
| Bar still there after a reply; reply visible | PASS | PASS |
| Bar exactly once (no ghost copies) | PASS | PASS |
| Bar on new last row after resize, exactly once | PASS | PASS |
| Exit after Ctrl-C ×2 | PASS | flaky (timing of the second Ctrl-C; keystrokes were delivered) |

Control sequences observed from the children and how the runner must treat them:

- **Claude Code** emits `CSI r` (reset scroll region) at startup and exit, enters the alt screen (`CSI ?1049h`) and clears with `CSI 2J`. The runner swallows `?1049h/l`, rewrites `2J` as a per-line clear of rows 1..rows−1 plus cursor home, and **replaces a bare `CSI r` with its own scroll region**. A child's explicit `CSI a;b r` passes through unchanged: Codex sets a region above its composer to scroll history into, and since the child believes the screen is rows−1 tall such a region can never reach the bar row. (The first implementation rewrote those too, which fought Codex's history scrolling; fixed in the final review.)
- **Codex CLI** emits `CSI J` (erase to end of screen) on resize and on exit, and synchronized-output markers `CSI ?2026h/l`, OSC 0 (title) and OSC 7501. `CSI J` wipes the bar row until the next repaint (≤ 50 ms): accepted flicker. Everything else passes through.
- Neither agent needs the headless-xterm fallback.

Accepted quirks: brief bar flicker on Codex resize; mouse selection can include the bar row.

Operational findings carried into the plan:
- `node-pty` 1.1.0 ships macOS prebuilds, but npm 11 skips its install script by default, so `prebuilds/darwin-arm64/spawn-helper` lacks the execute bit and `spawn` fails with `posix_spawnp failed`. The runner `chmod +x`es that file if needed before the first spawn.
- When the hub itself runs inside a Claude Code session, the child inherits `CLAUDE_CODE_CHILD_SESSION` and Claude Code turns transcript saving off ("inherited CLAUDE_CODE_CHILD_SESSION marker"). The runner removes `CLAUDECODE`, `CLAUDE_PID`, `CLAUDE_EFFORT` and every `CLAUDE_CODE_*` variable from the child's environment.
- Both agents may drop keystrokes typed during their first second or two of startup; not a wrapper issue.

## Verification

Automated: `npm test` → 14 files, 92 tests green (parsers, aggregator, pricing, follower, status line, filter, runner integration under a real pty, index, projects, summary); `npm run typecheck` clean; `npm run build` produces `dist/cli.js`.

End to end (2026-11-07, this Mac, built CLI driven inside an outer pty by a headless-xterm harness; both agents logged in):

| # | Check | Result |
|---|---|---|
| 1 | New project `~/Projects/sc-e2e` created through the hub with `.git` | PASS |
| 2 | Claude Code: prompt that runs one shell command → bar shows `in 34  out 109  cache 115.2k │ ~$0.38 │ last 6.2s · 18 tok/s`; session block says **1 turn** | PASS |
| 3 | Resize 120×40 → 100×30 mid-session: bar on the new last row, exactly once, Claude redraws cleanly | PASS |
| 4 | jq over the Claude transcript (distinct `requestId`): output 109, input 34, cache read 86,977 + write 28,221 = 115.2k, one `promptId` | matches |
| 5 | Codex CLI: same prompt → bar `in 22.2k  out 60  cache 21.9k │ — │ last 4.6s · 13 tok/s`, model `gpt-6-astra`, cost `—` with footnote; jq Σ(input−cached) = 22,227, cached 21,888, output 60, 1 `task_complete` | PASS / matches |
| 6 | `codex exec` run directly in the folder, then hub: Codex row shows **2** sessions | PASS |
| 7 | Existing folder never used through the hub (this repo): Claude history appears — 1 session, 6 human turns, two subagent transcripts folded into its tokens (37.6M, ~$32.02) but not counted as sessions; first index over ~370 Codex files took 54 ms. (Before the review fixes this row read "2 sessions, 21 + 1 turns": slash-command records and task notifications were being counted as turns and the subagent file as a session.) | PASS |
| 8 | Log out / log in flow | **not exercised** — would log the user out of Codex; the login path is covered by unit tests for `loginCommand` and the runner's `meter: false` mode |

Observed while verifying (not defects in the hub): both agents show first-run dialogs in a new folder (Claude trust, Codex update + trust) and drop or misread keystrokes sent within ~1 s of a dialog appearing; Codex can be redirected to another folder from its own pickers, in which case its session is correctly **not** counted for the launch folder; any session an agent writes for the folder while a launch is open is counted (a concurrent `codex exec` showed up on the bar), which is the intended "what did this folder cost" semantics.

Change made as a result of E2E: the CLI ignores `SIGINT` at the process level, because a double Ctrl-C used to quit Codex could land its second keystroke on the hub after Codex had exited and kill it before the summary printed.

Changes made as a result of the final code review (all test-first, suite 98/98): the history cache now records which project each log file belongs to, so indexing one project no longer hides another's sessions (cache format v2; a v1 cache is discarded on load); only a bare `CSI r` is rewritten by the output filter; Claude turn starts exclude meta, sidechain and harness-injected user lines; subagent and empty transcripts no longer count as sessions or null the cost column. The Codex end-to-end scenario was re-run after the filter change (see row 5).
