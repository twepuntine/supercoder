# supercoder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A TypeScript terminal hub that launches Codex CLI or Claude Code inside a chosen project with a live bottom-row meter (tokens, est. cost, latency, tok/s) fed from the agents' own session logs, and shows per-agent history for the project when the agent exits.

**Architecture:** `cli.ts` runs a wizard loop (project → agent → run → summary). The agent runs inside a `node-pty` child one row shorter than the terminal; a scroll region keeps the last row for the meter. While it runs, `followDir` tails the agent's log directory, the agent adapter turns JSONL lines into partial `TurnEvent`s, an `Aggregator` merges them by `turnId`, and `formatStatusLine` paints the result. `SessionIndex` scans the same log trees (cached by size+mtime) for the history table.

**Tech Stack:** Node 24, TypeScript (strict, ESM, NodeNext), `node-pty` 1.1, `@inquirer/prompts` 8, `chalk` 5, `vitest`, `tsx`.

**Spec:** `docs/superpowers/specs/2026-11-07-supercoder-design.md` — read it first; every value below comes from it.

## Global Constraints

- Node `>=24`, ESM (`"type": "module"`), TypeScript `strict: true`, `module`/`moduleResolution` `NodeNext`, `outDir: dist`.
- Read-only toward `~/.claude` and `~/.codex`. All hub state lives under `~/.config/supercoder/` (overridable via `SUPERCODER_CONFIG_DIR` for tests).
- Agent log roots: `~/.claude/projects` and `~/.codex/sessions` (overridable via `CLAUDE_CONFIG_DIR`-style env `SUPERCODER_CLAUDE_PROJECTS_DIR` / `SUPERCODER_CODEX_SESSIONS_DIR` for tests).
- `input` = uncached input tokens for both agents. Cost in USD per 1M tokens; unknown price → `null` → rendered `—`.
- Bar hidden below 60 columns. Dollar values prefixed `~`.
- Every parser swallows malformed lines (never throws on bad JSON).
- Commit after every task; conventional-commit messages.

## Review Focus

1. A log line that is truncated or not JSON (file mid-write) → parsers return `[]`, nothing throws. *(Tests in Tasks 4, 5.)*
2. Project paths with spaces, a trailing slash, or a symlink → Claude slug and `projectKey` match what the agents write. *(Tests in Tasks 4, 10.)*
3. Codex `resume` appending to a file created before launch → the meter still counts it. *(Test in Task 6.)*
4. Terminal narrower than 60 columns, or resized mid-session → bar hides / repaints, child never corrupts. *(Tests in Tasks 7, 8.)*
5. An agent binary missing or logged out → picker shows the state and offers login; selecting it never crashes. *(Tests in Tasks 9, 10.)*

---

### Task 0: Spike — PTY wrapper with a bottom status line (throwaway)

**Files:**
- Create: `spike/package.json`, `spike/wrap.ts`, `spike/harness.ts`
- Modify: `docs/superpowers/specs/2026-11-07-supercoder-design.md` ("Spike result")

**Interfaces:**
- Produces: a decision — `scroll-region` or `headless-xterm` — recorded in the spec, which Task 8 implements.

- [ ] **Step 1: Scaffold the spike** — in `spike/`, `npm init -y`, `npm i node-pty@1.1.0 @xterm/headless@6.0.0 tsx typescript`. Nothing from `spike/` is reused.

- [ ] **Step 2: Write `spike/wrap.ts`** — `tsx spike/wrap.ts <cmd> [args...]`: puts stdin in raw mode; spawns `<cmd>` via `node-pty` with `cols = process.stdout.columns`, `rows = process.stdout.rows - 1`, `name: 'xterm-256color'`, `cwd = process.cwd()`; writes `\x1b[1;${rows-1}r`; pipes pty → stdout, swallowing `\x1b[?1049h`, `\x1b[?1049l`, `\x1b[?47h/l`, `\x1b[?1047h/l`; pipes stdin → pty; after each pty chunk (throttled 50 ms) and every second, paints `\x1b7\x1b[${rows};1H\x1b[2K SPIKE ⏱ mm:ss · chunks N \x1b8` on the last row; on `SIGWINCH` resizes the pty to `(cols, rows-1)`, re-emits the scroll region, repaints; on exit writes `\x1b[r\x1b[${rows};1H\x1b[2K`, restores stdin, exits with the child's code.

