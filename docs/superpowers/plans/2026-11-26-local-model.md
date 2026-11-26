# Local Open-Source Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a third hub agent, "Local model", that runs an Ollama-served open-source model through Codex CLI, with a host check that blocks setup on unsuitable machines.

**Architecture:** A pure `checkHost` decides suitability from gathered `HostFacts`; a small Ollama client starts/stops the server and prepares a derived model tag with a fixed context. A `localAdapter` reuses the Codex log parser and launches `codex --oss`; rollouts are attributed to `local` or `codex` by the provider on their first line. The hub gains a setup flow, a pre-launch check and `--check-local`.

**Tech Stack:** TypeScript (ESM, Node ≥ 24), vitest, `@inquirer/prompts`, `node-pty`, Ollama HTTP API, Codex CLI ≥ 0.167.

**Spec:** `docs/superpowers/specs/2026-11-26-local-model-design.md` (read it first; this plan does not repeat its page mock-ups or rationale).

## Global Constraints

- Work on branch `feat/local-model`; never commit to `main`.
- Node ≥ 24; **no new runtime dependencies** (`os.totalmem`, `fs.statfsSync`, global `fetch`, `child_process`).
- The hub writes nothing inside the project and nothing to `~/.codex/config.toml`.
- All decision logic is pure and unit-tested; I/O sits behind injected deps (pattern: `src/hub/busy.ts` `ProcessProbe`, `src/agents/types.ts` `Exec`).
- A failed hard requirement offers only **Back to the menu**. No "install anyway".
- Ollama `*-cloud` tags are never offered, pulled or launched.
- The hub stops only an Ollama server it started itself.
- Ollama base URL is `http://127.0.0.1:11434`. Disk headroom is `10` GB. Smoke-test timeout `180_000` ms. Server start wait `15_000` ms. Reachability probe timeout `1000` ms.
- Sizes: download sizes and free disk are decimal GB (1e9 bytes); memory is GiB (2^30 bytes).
- Run after every task: `npm run typecheck && npm test` — both must pass before committing.
- Commit messages end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Review Focus

1. **`OLLAMA_HOST` set to anything but loopback:11434** → the Local row says so and refuses to launch; setup refuses too. (Task 4 test.)
2. **Pull interrupted** (Ctrl-C, network drop, non-zero exit) → setup reports it, `local.json` is not written, the row stays "not set up". (Task 7 test.)
3. **`local.json` corrupt, or naming a tag missing from the catalog or removed with `ollama rm`** → treated as not set up / "model missing" notice; never a crash, never a launch. (Tasks 5 and 7 tests.)
4. **GPU probing oddities on Linux**: `nvidia-smi` missing, exiting non-zero, printing several lines (multi-GPU), or reporting `24564` MiB for a 24 GB card → no throw; largest single GPU wins; 24564 MiB counts as 24 GB. (Task 3 test.)
5. **Port 11434 unanswered after `ollama serve` is spawned** (binary broken, port held by something else) → error after 15 s and the spawned child is killed. (Task 4 test.)

---

## File Structure

| File | Responsibility |
|---|---|
| `local-models.json` (new, shipped) | The model catalog |
| `src/local/catalog.ts` (new) | Load catalog, derived-tag naming |
| `src/local/hostCheck.ts` (new) | `HostFacts` → checks, eligible models, `ok`; render the table |
| `src/local/facts.ts` (new) | Gather `HostFacts` through injected deps |
| `src/local/ollama.ts` (new) | Server reachability/lifecycle, tags, Modelfile, smoke test, install command |
| `src/local/state.ts` (new) | Read/write `~/.config/supercoder/local.json` |
| `src/local/setup.ts` (new) | The setup flow, steps injected |
| `src/agents/local.ts` (new) | `localAdapter`, `validateLocalArgs` |
| `src/agents/codex.ts` | `isLocalRollout`; Codex `accept` excludes local rollouts |
| `src/agents/types.ts`, `src/config.ts`, `src/cliArgs.ts`, `src/store/lock.ts`, `src/hub/menus.ts`, `src/hub/agentPicker.ts`, `src/hub/busy.ts`, `src/store/index.ts`, `src/cli.ts`, `pricing.json`, `package.json`, `README.md` | Widen to three agents and wire the flow |

---

### Task 1: Verify the Codex + Ollama facts the design depends on

This is a spike on the real machine. It changes no product code; it produces a fixture and a "Verified" section in the spec that later tasks read.

**Files:**
- Create: `test/fixtures/codex-local.jsonl`
- Modify: `docs/superpowers/specs/2026-11-26-local-model-design.md` (append `## Verified on 2026-11-26`)

**Interfaces:**
- Produces: the exact `session_meta` field/value marking an Ollama session (Task 5 uses it), whether the derived tag's `num_ctx` is honoured (Task 4), any `-c` overrides needed for inherited config (Task 5).

- [ ] **Step 1: Start Ollama and pull the smallest model**

