# supercoder v2 (product pass) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the v1 meter into a daily hub: arguments and a one-keystroke fast path, history without launching, resume, trustworthy per-turn pricing, one number language, context fullness, budgets, and a config file.

**Architecture:** Pure modules first (formatting, pricing, metrics), then adapters and the index, then renderers and a CLI argument parser, then the session runtime and hub flow, then `cli.ts` wiring and an end-to-end pass with the existing headless-xterm harness. Every behaviour the spec pins has a unit test; interactive menus are driven through small pure "choices" builders that are tested.

**Tech Stack:** unchanged from v1 (Node 24, TypeScript, node-pty, @inquirer/prompts incl. `search`/`Separator`, chalk, vitest). `node:util` `parseArgs` for the CLI.

**Spec:** `docs/superpowers/specs/2026-11-08-supercoder-v2-product-pass-design.md` (v1 spec remains the base: `docs/superpowers/specs/2026-11-07-supercoder-design.md`).

## Global Constraints

- All v1 constraints hold (read-only toward agent logs; state under `~/.config/supercoder/`; parsers never throw).
- Duration format everywhere: `<60s` → `12s` (turn times keep one decimal: `6.7s`); `<1h` → `14m22s`; else `1h04m`.
- Cost rendering: `~$1.84`; partial `~$1.84+`; unpriced `no price`; zero usage while priced `~$0.00`.
- Cache-write fallback: 1.25 × input for keys starting `claude-`, otherwise 0.
- Bar: hidden below 40 cols; short form 40–59; full form ≥ 60. Project name is not on the bar.
- Config defaults exactly as in the spec; unknown keys ignored; malformed file → one warning, defaults.
- Commit after every task; conventional commits.

## Review Focus

1. A session that switches model mid-way (Opus → Haiku) → cost is Σ per turn at each turn's model, never whole-session at the last model. *(Task 3)*
2. One unpriced file among priced ones → row shows `~$x+` with a footnote naming the model, never a blank column. *(Task 5)*
3. A Claude launch that spawns subagents → live turn count equals human prompts; tokens include the subagents. *(Task 3, Task 9)*
4. `supercoder` run from a folder that is not a git repo and not recent → project menu without a "This folder" row, no crash; `supercoder nonsense` → help text, exit 2. *(Task 8, Task 10)*
5. A corrupt `config.json` or `pricing.json` override → one warning line, defaults applied, hub still starts. *(Task 2, Task 6)*

---

### Task 1: Number language and the new bar

**Files:**
- Modify: `src/pty/statusLine.ts`, `test/pty/statusLine.test.ts`

**Interfaces:**
```ts
export function fmtDuration(ms: number): string            // 12_000→"12s"; 862_000→"14m22s"; 3_840_000→"1h04m"; 0→"0s"
export function fmtTurn(ms: number | null): string          // null→"—"; 6_700→"6.7s"; 59_950→"60.0s"; 75_000→"1m15s"
export function fmtCost(usd: number | null, opts?: { partial?: boolean }): string  // null→"no price"; 0→"~$0.00"; 1.843→"~$1.84"; partial→"~$1.84+"
export function fmtPct(n: number | null): string            // null→""; 0.123→"12%"; 0.9949→"99%"
export interface Glyphs { clock: string; sep: string; dot: string; on: string; off: string; bad: string; pointer: string }
export function glyphs(ascii: boolean): Glyphs               // ascii → { clock:'t', sep:'|', dot:'.', on:'*', off:'o', bad:'x', pointer:'>' }
export interface MeterState {
  agent: string; model: string | null; modelName: string | null;      // modelName = display name, falls back to model
  elapsedMs: number; totals: TokenUsage;
  estCostUsd: number | null; priced: boolean;                        // priced=false → "no price"
  lastTurnCostUsd: number | null; showDelta: boolean;                // "+$0.12" shown while showDelta
  lastTurnMs: number | null; lastTokPerSec: number | null;
  contextTokens: number | null; contextWindow: number | null;        // "ctx 115k 12%" (pct only with a window)
  overBudget: boolean; style: 'inverse' | 'dim'; ascii: boolean;
}
export function formatStatusLine(s: MeterState, cols: number): string
```
Full layout (segments, ` │ ` joined, leading space, padded to `cols`): `agent · modelName` · `ctx 115k 12%` · `in X  out Y  cache Z` · `~$0.33 +$0.12` · `turn 6.7s · 17 tok/s` · `up 26s`. Drop order when too wide: `up`, then ` · N tok/s`, then `ctx`, then `cache`. Short form (40 ≤ cols < 60): ` claude 34/110 ~$0.33` (agent, in/out, cost) padded to cols. `cols < 40` → `''`. `overBudget` wraps the cost segment in `\x1b[31m…\x1b[39m` (red) in both styles; `style:'dim'` wraps the whole line in `\x1b[2m…\x1b[22m` instead of inverse (`\x1b[7m`), which the runner applies — `formatStatusLine` returns plain text plus the red/plain cost; the runner picks inverse/dim. Tests strip ANSI.