- [ ] **Step 3: Write `spike/harness.ts`** — automated check without a human: spawns `tsx spike/wrap.ts <cmd>` inside an **outer** `node-pty` (120×40) and feeds every byte into an `@xterm/headless` `Terminal(120×40)`. Sequence: wait 8 s → assert row 40 (`buffer.active.getLine(39).translateToString()`) contains `SPIKE` → type `what is 2+2? reply in one word\r` → wait 20 s → assert row 40 still contains `SPIKE` and rows 1–39 contain the word `four` or `4` → `outer.resize(100, 30)` → wait 3 s → assert row 30 contains `SPIKE` and no row contains `SPIKE` twice → send `\x03` twice → wait 3 s → assert child exited. Prints PASS/FAIL per assertion and dumps the final screen on failure.

- [ ] **Step 4: Run the harness against both agents** from a scratch dir: `mkdir -p /tmp/sc-spike && cd /tmp/sc-spike && git init -q && npx tsx /path/spike/harness.ts claude` and `... codex`. Expected: all assertions PASS for both. (Both agents are already logged in on this machine.)

- [ ] **Step 5: If an assertion fails** for either agent, add `\x1b[2J` → `\x1b[1;${rows-1}H\x1b[1J` rewriting and retry once. If it still fails, record `headless-xterm` as the decision; otherwise `scroll-region`.

- [ ] **Step 6: Record the result** under "Spike result" in the spec: decision, which assertions passed per agent, any accepted quirks observed on screen dumps. Then `rm -rf spike/`.

- [ ] **Step 7: Commit**
```bash
git add docs/superpowers/specs/2026-11-07-supercoder-design.md
git commit -m "docs: record PTY spike result"
```

---

### Task 1: Project scaffold

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `src/config.ts`, `test/config.test.ts`

**Interfaces:**
- Produces: `config.ts` exports `configDir(): string` (`$SUPERCODER_CONFIG_DIR` else `~/.config/supercoder`), `paths(): { index: string; projects: string; pricing: string }` (files inside `configDir()`), `claudeProjectsDir(): string` (`$SUPERCODER_CLAUDE_PROJECTS_DIR` else `~/.claude/projects`), `codexSessionsDir(): string` (`$SUPERCODER_CODEX_SESSIONS_DIR` else `~/.codex/sessions`).

- [ ] **Step 1: `npm init -y`; set** `"name": "supercoder"`, `"type": "module"`, `"bin": { "supercoder": "dist/cli.js" }`, `"engines": { "node": ">=24" }`, scripts `dev: tsx src/cli.ts`, `build: tsc -p tsconfig.json`, `test: vitest run`, `typecheck: tsc --noEmit -p tsconfig.json`. `npm i node-pty@1.1.0 @inquirer/prompts@8.7.5 chalk@5`; `npm i -D typescript tsx vitest @types/node`.

- [ ] **Step 2: `tsconfig.json`**: `target ES2022`, `module NodeNext`, `moduleResolution NodeNext`, `strict true`, `outDir dist`, `rootDir src`, `include ["src"]`, `resolveJsonModule true`. `vitest.config.ts` with `test: { include: ['test/**/*.test.ts'] }`. `.gitignore`: `node_modules`, `dist`.

- [ ] **Step 3: Write the failing test** `test/config.test.ts`:
```ts
it('honours SUPERCODER_CONFIG_DIR', () => {
  process.env.SUPERCODER_CONFIG_DIR = '/tmp/sc-test-cfg';
  expect(configDir()).toBe('/tmp/sc-test-cfg');
  expect(paths().index).toBe('/tmp/sc-test-cfg/index.json');
});
it('defaults under the home directory', () => {
  delete process.env.SUPERCODER_CONFIG_DIR;
  expect(configDir()).toBe(join(homedir(), '.config', 'supercoder'));
  expect(claudeProjectsDir()).toBe(join(homedir(), '.claude', 'projects'));
  expect(codexSessionsDir()).toBe(join(homedir(), '.codex', 'sessions'));
});
```
- [ ] **Step 4: Run** `npx vitest run test/config.test.ts` → FAIL (module not found).
- [ ] **Step 5: Implement `src/config.ts`** per Interfaces.
- [ ] **Step 6: Run** `npx vitest run test/config.test.ts` → PASS; `npm run typecheck` → clean.
- [ ] **Step 7: Commit**
```bash
git add -A && git commit -m "chore: scaffold TypeScript project and config paths"
```

---

### Task 2: Metrics types and aggregator

**Files:**
- Create: `src/metrics/types.ts`, `src/metrics/aggregate.ts`, `test/metrics/aggregate.test.ts`