Run: `ollama serve` in the background (note its pid), then `ollama pull gpt-oss:20b`.
Expected: pull completes; `curl -s http://127.0.0.1:11434/api/tags` lists `gpt-oss:20b`.

- [ ] **Step 2: Create the derived tag and check its context is honoured**

Run: write a Modelfile `FROM gpt-oss:20b` / `PARAMETER num_ctx 32768` in the scratchpad, `ollama create supercoder-gpt-oss-20b -f <file>`, send one request to `POST /v1/chat/completions` with `model: "supercoder-gpt-oss-20b"`, then `ollama ps`.
Expected: `ollama ps` shows the loaded model with `CONTEXT 32768`. If it shows the server default instead, record that and apply the spec's fallback (`OLLAMA_CONTEXT_LENGTH` on a hub-started server) in Task 4.

- [ ] **Step 3: Run one real local Codex session**

Run, in a throwaway git repo in the scratchpad: `codex --oss --local-provider ollama -m supercoder-gpt-oss-20b -c analytics.enabled=false -c feedback.enabled=false -c check_for_update_on_startup=false`, give it one prompt ("create hello.txt containing hi"), exit.
Expected: the file is created. If Codex errors because of an inherited key (e.g. `model_reasoning_effort`), find the `-c` override that fixes it and record it.

- [ ] **Step 4: Capture the rollout as a fixture**

Copy the newest file under `~/.codex/sessions/` for that folder to `test/fixtures/codex-local.jsonl`. Replace the home directory path with `/Users/me` and trim prompt/response text to a few words; keep line 1 (`session_meta`), one `turn_context`, the token usage lines and `task_started`/`task_complete`.
Expected: line 1 parses as JSON with `type: "session_meta"`; note the field that carries the provider and its value.

- [ ] **Step 5: Check Codex's own connections**

While a local session is idle at its prompt, started with MCP/hooks/plugins disabled by `-c` overrides: `lsof -nP -i -a -p <codex pid>`.
Expected: connections to `127.0.0.1` only. Anything else: find the config key that stops it, or record it for the user.

- [ ] **Step 6: Record findings and stop the server**

Append to the spec a `## Verified on 2026-11-26` section with one line each: provider field and value; context honoured yes/no; overrides needed; connection check result; whether Codex auto-pulls a missing tag. Kill the `ollama serve` started in Step 1. Leave the pulled model in place (Task 9 reuses it).

- [ ] **Step 7: Commit**

```bash
git checkout -b feat/local-model
git add test/fixtures/codex-local.jsonl docs/superpowers
git commit -m "docs: local model design, plan and verified Codex/Ollama facts"
```

---

### Task 2: Model catalog and host check

**Files:**
- Create: `local-models.json`, `src/local/catalog.ts`, `src/local/hostCheck.ts`
- Modify: `package.json` (`files` gains `"local-models.json"`)
- Test: `test/local/catalog.test.ts`, `test/local/hostCheck.test.ts`

**Interfaces:**
- Produces:

```ts
// catalog.ts
export interface LocalModel {
  tag: string;            // "gpt-oss:20b"
  downloadGb: number;     // 14
  maxContext: number;     // 131072
  runContext: number;     // 32768
  minMemoryGb: { mac: number; linux: number };
  note?: string;          // "fastest" | "best quality"
}
export const DISK_HEADROOM_GB = 10;
export function loadCatalog(): LocalModel[];          // largest downloadGb first; drops any tag containing "cloud"
export function findModel(catalog: LocalModel[], tag: string): LocalModel | null;
export function derivedTag(tag: string): string;      // "gpt-oss:20b" → "supercoder-gpt-oss-20b"

// hostCheck.ts
export interface HostFacts {
  platform: string;                 // process.platform
  arch: string;                     // process.arch
  totalMemGb: number;               // GiB
  gpus: { vendor: 'nvidia' | 'amd'; vramGb: number }[];   // Linux only; whole GB
  freeDiskGb: number | null;        // decimal GB on the model volume; null = could not read
  modelDir: string;
  codex: { installed: boolean; version?: string };
  ollama: { installed: boolean; version?: string; serverUp: boolean };
  downloadedTags: string[];
}
export type CheckId = 'platform' | 'accelerator' | 'memory' | 'disk' | 'codex' | 'ollama';
export interface Check { id: CheckId; label: string; value: string; need: string; pass: boolean; hard: boolean }
export interface EligibleModel { model: LocalModel; downloaded: boolean }
export interface HostCheckResult { checks: Check[]; eligible: EligibleModel[]; ok: boolean; usableMemGb: number }
export function checkHost(f: HostFacts, catalog: LocalModel[]): HostCheckResult;
export function renderChecks(r: HostCheckResult, o: { ascii: boolean }): string;
```

Catalog values (from the spec): `gpt-oss:20b` 14 / 131072 / 32768 / mac 16, linux 16 / "fastest"; `qwen3-coder:30b` 19 / 262144 / 65536 / mac 32, linux 24; `gpt-oss:120b` 65 / 131072 / 65536 / mac 96, linux 80 / "best quality".