- [ ] **Step 1: Rewrite the tests** for every example above, plus: `'keeps every segment at 120 cols'`, `'drops up then tok/s then ctx then cache'` (assert each width boundary with the fixture), `'short form between 40 and 59'`, `'empty below 40'`, `'never wider than cols for 40..160'`, `'no price when unpriced, ~$0.00 when priced with zero usage'`, `'ctx shows tokens only when the window is unknown'`, `'ascii glyphs replace unicode'`.
- [ ] **Step 2: Run** `npx vitest run test/pty/statusLine.test.ts` → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. `npm run typecheck` will fail elsewhere (old `MeterState` fields) — fix `src/session.ts` minimally so it compiles (map old fields; Task 9 rewrites it).
- [ ] **Step 5: Commit** `feat(bar): one number language, ctx/delta/up segments, short form`

---

### Task 2: Pricing metadata, provider-aware fallbacks, overrides

**Files:**
- Modify: `pricing.json`, `src/metrics/pricing.ts`, `test/metrics/pricing.test.ts`

**Interfaces:**
```ts
export interface ModelPrice { input; output; cacheRead; cacheWrite; name?: string; contextWindow?: number }   // all number|null as before
export interface PricingInfo { table: PricingTable; asOf: string | null }   // asOf = pricing.json "_asOf" (ISO date)
export function loadPricingInfo(userOverridePath?: string): PricingInfo
export function loadPricing(userOverridePath?: string): PricingTable       // unchanged, = loadPricingInfo().table
export function displayName(table: PricingTable, model: string | null): string | null   // entry.name ?? model
export function contextWindowFor(table: PricingTable, model: string | null): number | null
export function isStale(asOf: string | null, now: Date, days = 60): boolean
export function writePriceOverride(path: string, model: string, price: ModelPrice): void   // merge into the override file (create dirs)
```
`pricing.json` gains `"_asOf": "2026-11-07"`, per-entry `name` (`claude-fable-5-1` → "Fable 5.1", `claude-opus-5-5` → "Opus 5.5", … `gpt-6-astra` → "GPT-6 Astra") and `contextWindow` (1_000_000 for every claude-5*/opus-4*/sonnet-4-6, 200_000 for haiku-4-5, none for gpt). `costUsd`: cacheWrite fallback = `key.startsWith('claude-') ? 1.25*input : 0` (needs the matched key → refactor `findPrice` to also expose `findPriceKey`).