**Interfaces:**
- Produces (`types.ts`):
```ts
export interface TokenUsage { input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number }
export interface TurnEvent { turnId: string; startedAt?: string; completedAt?: string; model?: string; usage?: Partial<TokenUsage> }
export interface Turn { turnId: string; startedAt?: string; completedAt?: string; model?: string; usage: TokenUsage }
export interface SessionMetrics {
  turns: Turn[]; turnCount: number; totals: TokenUsage; model: string | null;
  lastLatencyMs: number | null; avgLatencyMs: number | null;
  lastTokPerSec: number | null; avgTokPerSec: number | null;
}
export function emptyUsage(): TokenUsage
export function addUsage(a: TokenUsage, b: Partial<TokenUsage>): TokenUsage
```
- Produces (`aggregate.ts`):
```ts
export function latencyMs(t: Turn): number | null        // completedAt − startedAt, null if either missing or ≤ 0
export function tokPerSec(t: Turn): number | null        // output ÷ (latencyMs/1000); null if latency null or output 0
export class Aggregator {
  apply(ev: TurnEvent): void                             // startedAt first-wins, completedAt last-wins, model last-wins, usage summed
  metrics(): SessionMetrics                              // turns in first-seen order; averages over turns with latency ≠ null; last* from the latest turn with a value
}
```