- [ ] **Step 1: Write the failing tests**

`test/local/catalog.test.ts`:
- `loadCatalog()` returns tags in order `['gpt-oss:120b', 'qwen3-coder:30b', 'gpt-oss:20b']`.
- `derivedTag('gpt-oss:20b') === 'supercoder-gpt-oss-20b'`; `derivedTag('qwen3-coder:30b') === 'supercoder-qwen3-coder-30b'`.
- `findModel(cat, 'gpt-oss:20b-cloud') === null`.

`test/local/hostCheck.test.ts` — a `facts(over)` helper with a passing base (darwin/arm64, 128 GiB, 500 GB free, codex installed, ollama installed, nothing downloaded), then:

| Case | Expect |
|---|---|
| base | `ok` true; eligible tags = all three, largest first |
| `totalMemGb: 8` | `ok` false; `memory` check fails with `need` containing `16 GB`; `eligible` empty |
| `totalMemGb: 16` | `ok` true; eligible = `['gpt-oss:20b']` |
| `totalMemGb: 64` | eligible = `['qwen3-coder:30b', 'gpt-oss:20b']` |
| `arch: 'x64'` on darwin | `ok` false; `platform` fails |
| linux/x64, `gpus: []`, 64 GiB RAM | `ok` false; `accelerator` fails; memory value is not taken from RAM |
| linux, gpus `[{nvidia, 8}, {nvidia, 24}]` | `usableMemGb` 24; eligible = `['qwen3-coder:30b', 'gpt-oss:20b']` |
| `freeDiskGb: 20` | `ok` false; `disk` fails (smallest needs 24) |
| `freeDiskGb: 20`, `downloadedTags: ['gpt-oss:20b']` | `ok` true; eligible = `[{gpt-oss:20b, downloaded: true}]` |
| `freeDiskGb: null` | `disk` fails with value `unknown` |
| `codex.installed: false` | `ok` false; `codex` fails; `need` contains `npm i -g @openai/codex` |
| `ollama.installed: false` | `ok` unchanged (true); the `ollama` check has `hard: false` |
| win32 | `ok` false; `platform` fails |

`renderChecks`: with `ascii: true` every line starts with ` ok ` or ` XX ` style markers containing no non-ASCII characters; with `ascii: false` uses `✓`/`✗`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/local`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement `catalog.ts`, `local-models.json`, `hostCheck.ts`**

`loadCatalog` reads `new URL('../../local-models.json', import.meta.url)` (same trick as `src/metrics/pricing.ts`). Rules for `checkHost`:
- usable memory: darwin → `totalMemGb`; linux → largest `gpus[].vramGb`, `0` when none.
- a model is eligible when `usableMemGb >= minMemoryGb[mac|linux]` **and** (`downloadedTags` includes its tag **or** `freeDiskGb >= downloadGb + DISK_HEADROOM_GB`).
- `memory` passes when usable ≥ the smallest `minMemoryGb` in the catalog; `disk` passes when at least one memory-eligible model satisfies the disk rule (when no model is memory-eligible, judge disk against the smallest model).
- `ok` = every `hard` check passes. `ollama` is the only non-hard check.

- [ ] **Step 4: Run tests**

Run: `npx vitest run test/local`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add local-models.json package.json src/local test/local
git commit -m "feat(local): model catalog and pure host check"
```

---

### Task 3: Gather host facts

**Files:**
- Create: `src/local/facts.ts`
- Test: `test/local/facts.test.ts`

**Interfaces:**
- Consumes: `HostFacts` (Task 2), `Exec` and `detectBinary` (`src/agents/exec.ts`).
- Produces:

```ts
export interface FactDeps {
  exec: Exec;
  platform: string;
  arch: string;
  totalmemBytes: number;
  env: Record<string, string | undefined>;
  home: string;
  exists(path: string): boolean;
  listDir(path: string): string[];                       // [] when unreadable
  readText(path: string): string | null;
  freeBytes(path: string): number | null;                // statfs bavail*bsize
  fetchJson(url: string, timeoutMs: number): Promise<unknown | null>;   // null on any failure
}
export function realFactDeps(exec: Exec): FactDeps;
export function modelDir(d: Pick<FactDeps, 'env' | 'home' | 'exists'>): string;
export function parseNvidiaSmi(stdout: string): number[];   // MiB per GPU
export async function gatherFacts(d: FactDeps): Promise<HostFacts>;
```

- [ ] **Step 1: Write the failing tests** (all with fake deps; no real commands)