- [ ] **Step 1: Write failing tests**: `_asOf` loads; `name`/`contextWindow` load and `displayName`/`contextWindowFor` fall back; `isStale` at 59/61 days; cache-write fallback 1.25× for claude and 0 for an override `gpt-6-astra` (`1.25+0.125+0+10` for one-of-each); `writePriceOverride` creates the file, merges with existing keys, and `loadPricing` then prices the model; a corrupt override is ignored (existing test) and `loadPricingInfo` still returns `asOf`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat(pricing): names, context windows, as-of date, provider-aware cache-write fallback, override writer`

---

### Task 3: Metrics — per-turn cost, prompts, context, live multi-file aggregation

**Files:**
- Modify: `src/metrics/types.ts`, `src/metrics/aggregate.ts`, `test/metrics/aggregate.test.ts`
- Create: `src/metrics/cost.ts`, `test/metrics/cost.test.ts`

**Interfaces:**
```ts
// types.ts additions
export interface TurnEvent { …; prompt?: string; contextWindow?: number }
export interface Turn { …; prompt?: string; contextWindow?: number }
export interface SessionMetrics { …; firstPrompt: string | null; lastContextTokens: number | null; lastContextWindow: number | null;
  turnsWithTime: number; sumTurnMs: number; reasoningShare: number | null /* reasoning/output, null when output 0 */ }
// aggregate.ts
export function contextTokens(t: Turn): number      // input + cacheRead + cacheWrite
export class Aggregator { …; metrics(): SessionMetrics }   // prompt first-wins; contextWindow last-wins; lastContext* from the latest turn with usage
export class MultiAggregator {                       // one Aggregator per file; primary vs subagent
  forFile(file: string, isSubagent: boolean): Aggregator
  metrics(): SessionMetrics                          // turns/firstPrompt/turn stats from primary files only; totals (and reasoningShare) from all
  files(): string[]
}
// cost.ts
export interface CostResult { usd: number | null; partial: boolean }   // usd null only when nothing could be priced
export function sessionCost(table: PricingTable, m: SessionMetrics): CostResult   // Σ per turn at turn.model ?? m.model
export function turnCost(table: PricingTable, t: Turn, fallbackModel: string | null): number | null
```

- [ ] **Step 1: Write failing tests**: per-turn cost with a model switch (2 turns opus-5-5 then haiku-5-5: expected Σ, not whole at haiku); partial when one turn's model is unpriced (`usd` = priced part, `partial: true`); all unpriced → `{usd:null, partial:false}`; `MultiAggregator`: primary file 2 turns + subagent file 3 "turns" → `turnCount 2`, totals include subagent tokens, `firstPrompt` from the primary; `lastContextTokens`/`lastContextWindow`; `reasoningShare`; `turnsWithTime`/`sumTurnMs`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat(metrics): per-turn cost, prompts, context tokens, multi-file aggregation`

---

### Task 4: Adapters — prompts, context window, session ids, resume, cwd check, extra args

**Files:**
- Modify: `src/agents/types.ts`, `src/agents/claude.ts`, `src/agents/codex.ts`, `test/agents/claude.test.ts`, `test/agents/codex.test.ts`, `test/agents/lifecycle.test.ts`, fixtures as needed

**Interfaces:**
```ts
export interface AgentAdapter { …;
  launch(projectDir: string, extraArgs?: string[]): LaunchSpec;        // extraArgs appended to args
  resumeArgs(file: string, firstLine: string): string[] | null;         // Claude: ['--resume', basename(file,'.jsonl')] for a primary transcript (not under /subagents/); Codex: ['resume', session_meta.payload.id]
  sessionId(file: string, firstLine: string): string | null;            // same ids, for display
  installHint: string;                                                  // 'npm i -g @anthropic-ai/claude-code' / 'npm i -g @openai/codex'
}
```
Claude: turn-opening event carries `prompt` = leading text truncated to 80 chars (ellipsis `…` when cut); `launch().accept(file, first)` = first line's `cwd` is absent **or** `projectKey(cwd) === projectKey(projectDir)`. Codex: `response_item` `payload.role === 'user'` whose first `input_text` does not start with `<` → `{ turnId: currentTurnId, prompt }` (only the first such per turn; ignore when no turn is open); `token_count` → also `{ turnId, contextWindow: info.model_context_window }` (even when `sawUsageRecord`).