- [ ] **Step 1: Write the failing tests** `test/metrics/aggregate.test.ts`:
```ts
it('merges partial events for one turn', () => {
  const a = new Aggregator();
  a.apply({ turnId: 't1', startedAt: '2026-01-01T00:00:00.000Z' });
  a.apply({ turnId: 't1', usage: { input: 100, output: 20 }, model: 'm' });
  a.apply({ turnId: 't1', usage: { output: 30, cacheRead: 5 }, completedAt: '2026-01-01T00:00:02.000Z' });
  const m = a.metrics();
  expect(m.turnCount).toBe(1);
  expect(m.totals).toEqual({ input: 100, cacheRead: 5, cacheWrite: 0, output: 50, reasoning: 0 });
  expect(m.lastLatencyMs).toBe(2000);
  expect(m.lastTokPerSec).toBe(25);
  expect(m.model).toBe('m');
});
it('startedAt is first-wins, completedAt last-wins', ...)   // apply two startedAt / two completedAt, assert kept values
it('averages ignore turns without both timestamps', ...)    // t1 complete 2s, t2 only startedAt → avgLatencyMs 2000, turnCount 2
it('tokPerSec is null for zero duration or zero output', ...)
it('empty aggregator yields zeros and nulls', ...)
```
- [ ] **Step 2: Run** `npx vitest run test/metrics` → FAIL.
- [ ] **Step 3: Implement** `types.ts` and `aggregate.ts` per Interfaces (a `Map<string, Turn>` preserves insertion order).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(metrics): turn types and aggregator`

---

### Task 3: Pricing and cost

**Files:**
- Create: `pricing.json`, `src/metrics/pricing.ts`, `test/metrics/pricing.test.ts`

**Interfaces:**
```ts
export interface ModelPrice { input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null } // USD per 1M
export type PricingTable = Record<string, ModelPrice>
export function loadPricing(userOverridePath?: string): PricingTable   // bundled pricing.json merged with override if the file exists (override keys win)
export function findPrice(table: PricingTable, model: string | null): ModelPrice | null  // longest key that is a prefix of model
export function costUsd(table: PricingTable, model: string | null, usage: TokenUsage): number | null
// null if no price or input/output null; cacheRead null → 0.1×input; cacheWrite null → 1.25×input; reasoning tokens are already inside output (not priced again)
```

- [ ] **Step 1: Write `pricing.json`** with exactly these keys and values (per 1M): `claude-fable-5-1` 10/50/0.25/12.5; `claude-opus-5-5` 4/20/0.20/5; `claude-opus-5` 5/25/0.50/6.25; `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6` 5/25/0.50/6.25; `claude-sonnet-5-5` 2/10/0.20/2.5; `claude-sonnet-5` 2/10/0.20/2.5; `claude-sonnet-4-6` 3/15/0.30/3.75; `claude-haiku-5-5` 0.10/0.50/0.01/0.125; `claude-haiku-4-5` 1/5/0.10/1.25; `gpt-6-astra` all `null`.

- [ ] **Step 2: Write the failing tests**:
```ts
it('exact match', () => expect(findPrice(t, 'claude-opus-5-5')!.input).toBe(4));
it('longest prefix wins', () => expect(findPrice(t, 'claude-opus-5-5-20260401')!.input).toBe(4)); // not claude-opus-5
it('unknown model → null', () => expect(findPrice(t, 'gemini-x')).toBeNull());
it('null model → null', ...)
it('cost sums four buckets', () => {
  const u = { input: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000, output: 1_000_000, reasoning: 0 };
  expect(costUsd(t, 'claude-opus-5-5', u)).toBeCloseTo(4 + 0.20 + 5 + 20, 6);
});
it('null input/output price → null cost', () => expect(costUsd(t, 'gpt-6-astra', u)).toBeNull());
it('override file wins', () => { /* write tmp json { "gpt-6-astra": {input:1.25,output:10,cacheRead:null,cacheWrite:null} } → costUsd(...) uses 0.125/1.5625 fallbacks for cache */ });
```
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** `feat(metrics): bundled pricing table and cost estimate`

---

### Task 4: Claude Code adapter — parser and slug

**Files:**
- Create: `src/agents/types.ts`, `src/agents/claude.ts`, `test/fixtures/claude.jsonl`, `test/agents/claude.test.ts`

**Interfaces:**
- Produces (`types.ts`):
```ts
export type AgentId = 'claude' | 'codex'
export type LoginStatus = 'logged-in' | 'logged-out' | 'unknown'
export interface DetectResult { installed: boolean; version?: string; path?: string }
export type Exec = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>
export interface LaunchSpec { cmd: string; args: string[]; env?: Record<string, string>; logDir: string; recursive: boolean; accept: (file: string, firstLine: string) => boolean }
export interface ParseContext { file: string; projectDir: string; state: Record<string, unknown> }
export interface AgentAdapter {
  id: AgentId; displayName: string;
  detect(exec: Exec): Promise<DetectResult>;
  loginStatus(exec: Exec): Promise<LoginStatus>;
  loginCommand(): { cmd: string; args: string[] };
  launch(projectDir: string): LaunchSpec;
  newContext(file: string, projectDir: string): ParseContext;
  parseLine(line: string, ctx: ParseContext): TurnEvent[];
  sessionCwd(firstLine: string): string | null;   // for the index: which project a file belongs to; null = can't tell / not a session file
}
```
- Produces (`claude.ts`): `export function claudeSlug(projectDir: string): string` (every char not `[A-Za-z0-9]` → `-`), `export const claudeAdapter: AgentAdapter`. Only `newContext`, `parseLine`, `sessionCwd`, `claudeSlug` are implemented in this task; `detect/loginStatus/loginCommand/launch` come in Task 9 (stub them to throw `not implemented`).

- [ ] **Step 1: Build the fixture** `test/fixtures/claude.jsonl` by copying ~25 lines from the newest file in `~/.claude/projects/-Users-augustineboateng-Projects-Claude-Projects-supercoder/` and anonymizing: replace every `message.content` text with `"x"`, drop `toolUseResult` bodies. Must include, in order: a `user` line (string content, `promptId` P1), an `assistant` line (`requestId` R1, usage, model), a second `assistant` line with the same R1, a `user` line with a `tool_result` block (`promptId` P1), an `assistant` line (R2, P1), a `user` line (string, `promptId` P2), an `assistant` line (R3, P2), plus one each of `api-request`, `attachment`, `system`, `last-prompt`. Record the expected sums in the test by hand (`jq`).

- [ ] **Step 2: Write the failing tests**:
```ts
it('slug matches what Claude Code writes', () =>
  expect(claudeSlug('/Users/augustineboateng/Projects/Claude Projects/supercoder')).toBe('-Users-augustineboateng-Projects-Claude-Projects-supercoder'));
