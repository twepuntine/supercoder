# supercoder v2 — product pass

*2026-11-08. Derived from the v1 product/UX review (fresh reviewer + author). The user asked for the review to be implemented without further questions; decisions marked "my call" are Claude's and can be overridden. Supersedes nothing in the v1 spec except where stated.*

## Intent

v1 proved the meter. v2 makes supercoder a hub a person reaches for ten times a day: one keystroke to launch from inside a project, history readable without running an agent, resume, honest and self-explanatory numbers, and the data it already collects put to use (context fullness, per-turn cost, time windows, budgets).

## Goals

1. **Fast path.** `supercoder` inside a project goes straight to the agent menu; `supercoder codex` launches. Arguments for everything the wizard does.
2. **History without launching.** A "Show history" action, the table shown above the agent menu when the folder has sessions, a last-10 sessions list with dates and first prompts, today / this week / all-time totals, JSON and CSV export.
3. **Resume** the session just finished, or the agent's last session in this folder, from the Next menu.
4. **Trustworthy numbers.** Cost summed per turn at that turn's model; partial cost with a marker instead of a blank column; turn-weighted averages; live turn count unaffected by subagent transcripts; cache-write priced per provider; "turn time" wording; a one-line caption explaining the estimate.
5. **One number language.** Durations as `30s` / `14m22s` / `1h04m` everywhere; `~$0.00` vs `no price` on the bar; the table's token columns split; display names for models; a width-aware session block; truncation that drops the project name first; a 40-column bar.
6. **Use the data.** Context-window fullness on the bar, per-turn cost flash, reasoning share, budget colouring with a bell, a bell on long turns.
7. **Smoother flow.** Cached agent detection with a spinner, indexing progress, install hints, pruned recents, new-project confirmation, launch straight after login, SIGINT ignored only while an agent is attached, a config file.

## Non-goals

- Inventing OpenAI prices. `gpt-6-astra` stays `null` until the user sets a price; the hub offers "Add a price" as a menu action that writes the override file.
- A true two-column side-by-side render. "Run this project in the other agent now" is offered after a session and the sessions list shows both runs adjacent; the comparison stays the per-agent table. *(my call)*
- Per-API-response throughput. Turn time stays the denominator for tok/s; it is relabelled, not redefined. *(my call)*
- Hub hotkeys while an agent runs, sparklines, Windows.

## Definitions (changes to v1)

- **Turn time** (was "latency") = wall time from human prompt to final answer, including tool runs and any permission prompts the user had to answer. Labelled `turn` on the bar and `avg turn` in tables.
- **Session cost** = Σ over turns of `costUsd(turn.model ?? session model, turn.usage)`. A turn with no model uses the session's most frequent model. **Partial cost**: when some files or turns have no price, the figure shown is the priced subset with a `+` suffix (`~$1.84+`) and the footnote names the unpriced models. A row is `no price` only when nothing is priced.
- **Average turn time / tok/s** across sessions = turn-weighted (Σ time ÷ Σ turns with time).
- **Live session** = all files the launch touched; **turns** come from non-subagent files only, **tokens and cost** from all files.
- **Context used** = last completed turn's `input + cacheRead + cacheWrite` tokens; **context %** = that ÷ the model's context window when known (Claude from `pricing.json` `contextWindow`; Codex from `model_context_window` in its `token_count` events).
- **Reasoning share** = `reasoning ÷ output` for the session.
- **Duration format** everywhere: `<60s` → `12s`; `<1h` → `14m22s`; else `1h04m`. Turn time keeps one decimal under 60 s: `6.7s`.
- **Cache-write price fallback**: `cacheWrite: null` → 1.25 × input for `claude-*` keys, 0 for every other key (OpenAI does not bill cache writes). Cache-read fallback stays 0.1 × input.

## Command line

```
supercoder                      project menu; "This folder" first when cwd is a git repo or a recent project
supercoder .                    agent menu for cwd (any dir path works; ~ expands)
supercoder <dir> codex          launch Codex in <dir>;  supercoder claude  = Claude in cwd
supercoder [dir] -- --model opus   everything after -- is passed to the agent
supercoder --history [dir]      print the history block (table, last 10, windows) and exit
supercoder --history --json     the SessionRecord[] for the folder as JSON
supercoder --export csv|json [dir]   session records to stdout (csv columns below)
supercoder --help | --version
```
Agent names and dirs are positional in either order; an unknown positional that is not a dir is an error with the help text. Interactive menus still appear for whatever the arguments did not decide.

CSV columns: `agent,model,startedAt,endedAt,turns,input,cacheRead,cacheWrite,output,reasoning,estCostUsd,avgTurnMs,file,firstPrompt`.

## Config file `~/.config/supercoder/config.json`