- [ ] **Step 1: Write failing tests** for each bullet (incl. `prompt` first-wins across the meta lines, the `<environment_context>` message skipped, `resumeArgs` null for a subagent file, cwd mismatch rejected, `extraArgs` appended).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat(agents): first prompt, context window, session ids, resume args, cwd check, extra args`

---

### Task 5: History — per-model rows, partial cost, windows, recent sessions, export

**Files:**
- Modify: `src/store/index.ts`, `test/store/index.test.ts`
- Create: `src/store/export.ts`, `test/store/export.test.ts`

**Interfaces:**
```ts
export interface SessionRecord { …; sessionId: string | null; firstPrompt: string | null; estCostUsd: number | null; costPartial: boolean;
  turnsWithTime: number; sumTurnMs: number }                           // avgLatencyMs/avgTokPerSec stay for compatibility
export interface AgentTotals { agent; model: string | null; sessions; totals; estCostUsd: number | null; costPartial: boolean;
  avgTurnMs: number | null /* Σ sumTurnMs ÷ Σ turnsWithTime */; avgTokPerSec: number | null /* Σ output ÷ Σ turn seconds */ }
class SessionIndex { …;
  totalsByAgent(dir): AgentTotals[]                 // one row per (agent, model) — model null rows last; order: adapters order then by cost desc
  windows(dir, now: Date): { today: CostResult; week: CostResult; all: CostResult }   // by startedAt local day / last 7×24h
  recentSessions(dir, n = 10): SessionRecord[]      // primary, turnCount>0, newest first
  lastSessionFile(dir, agent): string | null        // newest primary record's file for resume
}
// export.ts
export function toCsv(records: SessionRecord[]): string   // header exactly as spec; RFC-4180 quoting for firstPrompt
```
Cache version → 3 (records gained fields).

- [ ] **Step 1: Write failing tests**: per-model rows (two Claude models → two rows); partial cost row; turn-weighted `avgTurnMs`; `windows` with records dated today / 3 days ago / 30 days ago; `recentSessions` excludes subagent and empty files and is newest first; `lastSessionFile`; `toCsv` header + quoting; v2 cache discarded on load.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat(history): per-model rows, partial cost, time windows, recent sessions, csv export`

---

### Task 6: Config file

**Files:**
- Create: `src/config.ts` additions (`loadConfig`), `test/config.test.ts` additions

**Interfaces:**
```ts
export interface Config { defaultParent: string; extraArgs: Record<AgentId, string[]>; budgetUsd: number | null; bell: boolean;
  longTurnSeconds: number; barStyle: 'inverse' | 'dim'; ascii: boolean; detectTimeoutMs: number }
export function defaultConfig(): Config
export function loadConfig(path?: string): { config: Config; warning: string | null }   // path default paths().config
```
`paths()` gains `config`. `~` in `defaultParent` is expanded on read.

- [ ] **Step 1: Write failing tests**: missing file → defaults, no warning; partial file merges; wrong types fall back per key; malformed JSON → defaults + warning naming the file; `~` expanded.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat(config): ~/.config/supercoder/config.json`

---

### Task 7: Renderers

**Files:**
- Modify: `src/hub/summary.ts`, `test/hub/summary.test.ts`

**Interfaces:**
```ts
export interface RenderOpts { ascii: boolean; cols: number; pricing: PricingTable; asOf: string | null; now: Date }
export function renderSessionBlock(agent: string, m: SessionMetrics, elapsedMs: number, cost: CostResult, sessionId: string | null, o: RenderOpts): string  // two rows per spec; "(41% thinking)" only when reasoningShare ≥ 0.01; wraps to a third row rather than exceeding cols
export function renderComparison(rows: AgentTotals[], unpriced: string[], o: RenderOpts): string   // header: agent model sess in out cache est.$ "avg turn" tok/s; display names; "no price"/"~$x+"; footnotes; caption line with asOf and "(check prices)" when stale
export function renderWindows(w: { today: CostResult; week: CostResult; all: CostResult }, o: RenderOpts): string   // " today ~$0.71 · 7 days ~$0.71 · all ~$0.71"
export function renderSessions(records: SessionRecord[], o: RenderOpts): string   // when/agent/model/turns/tokens/est.$/first prompt; "when" = "today 19:34" | "yesterday 08:02" | "Nov 3 14:10"; prompt truncated to fit cols
```

- [ ] **Step 1: Write failing tests** with chalk stripped: session block two rows at 100 cols and no row wider than cols at 80; thinking % shown/hidden; table columns split and aligned; `no price` and `~$1.84+`; caption with as-of and stale marker; windows line; sessions list "when" formatting for the three cases and prompt truncation; empty states (`no sessions yet`).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat(hub): new comparison table, windows line, sessions list, width-aware session block`