it('one human prompt with tool calls is one turn', () => {
  const agg = new Aggregator(); const ctx = claudeAdapter.newContext('f', '/p');
  for (const line of fixtureLines) for (const ev of claudeAdapter.parseLine(line, ctx)) agg.apply(ev);
  const m = agg.metrics();
  expect(m.turnCount).toBe(2);
  expect(m.turns[0].startedAt).toBe('<P1 first user ts>');
  expect(m.turns[0].completedAt).toBe('<R2 assistant ts>');
  expect(m.turns[0].usage.output).toBe(<R1.output + R2.output, R1 counted once>);
  expect(m.turns[0].usage.cacheRead).toBe(<sum cache_read_input_tokens>);
  expect(m.model).toBe('claude-fable-5-1');
});
it('duplicate requestId lines do not double count', ...)
it('ignores non-message line types and malformed JSON', () => {
  expect(claudeAdapter.parseLine('{"type":"attachment"}', ctx)).toEqual([]);
  expect(claudeAdapter.parseLine('{"type":"assistant","mess', ctx)).toEqual([]);
});
it('sessionCwd reads cwd from a user or assistant line', ...)
```
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement** per spec ("Claude adapter"): `ctx.state.seenRequestIds: Set<string>`, `ctx.state.currentTurnId`. Map usage: `input ← input_tokens`, `cacheRead ← cache_read_input_tokens`, `cacheWrite ← cache_creation_input_tokens`, `output ← output_tokens`, `reasoning ← output_tokens_details?.thinking_tokens ?? 0`. A `user` line is a human prompt iff `message.content` is a string or an array with no `tool_result` block; `turnId = promptId ?? uuid`. **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** `feat(agents): Claude Code log parser`

---

### Task 5: Codex CLI adapter — parser

**Files:**
- Create: `src/agents/codex.ts`, `test/fixtures/codex.jsonl`, `test/fixtures/codex-legacy.jsonl`, `test/agents/codex.test.ts`

**Interfaces:**
- Consumes: `AgentAdapter`, `TurnEvent` (Task 4, 2).
- Produces: `export const codexAdapter: AgentAdapter` with `newContext`, `parseLine`, `sessionCwd` implemented (rest stubbed until Task 9).

- [ ] **Step 1: Build fixtures** from the newest `~/.codex/sessions/**/rollout-*.jsonl` (anonymize `payload.text`/message bodies to `"x"`). `codex.jsonl`: `session_meta` (cwd `/p`), `turn_context` (model `gpt-6-astra`, turn T1), `task_started` T1, two `token_usage_record` T1 (`usage` 1000/200 cached/50 out and 500/100/40), `token_count` event, `task_complete` T1, `task_started` T2 (no complete), one `response_item`, one `world_state`, one `compacted`. `codex-legacy.jsonl`: `session_meta`, `task_started` T1, `token_count` with `last_token_usage`, `task_complete` T1 — no `token_usage_record`.

- [ ] **Step 2: Write the failing tests**:
```ts
it('sums per-response usage and subtracts cached input', () => {
  // T1: input = (1000−200)+(500−100) = 1200; cacheRead = 300; output = 90
  expect(m.turns[0].usage).toEqual({ input: 1200, cacheRead: 300, cacheWrite: 0, output: 90, reasoning: 0 });
  expect(m.turns[0].startedAt).toBe('<task_started ts>'); expect(m.turns[0].completedAt).toBe('<task_complete ts>');
  expect(m.model).toBe('gpt-6-astra'); expect(m.turnCount).toBe(2);
});
it('token_count is ignored when token_usage_record is present', ...)   // output stays 90
it('legacy file falls back to token_count.last_token_usage', ...)      // codex-legacy.jsonl yields that usage
it('sessionCwd reads session_meta.payload.cwd; other first lines → null', ...)
it('ignores response_item/world_state/compacted and malformed lines', ...)
```
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement** per spec ("Codex adapter"); `ctx.state.sawUsageRecord: boolean`, `ctx.state.currentTurnId` (from latest `task_started`). Usage map: `input ← input_tokens − cached_input_tokens`, `cacheRead ← cached_input_tokens`, `cacheWrite ← cache_write_input_tokens`, `output ← output_tokens`, `reasoning ← reasoning_output_tokens`. **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** `feat(agents): Codex CLI log parser`

---

### Task 6: Log directory follower

**Files:**
- Create: `src/metrics/tailer.ts`, `test/metrics/tailer.test.ts`

**Interfaces:**
```ts
export interface FollowOptions { recursive: boolean; accept: (file: string, firstLine: string) => boolean; pollMs?: number /* default 1000 */ }
export interface FollowEvent { file: string; line: string }
export interface Follower { close(): void }
export function followDir(dir: string, opts: FollowOptions, onLine: (ev: FollowEvent) => void): Follower
```
Semantics: on start, record `offset = size` for every existing `*.jsonl` (only appends are reported); a file is consulted the first time it has a complete first line — `accept(file, firstLine)` is called once per file and the answer cached; rejected files are never read again; new files start at offset 0; appended bytes are split on `\n`, a trailing partial line is buffered per file; `fs.watch` (recursive on macOS) plus a `pollMs` interval scan both trigger a check; `dir` may not exist yet (poll until it does).

- [ ] **Step 1: Write the failing tests** (temp dir per test, `pollMs: 50`, `vi.waitFor`):
```ts
it('reports lines appended to a file that existed before start', ...)   // pre-write 1 line, start, append 2 → exactly those 2
it('reports a file created after start, from its first line', ...)
it('buffers a partial trailing line until the newline arrives', ...)
it('never reads a file accept() rejected, and calls accept once', ...)
it('notices a file inside a directory created after start when recursive', ...)
it('close() stops delivery', ...)
```
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS (run 3× to check for flakiness: `npx vitest run test/metrics/tailer.test.ts --repeat 3` or a loop).
- [ ] **Step 5: Commit** `feat(metrics): follow agent log directories`

---

### Task 7: Status line formatter

**Files:**
- Create: `src/pty/statusLine.ts`, `test/pty/statusLine.test.ts`

**Interfaces:**
```ts
export interface MeterState { agent: string; model: string | null; project: string; elapsedMs: number; totals: TokenUsage; estCostUsd: number | null; lastLatencyMs: number | null; lastTokPerSec: number | null }
export function fmtTokens(n: number): string      // 950 → "950"; 48_200 → "48.2k"; 1_200_000 → "1.2M"
export function fmtDuration(ms: number): string   // 862_000 → "14:22"; 3_723_000 → "1:02:03"
export function fmtCost(usd: number | null): string // null → "—"; 0.4712 → "~$0.47"; 12.5 → "~$12.50"
export function formatStatusLine(s: MeterState, cols: number): string
```
Layout (segments joined by ` │ `): `agent · model` · `project` · `⏱ elapsed` · `in X  out Y  cache Z` · `cost` · `last Ls · N tok/s`. If longer than `cols`, drop segments in this order until it fits: tok/s, then `cache`, then `⏱`, then `project`. Returns `''` when `cols < 60`. Never longer than `cols` (pad with spaces to exactly `cols`). `model` null → agent only. `lastLatencyMs` null → `last —`.

- [ ] **Step 1: Write the failing tests** for each formatter example above, plus:
```ts
it('fits 120 cols exactly and keeps every segment', ...)
it('drops tok/s first at 80 cols', ...)
it('returns empty below 60 cols', () => expect(formatStatusLine(s, 59)).toBe(''));
it('is never wider than cols', () => for (const c of [60, 70, 80, 100, 160]) expect(stripAnsi(formatStatusLine(s, c)).length).toBe(c));
```
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** (plain text; `chalk` dims separators — tests strip ANSI). **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(pty): status line formatter`