```json
{
  "defaultParent": "~/Projects",
  "extraArgs": { "claude": [], "codex": [] },
  "budgetUsd": null,
  "bell": true,
  "longTurnSeconds": 30,
  "barStyle": "inverse",
  "ascii": false,
  "detectTimeoutMs": 5000
}
```
All keys optional; unknown keys ignored; a malformed file prints one warning and uses defaults. `barStyle` is `inverse` or `dim`. `ascii: true` replaces `⏱ │ ● ○ ✗ ❯ ·` with ASCII.

## Screens

Project menu (cwd is a git repo):
```
? What are we working on?
❯ This folder  supercoder  ~/Projects/Claude Projects/supercoder
  ── recent ──
  sc-e2e  ~/Projects/sc-e2e
  biller  ~/Projects/Claude Projects/biller   (missing)
  ──
  Existing project
  New project
  Quit
```
Agent menu, folder with history:
```
 sc-e2e — every session logged here · today ~$0.71 · 7 days ~$0.71 · all ~$0.71
  agent   model        sess   in       out     cache     est.$    avg turn   tok/s
  claude  Fable 5.1       2   68       219     230.4k    ~$0.71   6.4s       17
  codex   gpt-6-astra     3   66.5k    170     40.3k     no price 4.3s       9
  — no price for gpt-6-astra · "Add a price" below writes ~/.config/supercoder/pricing.json
  est.$ is API-equivalent at list price (as of 2026-11-07); on a subscription it is a comparison figure, not a bill

? sc-e2e — pick an agent
❯ Claude Code  2.1.319   ● logged in
  Codex CLI    0.166.0   ● logged in
  ──
  Show history (last 10 sessions)
  Add a price for gpt-6-astra
  Change project
  Quit
```
Bar (120 cols), mid-session, priced, budget $5:
```
 claude · Fable 5.1 │ ctx 115k 12% │ in 34  out 110  cache 115.2k │ ~$0.33 +$0.12 │ turn 6.7s · 17 tok/s │ up 26s
```
Bar, unpriced: `… │ no price │ …`. Bar, zero usage, priced: `~$0.00`. Over budget: the cost segment is red and the bell rings once. Truncation order when too narrow: `up` → `project` (already dropped from the bar; the agents print it) → `tok/s` → `ctx` → `cache`. Below 60 cols a short form `claude 34/110 ~$0.33` is shown down to 40 cols; below 40 nothing.

Session block (two rows, width-aware):
```
 Session  claude · Fable 5.1 · 30s · 1 turn (41% thinking)
          in 34 · out 110 · cache 115.2k · ~$0.33 · avg turn 6.7s · 17 tok/s · id 04c62678
```
Next menu: `Resume this Claude Code session` · `Run Claude Code again` · `Run this project in Codex CLI now` · `Switch agent` · `Show history` · `Change project` · `Quit`.

Last 10 sessions (from "Show history" or `--history`):
```
  when            agent   model        turns   tokens   est.$    first prompt
  today 19:34     claude  Fable 5.1        1   115.3k   ~$0.33   Run the shell command echo e2e-ok and then…
  today 19:30     codex   gpt-6-astra      1    44.2k   no price Run the shell command echo e2e-ok and then…
```

## Full page (added 2026-11-08, user request)

The hub owns the whole terminal, like the agents do. On interactive start it switches to the alternate screen; every hub screen (project menu, agent menu with the history block, "Show history", add-a-price, session summary with the Next menu) is drawn as a fresh page with a two-line header — ` supercoder <version>` on the left, the project path on the right, a full-width rule — and the content below. The agent runs inside that page with the meter on the last row; when it exits the hub redraws the summary page over it, so the agent's final screen no longer lingers. On quit (or a prompt Ctrl-C, or an error) the hub leaves the alternate screen, restoring the shell exactly as it was, and prints a final history block (or session block + history) to the normal screen so the numbers remain in the scrollback. `--history`, `--export`, `--help` and `--version` never enter the alternate screen.

## Behaviour changes