---

### Task 8: CLI argument parser

**Files:**
- Create: `src/cliArgs.ts`, `test/cliArgs.test.ts`

**Interfaces:**
```ts
export interface CliArgs { dir: string | null; agent: AgentId | null; agentArgs: string[]; history: boolean; json: boolean;
  export: 'csv' | 'json' | null; help: boolean; version: boolean; ascii: boolean }
export function parseCli(argv: string[], isDir: (p: string) => boolean): { ok: true; args: CliArgs } | { ok: false; error: string }
export function helpText(version: string): string
```
Positionals: `claude`/`codex` → agent; anything else that `isDir()` (after `~` expansion) → dir; otherwise error `unknown argument "x"`. Everything after `--` → `agentArgs`. Flags: `--history`, `--json`, `--export <csv|json>`, `--help/-h`, `--version/-v`, `--ascii`, `--agent <a>`.

- [ ] **Step 1: Write failing tests** for each line of the spec's command table, both positional orders, `--` passthrough, bad agent name, bad export format, unknown positional, `~` expansion.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** with `node:util` `parseArgs` (`allowPositionals`, `strict`). **Step 4: Run** → PASS. **Step 5: Commit** `feat(cli): argument parsing and help`

---

### Task 9: Session runtime — meter state, flash, budget, bells, SIGINT scope

**Files:**
- Modify: `src/session.ts`, `src/pty/runner.ts`
- Create: `src/meter.ts`, `test/meter.test.ts`

**Interfaces:**
```ts
// meter.ts (pure)
export interface MeterInputs { agent: AgentId; metrics: SessionMetrics; pricing: PricingTable; config: Config; elapsedMs: number; now: number;
  lastTurnCompletedAt: number | null /* ms epoch when turnCount last increased */; budgetAlerted: boolean; longTurnAlertedFor: number /* turnCount */ }
export interface MeterDecision { state: MeterState; ringBell: boolean; budgetAlerted: boolean; longTurnAlertedFor: number }
export function decideMeter(i: MeterInputs): MeterDecision
// showDelta = now - lastTurnCompletedAt < 5000; overBudget = budgetUsd !== null && cost >= budgetUsd; ringBell when crossing budget the first time,
// or when the latest completed turn's time ≥ longTurnSeconds*1000 and it hasn't been alerted (config.bell)
// runner.ts
export interface RunOptions { …; style: 'inverse' | 'dim' }
export function runInPty(opts): RunHandle   // installs its own SIGINT no-op while the child is attached and removes it on exit; writes '\x07' via handle.bell()
export interface RunHandle { setMeter(line: string): void; bell(): void; exited: Promise<{ exitCode: number }> }
// session.ts
export async function runAgentSession(adapter, projectDir, pricing, config, extraArgs): Promise<SessionResult & { sessionId: string | null; resumeArgs: string[] | null; primaryFile: string | null }>
```