---

### Task 8: PTY runner

**Files:**
- Create: `src/pty/filter.ts`, `src/pty/runner.ts`, `test/pty/filter.test.ts`

**Interfaces:**
```ts
// filter.ts (pure)
export interface FilterState { carry: string }                       // holds a possibly-split escape sequence between chunks
export function filterChildOutput(chunk: string, st: FilterState, region: { rows: number }): string
// swallows CSI ?1049h/l, ?47h/l, ?1047h/l; rewrites CSI 2J → CSI 1;{rows}H CSI 1J; passes everything else byte-for-byte

// runner.ts
export interface RunOptions { cmd: string; args: string[]; cwd: string; env?: Record<string, string>; meter: boolean }
export interface RunHandle { setMeter(line: string): void; exited: Promise<{ exitCode: number }> }
export function runInPty(opts: RunOptions): RunHandle
```
`runInPty` implements the strategy recorded in the spec's "Spike result" (scroll-region by default — see spec "PTY runner" for the exact sequence). With `meter: false` the child gets all rows and no bar (used for login commands). `setMeter('')` clears the bar row.

- [ ] **Step 1: Write the failing tests** for `filterChildOutput`:
```ts
it('swallows alt-screen enter/exit', () => expect(f('a\x1b[?1049hb\x1b[?1049lc')).toBe('abc'));
it('rewrites full clear to region clear', () => expect(f('\x1b[2J', 23)).toBe('\x1b[1;23H\x1b[1J'));
it('passes colours and cursor moves through', () => expect(f('\x1b[31mx\x1b[0m\x1b[5;1H')).toBe(same));
it('handles a sequence split across chunks', () => { st; f('\x1b[?10', st) === ''; f('49h z', st) === ' z' });
```
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement `filter.ts`**, then `runner.ts`. **Step 4: Run** → PASS; `npm run typecheck` clean.
- [ ] **Step 5: Manual smoke** (needs a real terminal): `npx tsx -e "import('./src/pty/runner.ts').then(m=>{const h=m.runInPty({cmd:'bash',args:['-l'],cwd:process.cwd(),meter:true});setInterval(()=>h.setMeter(' meter '+Date.now()),500);h.exited.then(()=>process.exit(0))})"` → type, run `ls`, resize, `exit`; bar stays on last row, prompt returns clean.
- [ ] **Step 6: Commit** `feat(pty): run a child in a pty with a reserved status row`