- `modelDir`: `OLLAMA_MODELS=/data/m` → `/data/m`; unset and `/usr/share/ollama/.ollama/models` exists → that; otherwise `<home>/.ollama/models`.
- free disk is read from the nearest existing parent when the model dir does not exist (deps report only `<home>` existing → `freeBytes` called with `<home>`).
- `parseNvidiaSmi('24564\n8192\n')` → `[24564, 8192]`; `parseNvidiaSmi('NVIDIA-SMI has failed\n')` → `[]`.
- linux, `nvidia-smi` prints `24564\n8192` → `gpus` = `[{nvidia, 24}, {nvidia, 8}]` (MiB/1024, rounded to nearest whole GB).
- linux, `nvidia-smi` exits 127, `/sys/class/drm` lists `card0` and `card0/device/mem_info_vram_total` reads `17163091968` → `gpus` = `[{amd, 16}]`.
- linux, `nvidia-smi` exits 9 with garbage and no AMD file → `gpus` = `[]`, no throw.
- darwin → `gpus` = `[]` and `nvidia-smi` is never executed.
- `totalmemBytes: 17179869184` → `totalMemGb` 16.
- downloaded tags: `fetchJson` returns `{ models: [{ name: 'gpt-oss:20b' }, { name: 'supercoder-gpt-oss-20b:latest' }] }` → `downloadedTags` includes `gpt-oss:20b`, `ollama.serverUp` true.
- server down (`fetchJson` → null) and manifests at `<modelDir>/manifests/registry.ollama.ai/library/gpt-oss/20b` → `downloadedTags` = `['gpt-oss:20b']`, `serverUp` false.
- neither → `[]`.
- `SUPERCODER_FAKE_HOST_FACTS` in `env` pointing at a JSON file (via `readText`) → its keys override the gathered facts (used by the blocked-path check in Task 9).

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/local/facts.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `facts.ts`**

Commands: `nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits`; Codex and Ollama via `detectBinary` (`ollama --version` prints `ollama version is 0.40.5`, possibly preceded by warning lines when the server is down — parse the first `\d+\.\d+\.\d+`). Server probe: `fetchJson('http://127.0.0.1:11434/api/tags', 1000)`.

- [ ] **Step 4: Run tests** — `npx vitest run test/local` → PASS.

- [ ] **Step 5: Commit**

```bash
git add src/local/facts.ts test/local/facts.test.ts
git commit -m "feat(local): gather host facts behind injected probes"
```

---

### Task 4: Ollama client and local state

**Files:**
- Create: `src/local/ollama.ts`, `src/local/state.ts`
- Modify: `src/config.ts` (`paths()` gains `local: join(dir, 'local.json')`)
- Test: `test/local/ollama.test.ts`, `test/local/state.test.ts`

**Interfaces:**
- Consumes: `LocalModel`, `derivedTag` (Task 2); `writeFileAtomic` (`src/store/atomicWrite.ts`).
- Produces:

```ts
// ollama.ts
export const OLLAMA_URL = 'http://127.0.0.1:11434';
export interface OllamaDeps {
  fetch: typeof fetch;
  spawnServer(env: Record<string, string>): { kill(): void };   // spawns `ollama serve`, stdio ignored
  sleep(ms: number): Promise<void>;
  env: Record<string, string | undefined>;
}
export function realOllamaDeps(): OllamaDeps;
/** The OLLAMA_HOST value when it is set and is not loopback on port 11434; else null. */
export function remoteHost(env: Record<string, string | undefined>): string | null;
export async function serverUp(d: OllamaDeps): Promise<boolean>;
export type ServerHandle = { ok: true; startedByHub: boolean; stop(): void } | { ok: false; error: string };
export async function ensureServer(d: OllamaDeps): Promise<ServerHandle>;
export async function listTags(d: OllamaDeps): Promise<string[] | null>;        // names with a trailing ":latest" removed
export function modelfile(m: LocalModel): string;                                // "FROM <tag>\nPARAMETER num_ctx <runContext>\n"
export async function smokeTest(d: OllamaDeps, tag: string, timeoutMs?: number): Promise<{ ok: true } | { ok: false; error: string }>;
export function installCommand(f: { platform: string; hasBrew: boolean }): { cmd: string; args: string[]; display: string; startsService: boolean };

// state.ts
export interface LocalState { model: string; setUpAt: string }
export function readLocalState(path: string): LocalState | null;                 // null on missing, unreadable, non-object, or empty model
export function writeLocalState(path: string, model: string, now: Date): void;   // atomic
```

- [ ] **Step 1: Write the failing tests**

`remoteHost`: unset → null; `127.0.0.1:11434`, `localhost`, `http://localhost:11434`, `[::1]:11434` → null; `192.168.1.5:11434` → that string; `127.0.0.1:9999` → that string; `https://ollama.example.com` → that string.

`ensureServer` (fake `fetch`, fake `spawnServer` counting calls and kills):
- version endpoint answers at once → `{ ok: true, startedByHub: false }`, `spawnServer` not called, `stop()` kills nothing.
- unanswered, then answers on the 3rd poll → `startedByHub: true`; `spawnServer` called once with `OLLAMA_HOST: '127.0.0.1:11434'`; `stop()` kills the child exactly once even when called twice.
- never answers → `{ ok: false }` with an error containing `15 s`, and the child **was killed** (Review Focus 5). Fake `sleep` advances a fake clock so the test is instant.
- `remoteHost(env)` non-null → `{ ok: false }` naming the value; `spawnServer` not called (Review Focus 1).