- [ ] **Step 1: Write failing tests** for `decideMeter`: delta visible for 5 s then hidden; budget crossing rings once; long turn rings once per turn; `bell:false` never rings; `priced` false when unpriced; ctx fields; style/ascii pass-through.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** meter.ts, then wire session.ts (MultiAggregator, per-file subagent detection by path, resume/sessionId from the primary file's first line) and runner.ts (style, bell, scoped SIGINT; remove the process-wide SIGINT no-op from cli.ts in Task 11). Re-run `test/pty/runner.int.test.ts`. **Step 4: Run** → PASS. **Step 5: Commit** `feat(session): meter decisions, cost flash, budget and long-turn bells, scoped SIGINT`

---

### Task 10: Hub flow — menus as pure choice builders + interactive glue

**Files:**
- Modify: `src/hub/projectPicker.ts`, `src/hub/agentPicker.ts`
- Create: `src/hub/menus.ts`, `test/hub/menus.test.ts`, `src/hub/detect.ts`

**Interfaces:**
```ts
// menus.ts (pure; values are strings the glue switches on)
export function projectMenuChoices(i: { cwd: string; cwdIsProject: boolean; recent: { dir: string; exists: boolean }[]; ascii: boolean }): MenuItem[]
//   "This folder  <name>  <dir>" first when cwdIsProject; recents (missing ones dimmed "(missing)", disabled); Existing; New; Quit
export function agentMenuChoices(i: { states: AgentState[]; unpriced: string[]; hasHistory: boolean; ascii: boolean }): { items: MenuItem[]; banner: string | null }
//   agents (disabled + installHint description when missing); separator; "Show history (last 10 sessions)" when hasHistory; "Add a price for <m>" per unpriced; Change project; Quit; banner "neither agent is installed" when none
export function nextMenuChoices(i: { agent: AgentState; other: AgentState | null; canResume: boolean; hasHistory: boolean }): MenuItem[]
//   Resume this <agent> session (when canResume); Run <agent> again; Run this project in <other> now (when other installed); Switch agent; Show history; Change project; Quit
export type MenuItem = { kind: 'item'; name: string; value: string; description?: string; disabled?: boolean } | { kind: 'sep'; label?: string }
export function pruneRecent(path: string, recent: string[], exists: (d: string) => boolean): string[]
// detect.ts
export class AgentDetector { constructor(adapters, exec, timeoutMs); states(force?: boolean): Promise<AgentState[]> }   // cached; `force` after login
```
Glue: `pickProject` prints `Created <dir> (git initialised)` after creating; `pickAgent` renders `banner` then the select; a spinner line `checking agents…` while `states()` is pending the first time; `addPriceFlow(model)` asks input/output/cacheRead/cacheWrite (blank = null) and calls `writePriceOverride`.

- [ ] **Step 1: Write failing tests** for the three choice builders (each row of the spec's screens; disabled missing recents; install hint; banner; canResume toggling; other agent missing) and `pruneRecent`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat(hub): menu builders, cached detection, add-a-price, pruned recents`

---

### Task 11: Wire `cli.ts`, non-interactive modes, end-to-end

**Files:**
- Modify: `src/cli.ts`, `README.md`, spec "Verification"

- [ ] **Step 1: Implement** the flows: `parseCli` → help/version/export/history (non-interactive, exit 0) → interactive: dir from args or project menu (with This-folder) → `index.refresh` with `indexing history… N files` → history block above agent menu → agent from args or menu (Show history / Add a price / login→launch) → `runAgentSession` with `config.extraArgs[agent]` + `agentArgs` → session block → Next menu (Resume / again / other agent / Switch / history / project / Quit). Remove the process-wide SIGINT handler. `npm run typecheck`, `npm test` green, `npm run build`.
- [ ] **Step 2: E2E with the harness** (extend `.superpowers/e2e/e2e.ts`; record in the spec's Verification):
  1. `supercoder --help` / `--version` / `--history ~/Projects/sc-e2e` / `--history --json` / `--export csv` print and exit 0.
  2. `supercoder ~/Projects/sc-e2e` → history block + agent menu directly (no project menu).
  3. `supercoder` from `~/Projects/sc-e2e` → project menu with "This folder" first.
  4. Claude session: bar shows `ctx …%`, `+$…` flash right after the reply, `turn 6.7s`, `up 26s`; session block two rows with id; Next menu has Resume; choose Resume → Claude opens the same session (its header shows the resumed conversation); exit.
  5. Codex session: `ctx 44k 17%` (window from the log), `no price`; "Add a price for gpt-6-astra" writes the override; re-open → `~$` appears.
  6. Narrow terminal (50 cols): short bar form.
- [ ] **Step 3: README** — arguments, config file, what each number means (turn time caveat), add-a-price.
- [ ] **Step 4: Commit** `feat: v2 product pass — arguments, history, resume, trustworthy numbers`