---

### Task 9: Adapters — detect, login status, launch

**Files:**
- Modify: `src/agents/claude.ts`, `src/agents/codex.ts`
- Create: `src/agents/exec.ts`, `test/agents/lifecycle.test.ts`

**Interfaces:**
- Produces: `export const defaultExec: Exec` in `exec.ts` (`child_process.execFile`, never throws; non-zero or ENOENT → `{ code: 127, stdout: '', stderr }`). Adapters now implement:
  - Claude `detect`: `which claude` then `claude --version` → version is the first token (`2.1.319`). `loginStatus`: `claude auth status` → parse JSON → `loggedIn ? 'logged-in' : 'logged-out'`; parse failure → `'unknown'`. `loginCommand`: `{ cmd: 'claude', args: ['auth', 'login'] }`. `launch(p)`: `{ cmd: 'claude', args: [], logDir: join(claudeProjectsDir(), claudeSlug(p)), recursive: true, accept: () => true }`.
  - Codex `detect`: `which codex`, `codex --version` → `codex-cli 0.166.0` → version `0.166.0`. `loginStatus`: `codex login status` stdout matches `/logged in/i` → `'logged-in'`, matches `/not logged in/i` → `'logged-out'`, else `'unknown'`. `loginCommand`: `{ cmd: 'codex', args: ['login'] }`. `launch(p)`: `{ cmd: 'codex', args: [], logDir: codexSessionsDir(), recursive: true, accept: (_, first) => codexAdapter.sessionCwd(first) === projectKey(p) }` — `projectKey` from Task 10; until then compare against `p` with trailing slash stripped and move to `projectKey` in Task 10.

- [ ] **Step 1: Write the failing tests** with a stub `Exec` keyed by `cmd + ' ' + args.join(' ')`:
```ts
it('claude detect parses version', ...)            // '2.1.319 (Claude Code)' → version '2.1.319'
it('claude logged in via auth status json', ...)    // {"loggedIn":true} → 'logged-in'; garbage → 'unknown'
it('codex login status text', ...)                  // 'Logged in using ChatGPT' → 'logged-in'; 'Not logged in' → 'logged-out'
it('missing binary → installed false, status unknown', ...)  // exec returns code 127
it('launch specs point at the right log dirs', ...)
```
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(agents): detect, login status and launch specs`

---

### Task 10: History index, recent projects, hub screens

**Files:**
- Create: `src/store/index.ts`, `src/store/projects.ts`, `src/hub/projectPicker.ts`, `src/hub/agentPicker.ts`, `src/hub/summary.ts`, `test/store/index.test.ts`, `test/store/projects.test.ts`, `test/hub/summary.test.ts`

**Interfaces:**
```ts
// store/index.ts
export interface SessionRecord { agent: AgentId; model: string | null; projectDir: string; file: string; startedAt: string | null; endedAt: string | null; turnCount: number; totals: TokenUsage; avgLatencyMs: number | null; avgTokPerSec: number | null; viaHub: boolean }
export interface AgentTotals { agent: AgentId; model: string | null /* most frequent */; sessions: number; totals: TokenUsage; estCostUsd: number | null; avgLatencyMs: number | null; avgTokPerSec: number | null }
export function projectKey(dir: string): string                 // realpathSync.native if it exists else path.resolve; strip trailing '/'
export class SessionIndex {
  constructor(opts: { cachePath: string; adapters: AgentAdapter[]; pricing: PricingTable })
  load(): Promise<void>; save(): Promise<void>
  refresh(projectDir: string): Promise<void>                      // scan both roots for this project; re-parse only changed files
  forProject(projectDir: string): SessionRecord[]
  totalsByAgent(projectDir: string): AgentTotals[]
  markViaHub(files: string[]): void
}
// store/projects.ts
export function loadRecent(path: string): string[]               // [] if missing/invalid
export function pushRecent(path: string, dir: string): string[]  // dedupe by projectKey, newest first, cap 10, writes file
// hub/summary.ts (pure)
export function renderSessionBlock(agent: string, m: SessionMetrics, elapsedMs: number, estCostUsd: number | null): string
export function renderComparison(rows: AgentTotals[], unpriced: string[]): string  // table + footnote line per unpriced model
// hub/projectPicker.ts
export async function pickProject(recent: string[]): Promise<{ dir: string } | { quit: true }>   // select → existing (input path, must exist) | new (name + parent dir, mkdir -p, `git init`) | recent entry
// hub/agentPicker.ts
export async function pickAgent(states: AgentState[]): Promise<{ agent: AgentId } | { login: AgentId } | { changeProject: true } | { quit: true }>
export interface AgentState { id: AgentId; displayName: string; detect: DetectResult; login: LoginStatus }
```
Cache file shape: `{ version: 1, files: { [path]: { size, mtimeMs, record: SessionRecord | null } } }` — `null` means "looked, not a session of interest" (other project / unparsable). Claude files: scan `join(claudeProjectsDir(), claudeSlug(projectDir))` recursively; `projectDir` for the record is the requested project. Codex files: scan `codexSessionsDir()` recursively; `sessionCwd(firstLine)` decides membership; non-matching → `record: null`.

- [ ] **Step 1: Write the failing tests** (temp `SUPERCODER_*_DIR` roots populated from `test/fixtures`):
```ts
it('first refresh parses every file, second parses none', ...)        // spy on adapter.parseLine call count
it('a grown file is re-parsed', ...)                                  // append a line → count increases, record updated
it('codex file for another cwd is skipped on later refreshes', ...)
it('projectKey normalizes trailing slash and symlink', ...)
it('totalsByAgent groups and averages', ...)
it('markViaHub flips the flag and survives save/load', ...)
it('recent list dedupes, caps at 10, newest first; missing file → []', ...)
it('renderComparison aligns columns and footnotes unpriced models', ...) // snapshot of plain text with chalk disabled
it('renderSessionBlock shows ~$ and — correctly', ...)
```
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** store + renderers, then the two pickers with `@inquirer/prompts` (`select`, `input`). **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(store,hub): session history index, recent projects, hub screens`