`listTags`: `{ models: [{ name: 'gpt-oss:20b' }, { name: 'supercoder-gpt-oss-20b:latest' }] }` → `['gpt-oss:20b', 'supercoder-gpt-oss-20b']`; fetch rejects → null.

`modelfile` for `gpt-oss:20b` → exactly `"FROM gpt-oss:20b\nPARAMETER num_ctx 32768\n"`.

`smokeTest`: 200 with `{ response: 'hi' }` → ok; 200 with `{ response: '' }` → not ok; 404 → not ok with the status in the error; the request body is `{ model: tag, prompt: <any non-empty>, stream: false }` sent to `/api/generate`.

`installCommand`: darwin + brew → `brew install ollama`, `startsService: false`; darwin without brew and linux → `sh -c 'curl -fsSL https://ollama.com/install.sh | sh'`, `startsService: true`, `display` is the plain `curl … | sh` line.

`state`: round-trip; missing file → null; `"{"` → null; `{"model": ""}` → null; `[]` → null.

- [ ] **Step 2: Run to verify failure** — `npx vitest run test/local` → FAIL.

- [ ] **Step 3: Implement**

`ensureServer` polls `GET /api/version` every 250 ms up to 15 000 ms after spawning. If Task 1 recorded that the derived tag's `num_ctx` is **not** honoured, also pass `OLLAMA_CONTEXT_LENGTH` (the largest `runContext` in the catalog) in the spawn env and note it in a comment that cites the spec's Verified section.

- [ ] **Step 4: Run tests** → PASS.

- [ ] **Step 5: Commit**

```bash
git add src/local/ollama.ts src/local/state.ts src/config.ts test/local
git commit -m "feat(local): ollama server lifecycle, tags, smoke test and local state"
```

---

### Task 5: The `local` agent, rollout attribution and $0 pricing

**Files:**
- Create: `src/agents/local.ts`
- Modify: `src/agents/types.ts` (`AgentId`), `src/agents/codex.ts`, `src/config.ts`, `src/cliArgs.ts`, `src/store/lock.ts`, `src/store/index.ts`, `src/hub/busy.ts`, `src/hub/menus.ts` (the two `Record<AgentId, …>` maps only), `pricing.json`
- Test: `test/agents/local.test.ts`, additions to `test/agents/codex.test.ts`, `test/store/index.test.ts`, `test/hub/busy.test.ts`, `test/cliArgs.test.ts`, `test/config.test.ts`, `test/store/lock.test.ts`, `test/metrics/pricing.test.ts`

**Interfaces:**
- Consumes: `readLocalState`, `paths().local` (Task 4); `loadCatalog`, `findModel`, `derivedTag` (Task 2); fixture `test/fixtures/codex-local.jsonl` and the provider field name (Task 1).
- Produces:

```ts
// types.ts
export type AgentId = 'claude' | 'codex' | 'local';
// codex.ts
export function isLocalRollout(firstLine: string): boolean;   // session_meta provider is ollama (field per Task 1)
// local.ts
export const LOCAL_LAUNCH_FLAGS: readonly string[];   // ['-c','analytics.enabled=false','-c','feedback.enabled=false','-c','check_for_update_on_startup=false', …overrides from Task 1]
export function validateLocalArgs(args: string[]): string | null;   // null = fine; else a one-line refusal
export const localAdapter: AgentAdapter;              // id 'local', displayName 'Local model'
```

- [ ] **Step 1: Write the failing tests**

`local.test.ts`:
- with `SUPERCODER_CONFIG_DIR` pointing at a temp dir holding `local.json` `{model: 'gpt-oss:20b'}`: `localAdapter.launch('/p', ['resume', 'abc']).args` equals `['--oss', '--local-provider', 'ollama', '-m', 'supercoder-gpt-oss-20b', ...LOCAL_LAUNCH_FLAGS, 'resume', 'abc']` and `cmd === 'codex'`.
- `detect` with a fake exec where codex exists: `{ installed: true, version: 'gpt-oss:20b' }`; with no `local.json`, with a corrupt one, or with `{model: 'not-in-catalog'}` → `installed: false` (Review Focus 3); with codex missing → `installed: false`.
- `loginStatus` → `'logged-in'` always.
- `launch('/p').accept(file, <line 1 of codex-local.jsonl with cwd /p>)` → true; with line 1 of `test/fixtures/codex.jsonl` (cwd adjusted) → false.
- `parseLine` over `codex-local.jsonl` yields at least one event with `model` and one with `usage`.
- `validateLocalArgs`: `[]` and `['--sandbox', 'read-only']` → null; each of `['-m','x']`, `['--model','x']`, `['--model=x']`, `['--oss']`, `['--local-provider','lmstudio']`, `['-p','work']`, `['--profile','work']`, `['-c','model="gpt-5"']`, `['-c','model_provider=openai']`, `['-c','oss_provider=lmstudio']`, `['--config','model_providers.x.base_url="…"']` → a string naming the offending argument. `['-c','analytics.enabled=true']` → null.