- **Agent detection** runs once per hub run (and again after a login), with `checking agents…` while it waits; `detectTimeoutMs` bounds each command.
- **Indexing** prints `indexing history… N files` and yields to the event loop between files so the message paints; the agent menu waits for it (it is fast) and shows the table.
- **Login** → on success, the chosen agent launches immediately.
- **Resume**: Claude `claude --resume <sessionId>` where sessionId = basename of the primary transcript the launch touched (or the newest in the folder); Codex `codex resume <id>` where id = `session_meta.payload.id` of the touched rollout. Adapter contract gains `resumeArgs(file): string[] | null` and `sessionId(firstLine): string | null`.
- **First prompt**: adapters emit `prompt` on the turn-opening event (Claude: the human user line's text; Codex: `event_msg` `user_message` text or the first `response_item` user `input_text`), truncated to 80 chars; records keep `firstPrompt`.
- **Claude `accept`** compares the first user/assistant line's `cwd` with the project when present (slug collisions).
- **SIGINT** is ignored only while a pty child is attached; default handling otherwise.
- **Recents** that no longer exist are shown dimmed with `(missing)` once, then pruned on the next write.
- **New project** prints `Created <dir> (git initialised)`.
- **Install hints** under a missing agent: `npm i -g @anthropic-ai/claude-code` / `npm i -g @openai/codex`; when neither is installed the menu says so above the rows.
- **Bell**: once when cost crosses `budgetUsd`; once when a turn longer than `longTurnSeconds` completes (`bell: true`).
- **Pricing staleness**: `pricing.json` carries `_asOf`; the caption prints it and adds `(check prices)` when older than 60 days.

## Decisions (my calls)

1. Per-API-response throughput is out; `turn` relabel only.
2. Side by side is a flow (run in the other agent now) plus the adjacent sessions list, not a two-column render.
3. `contextWindow` values bundled for Claude models: 1,000,000 for every `claude-*-5*` and `claude-opus-4-*`/`claude-sonnet-4-6`, 200,000 for `claude-haiku-4-5`; Codex learns its window from the log.
4. `ctx %` uses the last completed turn, not a live estimate mid-turn.
5. Config lives in `config.json`; no CLI flags for config values beyond `--ascii`.
6. The project name leaves the bar entirely (both agents already print the folder); the hub's own screens carry it.

## Open risks

- Codex `resume <id>` UX may prompt or differ by version; verified against 0.166.0 only.
- `user_message` event shape for Codex first prompts is inferred from logs on this machine.
- Display names are a bundled map; unknown models fall back to the raw id.

## Verification

Automated: `npm test` → 20 files, 177 tests green (bar formatting and truncation, pricing metadata and provider fallbacks, per-turn cost and multi-file aggregation, adapter prompts/ids/resume, per-model history rows and windows, CSV export, config, renderers, CLI args, meter decisions, menu builders, runner integration under a real pty); `npm run typecheck` clean; `npm run build`.

End to end (2026-11-08, this Mac, built CLI driven inside an outer pty by the headless-xterm harness; both agents logged in; project `~/Projects/sc-e2e`):

| # | Check | Result |
|---|---|---|
| 1 | `--help`, `--version` (0.2.0), `--history <dir>`, `--history --json`, `--export csv`, `supercoder nonsense` → help + exit 2 | PASS |
| 2 | `supercoder ~/Projects/sc-e2e` → history block (windows line, per-model rows, split tokens, display names, caption) then the agent menu, no project menu | PASS |
| 3 | `supercoder` run from inside `sc-e2e` → project menu with **This folder  sc-e2e** first, recents below, real separators | PASS |
| 4 | Claude session: bar `claude · Fable 5.1 │ ctx 57.5k 6% │ in 2  out 96  cache 57.5k │ ~$0.31 +$0.31 │ turn 3.5s · 28 tok/s │ up 23s`; `+$` flash stays while the turn produces answers and disappears once it has been quiet; two-row session block with `id`; Next menu starts with **Resume this Claude Code session**; Resume reopens the same conversation (earlier prompt and `e2e-ok` visible); after that resumed session the block still has the id and Resume is offered again; a second resume works; quit | PASS |
| 5 | Codex session: bar `codex · GPT-6 Astra │ ctx 44.1k 17% │ in 335  out 56  cache 43.8k │ no price │ turn 6.1s · 9 tok/s │ up 25s` — context window taken from the log (258,400), `no price` for the unpriced model, no cost flash by design; session block with `id`; **Resume this Codex CLI session** reopens the rollout (`codex resume <id>`, earlier prompt visible); after an idle resumed session the id and Resume are still offered | PASS |
| 6 | Agent menu → **Add a price for gpt-6-astra** → prompts → override written → history re-rendered with `~$` on the Codex row (the harness deletes the made-up price afterwards) | PASS |
| 7 | 50-column terminal → short bar ` claude 2/98 ~$0.31` | PASS |
| 8 | Login flow | not exercised (would log the user out); covered by unit tests of `loginCommand`, `meter:false`, and the menu builders |

Observed: both agents still show first-run dialogs in fresh folders (Claude trust; Codex update + "Trust and continue"); Codex emits its usage record a moment before `task_complete`, so for a second the bar shows tokens with `turn —`.

Changes made as a result of the final code review (all test-first; suite 185/185): live and session cost now price every file's turns, subagent transcripts included; the long-turn bell is keyed on completed turns and waits for the agent to go quiet, so the next prompt cannot re-ring it; the `+$` flash tracks the newest answer of the current turn rather than its first API call; a corrupt `pricing.json` override prints a warning like a corrupt config; prompt-only turns (typed, then exited) no longer mark a row partial; the session id and resume arguments are read from the transcript's first line on disk, so resume-after-resume works; the agent menu offers **Resume last <agent> session** from the folder's history; and an idle resumed session keeps the previous session's resume details.