---

### Task 11: Wire `cli.ts` and verify end to end

**Files:**
- Create: `src/cli.ts`, `src/session.ts`
- Modify: `docs/superpowers/specs/2026-11-07-supercoder-design.md` ("Verification"), `README.md` (create: install, run, pricing override)

**Interfaces:**
```ts
// session.ts
export async function runAgentSession(adapter: AgentAdapter, projectDir: string, pricing: PricingTable): Promise<{ metrics: SessionMetrics; elapsedMs: number; files: string[]; exitCode: number }>
// = adapter.launch → followDir(logDir, {recursive, accept}) → per-file ParseContext → Aggregator → every 250 ms and on each event: handle.setMeter(formatStatusLine(state, process.stdout.columns)) → on exit: follower.close(), return
```
`cli.ts` loop: `loadRecent` → `pickProject` → `pushRecent` → `index.refresh(dir)` in background with a one-line spinner → build `AgentState[]` (`detect`, `loginStatus` in parallel) → `pickAgent` → on `login`: `runInPty({...loginCommand, meter:false})` then loop → on `agent`: `runAgentSession` → `index.markViaHub(files)`, `index.refresh(dir)`, `index.save()` → print `renderSessionBlock` + `renderComparison(index.totalsByAgent(dir), unpricedModels)` → `select` Run again / Switch agent / Change project / Quit.

- [ ] **Step 1: Implement `session.ts` and `cli.ts`**; `npm run typecheck` clean; `npm test` green.
- [ ] **Step 2: Manual E2E** — run each and tick, recording results under "Verification" in the spec:
  1. `npm run dev` → New project → name `sc-e2e`, parent `~/Projects` → folder exists with `.git`.
  2. Pick claude → prompt it to run one shell command and answer → bar shows in/out/cache within ~1 s of the answer, `last`/`tok/s` filled, cost `~$…`, and after exit the session block says **1 turn**.
  3. Resize the window during the session → bar stays on the last row; Claude redraws cleanly.
  4. Exit Claude → `jq` check: `jq -s '[.[]|select(.type=="assistant")]|unique_by(.requestId)|map(.message.usage.output_tokens)|add' <file>` equals the `out` shown.
  5. Pick codex → same prompt → model `gpt-6-astra`, cost `—` with footnote; `in` equals `jq '[.[]|select(.type=="token_usage_record")|.payload.usage|(.input_tokens-.cached_input_tokens)]|add'`.
  6. Comparison lists both agents. Quit. Run `codex` **directly** in `~/Projects/sc-e2e` for one prompt and exit. `npm run dev` → `sc-e2e` under Recent → Codex shows 2 sessions.
  7. Existing project → this repo's folder → Claude history from before the hub existed appears.
  8. `codex logout` → picker shows ○ → "Log in" → `codex login` completes → picker shows ●.
- [ ] **Step 3: Write `README.md`** (what it is, `npm i && npm run build && npm link`, how to add a price for a model).
- [ ] **Step 4: Commit** `feat: wire supercoder CLI; record E2E verification`