`codex.test.ts`: `codexAdapter.launch('/p').accept(file, <local line 1>)` → false; `isLocalRollout` true for the local fixture's line 1, false for `codex.jsonl` and `codex-legacy.jsonl` line 1 and for `''`.

`index.test.ts`: a sessions dir holding one Codex rollout and one local rollout for the same project, index built with `[claudeAdapter, codexAdapter, localAdapter]` → after `refresh`, `forProject` has exactly two records, agents `codex` and `local`; a second `refresh` (unchanged files) and a third after appending a line to the local file keep it at two records with the same agents.

`busy.test.ts`: a recent local rollout → `findBusy` reports `{ agent: 'local', source: 'codex' }`; one recent rollout of each kind → two entries.

`cliArgs.test.ts`: `parseCli(['local'], …)` → `agent: 'local'`; unknown-agent error text reads `use claude, codex or local`.
`config.test.ts`: `defaultConfig().extraArgs.local` is `[]`; a config file's `extraArgs.local` list is loaded.
`lock.test.ts`: a lock with `agent: 'local'` is read back.
`pricing.test.ts`: `costUsd(loadPricing(), 'supercoder-gpt-oss-20b', <any usage>) === 0`, same for `gpt-oss:120b` and `supercoder-qwen3-coder-30b`; `contextWindowFor(table, 'supercoder-gpt-oss-20b') === 32768`.

- [ ] **Step 2: Run to verify failure** — `npm test` → new tests FAIL; `npm run typecheck` FAILS on every `Record<AgentId, …>`.

- [ ] **Step 3: Implement**

- Widen `AgentId`; add the `local` key everywhere the typechecker complains (`INSTALL_HINTS.local` = `'choose "Set up local model…"'`, `DISPLAY_NAMES.local` = `'Local model'`, `AGENTS`, `AGENT_IDS`, `extraArgs` default and loader).
- `localAdapter` spreads `codexAdapter` and overrides `id`, `displayName`, `detect`, `loginStatus`, `loginCommand` (returns the Codex one; never used), `launch`, `installHint`. Its `accept` is the Codex cwd test **and** `isLocalRollout`; `codexAdapter.launch().accept` adds `!isLocalRollout`.
- `SessionIndex.refresh`: several adapters can now share a log directory. Group the work by file; for each file pick the **first adapter whose `accept` passes** and parse with it; when none accepts, store the non-match entry once (using the first adapter's `sessionCwd`). Keep the existing size/mtime skip rules.
- `codexRecentActivity`: track the newest rollout per agent (`isLocalRollout(first) ? 'local' : 'codex'`), return up to two entries, `source: 'codex'` for both.
- `pricing.json`: add keys `gpt-oss:20b`, `qwen3-coder:30b`, `gpt-oss:120b`, `supercoder-gpt-oss-20b`, `supercoder-qwen3-coder-30b`, `supercoder-gpt-oss-120b` with `input/output/cacheRead/cacheWrite: 0`, `contextWindow` = the model's `runContext`, `name` = the base tag.

- [ ] **Step 4: Run** — `npm run typecheck && npm test` → PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src test pricing.json
git commit -m "feat(local): local agent adapter, rollout attribution, zero pricing"
```

---

### Task 6: Menus

**Files:**
- Modify: `src/hub/menus.ts`, `src/hub/agentPicker.ts`
- Test: additions to `test/hub/menus.test.ts`

**Interfaces:**
- Consumes: `AgentState` (existing), `AgentId` with `local` (Task 5).
- Produces:

```ts
// menus.ts
export function agentMenuChoices(i: { states: AgentState[]; unpriced: string[]; hasHistory: boolean; ascii: boolean; resumable?: AgentId[]; localNotice?: string | null }): { items: MenuItem[]; banner: string | null };
export function nextMenuChoices(i: { agent: AgentState; others: AgentState[]; canResume: boolean; hasHistory: boolean }): MenuItem[];   // `other` → `others`
// agentPicker.ts
export type AgentChoice = … | { setupLocal: true };
```

Menu values: the setup action is `'setup-local'`.

- [ ] **Step 1: Write the failing tests**

With `local` state `{ id: 'local', displayName: 'Local model', detect: { installed: false }, login: 'unknown' }`:
- the Local row is disabled, its text contains `not set up` (not `not installed`), its description is `choose "Set up local model…"`.
- an item named `Set up local model…` with value `setup-local` and description `checks this machine first` appears after the separator, before history.
- the "neither agent is installed" banner counts only Claude and Codex (both missing + local missing → banner mentions the two npm commands and not the local hint).

With `detect: { installed: true, version: 'gpt-oss:20b' }, login: 'logged-in'`:
- the row is enabled, contains `gpt-oss:20b` and `ready (offline)`, and does not contain `logged in`.
- the action reads `Change local model…` (same value).
- `localNotice: 'Ollama is set to a remote host (192.168.1.5:11434)'` → the row is disabled with that text as its description.

`nextMenuChoices` with `others: [codex, local-ready]` → two items `Run this project in Codex CLI now` (`other:codex`) and `Run this project in Local model now` (`other:local`); an uninstalled other is omitted.

`pickAgent` mapping: answer `setup-local` → `{ setupLocal: true }` (test the mapping function; extract `toAgentChoice(answer, states)` from `pickAgent` if needed to test without a TTY).

- [ ] **Step 2: Run to verify failure** — `npx vitest run test/hub/menus.test.ts` → FAIL.

- [ ] **Step 3: Implement** the three functions above. Update the existing `nextMenuChoices` callers/tests from `other` to `others`.

- [ ] **Step 4: Run** — `npm run typecheck && npm test` → PASS (cli.ts call site updated to `others: states.filter((s) => s.id !== agentId)`).

- [ ] **Step 5: Commit**

```bash
git add src/hub test/hub src/cli.ts
git commit -m "feat(hub): local model row and setup action in the menus"
```

---

### Task 7: Setup flow and hub wiring

**Files:**
- Create: `src/local/setup.ts`
- Modify: `src/cli.ts`
- Test: `test/local/setup.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 2–6; `runInPty` (`src/pty/runner.ts`), `select`/`confirm` from `@inquirer/prompts`.
- Produces:

```ts
// setup.ts
export interface SetupDeps {
  gather(): Promise<HostFacts>;
  catalog: LocalModel[];
  show(text: string): void;                               // draw a page section
  choose(models: EligibleModel[]): Promise<LocalModel | null>;   // null = Back
  confirm(message: string): Promise<boolean>;
  run(cmd: string, args: string[]): Promise<number>;      // in the PTY; resolves the exit code
  hasBrew(): Promise<boolean>;
  ensureServer(): Promise<ServerHandle>;
  listTags(): Promise<string[] | null>;
  writeModelfile(text: string): string;                   // returns a temp path outside the project
  smokeTest(tag: string): Promise<{ ok: true } | { ok: false; error: string }>;
  save(model: string): void;                              // writeLocalState
  platform: string;
  ascii: boolean;
}
export type SetupResult = { status: 'done'; model: string } | { status: 'blocked' } | { status: 'cancelled' } | { status: 'failed'; step: string; error: string };
export async function runSetup(d: SetupDeps): Promise<SetupResult>;
/** What must be true right before a local launch. */
export async function preflightLocal(d: { remoteHost: string | null; state: LocalState | null; ensureServer(): Promise<ServerHandle>; listTags(): Promise<string[] | null>; extraArgs: string[] }): Promise<{ ok: true; server: Extract<ServerHandle, { ok: true }> } | { ok: false; notice: string }>;
```

- [ ] **Step 1: Write the failing tests** (fake deps record every call in order)

`runSetup`:
- **blocked host** (facts with 8 GiB): result `blocked`; `show` received the check table and the sentence `This machine does not meet the minimum requirements, so nothing was installed.`; `choose`, `run`, `ensureServer`, `save` were **never called**.
- **happy path, Ollama present, nothing downloaded**: call order is `gather → choose → ensureServer → gather (disk re-check) → run('ollama', ['pull', 'gpt-oss:20b']) → run('ollama', ['create', 'supercoder-gpt-oss-20b', '-f', <path>]) → smokeTest('supercoder-gpt-oss-20b') → save('gpt-oss:20b')`; the server handle's `stop` is called once at the end; result `done`.
- **Ollama missing**: `confirm` is called with a message containing the exact install command; on `darwin` without brew the message also contains `runs in the background`; declined → `cancelled`, `run` never called.
- **tag already downloaded**: no `pull` call.
- **pull exits 130** (Ctrl-C) → `failed` with `step: 'download'`; `save` never called; server `stop` called (Review Focus 2).
- **disk shrank** between check and pull (second `gather` reports too little) → `failed` with `step: 'disk'`, no pull.
- **smoke test fails** → `failed` with `step: 'test'`; `save` never called.
- **`ensureServer` fails** → `failed` with `step: 'server'`.
- **user picks Back** → `cancelled`.

`preflightLocal`:
- `remoteHost: '192.168.1.5:11434'` → `{ ok: false }` naming it; `ensureServer` not called.
- `state: null` → notice pointing at `Set up local model…`.
- `listTags` lacks the derived tag → notice containing `Change local model…`; the server handle from `ensureServer` is stopped (Review Focus 3).
- `extraArgs: ['-m', 'gpt-5']` → notice from `validateLocalArgs`; `ensureServer` not called.
- all good → `{ ok: true, server }`.

- [ ] **Step 2: Run to verify failure** — `npx vitest run test/local/setup.test.ts` → FAIL.

- [ ] **Step 3: Implement `setup.ts`**

The Modelfile goes under the config dir (`~/.config/supercoder/`), never the project. After a successful setup `show` the sentence: `Your Codex settings (MCP servers, hooks, plugins) also load in local sessions; any that need the internet will not work offline.`

- [ ] **Step 4: Wire into `src/cli.ts`**

- `adapters` becomes `[claudeAdapter, codexAdapter, localAdapter]`.
- `projectFlow`: handle `{ setupLocal: true }` → `hub.page(dir, …)`, `runSetup(realSetupDeps(hub, dir))`, then `await hub.states(true)` and show the result line in `extra`. Pass `localNotice` (from `remoteHost(process.env)`) to `pickAgent`.
- `sessionLoop`: when `agentId === 'local'`, call `preflightLocal` before the busy check; on `{ ok: false }` return `'agent'` with the notice shown on the agent page; on ok keep `server.stop` in a new `hub.stopServer` field, call it in the same `finally` that releases the lock, and in `restore()`.
- `supercoder <dir> local` when not set up: the existing "not installed" branch shows `Local model is not set up` and the hint, then falls to the menu.
- Skip `loginFlow` for `local`.

- [ ] **Step 5: Run** — `npm run typecheck && npm test` → PASS.

- [ ] **Step 6: Commit**

```bash
git add src/local/setup.ts src/cli.ts test/local/setup.test.ts
git commit -m "feat(local): setup flow, pre-launch check and hub wiring"
```

---

### Task 8: `--check-local`, help, README, version

**Files:**
- Modify: `src/cliArgs.ts`, `src/cli.ts`, `README.md`, `package.json` (version `0.3.0`, description and keywords mention local models), `package-lock.json` (version only)
- Test: additions to `test/cliArgs.test.ts`

**Interfaces:**
- Consumes: `gatherFacts`, `checkHost`, `renderChecks`, `loadCatalog`.
- Produces: `CliArgs.checkLocal: boolean`.

- [ ] **Step 1: Write the failing tests**

- `parseCli(['--check-local'], …)` → `checkLocal: true`; with `--json` → both true.
- `helpText('0.3.0')` contains `--check-local`, `claude|codex|local`, and `local.json`.

- [ ] **Step 2: Run to verify failure** → FAIL.

- [ ] **Step 3: Implement**

In `main`, before the hub is built: `--check-local` gathers facts, prints `renderChecks` plus one summary line (`This machine can run: <tags>` or `This machine does not meet the minimum requirements.`), or with `--json` prints `{ checks, eligible, ok }`; then `process.exit(ok ? 0 : 1)`. No prompts, no full-screen mode, nothing installed or started.

README: a "Local model" section covering what it is, the requirements table, the setup steps, the sentence about Codex settings loading in local sessions, `ollama rm <tag>` to remove a model, `--check-local`, and "The Linux path is covered by unit tests only and has not been run on a real Linux host."

- [ ] **Step 4: Run** — `npm run typecheck && npm test && npm run build` → PASS; `node dist/cli.js --check-local; echo $?` prints the table and `0` on this Mac.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(local): --check-local, docs, 0.3.0"
```

---

### Task 9: Real-machine verification

No code unless a check fails; a failure goes back to the task that owns the code, with a regression test.

- [ ] **Step 1: Blocked path.** Write a facts override with `totalMemGb: 8`, run `SUPERCODER_FAKE_HOST_FACTS=<file> npm run dev`, choose **Set up local model…**. Expected: the ✗ Memory line, the "nothing was installed" sentence, and a single **Back to the menu** choice. `SUPERCODER_FAKE_HOST_FACTS=<file> node dist/cli.js --check-local; echo $?` → `1`.
- [ ] **Step 2: Setup.** With Ollama stopped: run setup, pick `gpt-oss:20b` (already downloaded in Task 1, so no pull). Expected: derived tag created, smoke test passes, the row reads `Local model  gpt-oss:20b  ● ready (offline)`, and `pgrep -x ollama` afterwards prints nothing (the hub stopped the server it started).
- [ ] **Step 3: Session.** Launch Local model in a scratch repo, give one prompt. Expected: meter shows `$0.00`, tokens and context against 32K; after exit the summary and history list a `local` row; `pgrep -x ollama` prints nothing.
- [ ] **Step 4: Attribution.** Run a normal Codex session in the same folder. Expected: history shows one `codex` row and one `local` row, no double counting; Codex still used the OpenAI account.
- [ ] **Step 5: Pre-existing server.** Start `ollama serve` by hand, run a local session, exit. Expected: the server is still running.
- [ ] **Step 6: Offline.** Turn Wi-Fi off, run a local session, ask it to edit a file. Expected: it works. Turn Wi-Fi back on.
- [ ] **Step 7: Privacy.** Repeat Task 1 Step 5 against the hub-launched session, then once with the real Codex config; list which of the user's MCP servers or hooks connect out and put that list in the final report to the user.
- [ ] **Step 8: Remote host.** `OLLAMA_HOST=192.168.1.5:11434 npm run dev`. Expected: the Local row is disabled with the remote-host notice.
- [ ] **Step 9: Record results** in the spec's Verified section and commit.

```bash
git add docs/superpowers
git commit -m "docs: local model real-machine verification"
```
