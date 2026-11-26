# supercoder — local open-source model (v0.3.0)

## Intent

Add a third agent to the hub: a coding model that runs entirely on the user's machine. The user wants it for three reasons, in their words: **working offline, keeping code private, avoiding API cost**. Claude Code and Codex stay exactly as they are; the user picks per launch and can switch to a frontier model at any time.

The hub also owns the setup: it checks the host first, tells the user whether it meets the minimum requirements, and **does not install anything when the host is not suitable**.

## Goals

- A **Local model** entry in the agent menu, usable like the other two: launch, live meter, history, resume, "run this project in … now".
- A **Set up local model…** action that checks the host, then installs what is missing and downloads a model.
- A host check that prints every requirement with pass or fail and the measured value, before any download.
- A hard stop when a requirement fails. No "install anyway".
- After setup, a local session needs no network and no account: every prompt and every line of code the model sees stays on the machine.

## Non-goals

- Windows (the package is darwin/linux only).
- LM Studio, llama.cpp or any runtime other than Ollama.
- Removing a model from the hub (the page says `ollama rm <model>`).
- Models outside the bundled catalog.
- Installing Codex CLI for the user.

## Anti-goals

- A local session that silently reaches a cloud model. Ollama's `*-cloud` tags are never offered or accepted.
- Changing the user's `~/.codex/config.toml` or Codex login. Regular Codex must behave as before.
- Starting a download on a host that fails the check.
- Leaving running a server that **the hub itself started**. (Ollama's own installer may set up its background service; the user is told so before confirming. See Setup flow, step 2.)

## Approaches

| | What | Trade-off |
|---|---|---|
| **A (picked)** | Ollama serves the model; the Local entry launches Codex CLI with `--oss --local-provider ollama -m <model>` | Reuses the Codex adapter and log parser, so meter/history/resume come almost free. Needs Codex CLI installed (login not needed). Codex's own network behaviour has to be switched off and verified. |
| B | Ollama + a separate open-source coding tool (OpenCode or similar) | Fully open stack, but a new adapter, a new log parser and a third tool to install and track. About three times the work. |
| C | Ollama + Claude Code pointed at the local server | Claude Code is tuned for Claude models; local models handle its tool calls less reliably. Dropped. |

The user picked A after confirming that frontier models stay available.

## What the user sees

Agent menu before setup:

```
myproject — pick an agent
  Claude Code   2.1.x     ● logged in
  Codex CLI     0.167.0   ● logged in
  Local model   not set up
  ──
  Set up local model…        checks this machine first
  Show history (last 10 sessions)
  Change project
  Quit
```

The **Local model** row is disabled until setup has succeeded. After setup it reads `Local model   gpt-oss:20b   ● ready (offline)` and the action becomes **Change local model…**.

Setup page, suitable host:

```
 Local model — checking this machine

  ✓ Platform      macOS on Apple Silicon
  ✓ Memory        128 GB            (need 16 GB)
  ✓ Free disk     537 GB            (need 24 GB for gpt-oss:20b)
  ✓ Codex CLI     0.167.0
  ✓ Ollama        0.40.5            (not running; supercoder starts it when needed)

 This machine can run:
 › gpt-oss:120b     65 GB download   best quality        (recommended)
   qwen3-coder:30b  19 GB download
   gpt-oss:20b      14 GB download   fastest
   Back
```

Unsuitable host:

```
 Local model — checking this machine

  ✓ Platform      macOS on Apple Silicon
  ✗ Memory        8 GB              (need 16 GB)
  ✓ Free disk     212 GB            (need 24 GB)

 This machine does not meet the minimum requirements, so nothing was installed.
 › Back to the menu
```

The only choice on a failed check is **Back to the menu**.

## Host check

One pure function, `checkHost(facts, catalog) → { checks: Check[]; eligible: Model[]; ok: boolean }`, fed by a separate `gatherFacts()` that does the I/O. `Check = { id, label, value, need, pass }`.

Hard requirements (any failure blocks):

1. **Platform.** macOS on arm64, or Linux on x64/arm64. Intel Macs fail (*my call*: no usable GPU acceleration for these model sizes).
2. **Accelerator.**
   - macOS arm64: always passes; usable memory is total RAM.
   - Linux: an NVIDIA GPU (`nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits`) or an AMD GPU (`/sys/class/drm/card*/device/mem_info_vram_total`). Usable memory is the largest single GPU's VRAM. No GPU found → fail (*my call*: CPU-only is too slow for an agent loop to be worth installing).
3. **Memory.** Usable memory ≥ the smallest catalog model's `minMemoryGb`.
4. **Free disk.** At least one catalog model must either be downloaded already or fit: free space on the volume holding Ollama's model directory ≥ that model's download size + 10 GB headroom. A model already on disk needs no space (*my call*, so a user who filled the disk with the 65 GB model can still switch back to it). The model directory is `$OLLAMA_MODELS`, else `/usr/share/ollama/.ollama/models` when it exists (Linux system service), else `~/.ollama/models`, else the nearest existing parent.
5. **Codex CLI.** Installed (the existing detector). Missing → fail with the install hint. Login state is irrelevant.

Informational (never blocks): Ollama installed and its version; whether its server is reachable.

`ok` is true only when all hard requirements pass. `eligible` is every catalog model whose `minMemoryGb` and disk need are both met, largest first; downloaded ones are marked "already downloaded".

`facts` includes the list of downloaded tags, gathered best-effort before the check: from `GET /api/tags` when a server already answers, else from the manifest directory, else empty. The check never starts a server.

## Model catalog

Bundled as `local-models.json` (shipped in the package like `pricing.json`), so the table can be updated without code changes. Sizes verified on ollama.com on 2026-11-26; memory minimums for the 30B and 120B rows are *my calls* (the pages state 16 GB for 20B and "a single 80 GB GPU" for 120B only).

| Tag | Download | Model's max context | Context the hub runs it at | `minMemoryGb` (Mac unified / Linux VRAM) |
|---|---|---|---|---|
| `gpt-oss:20b` | 14 GB | 128K | 32K | 16 / 16 |
| `qwen3-coder:30b` | 19 GB | 256K | 64K | 32 / 24 |
| `gpt-oss:120b` | 65 GB | 128K | 64K | 96 / 80 |

**Context** (*my call*): Ollama's default context is too small for an agent loop, and a larger one costs memory, so each model runs at the fixed context above rather than its maximum. Setup creates a derived tag (`supercoder-<name>`, e.g. `supercoder-gpt-oss-20b`) with `ollama create` from a Modelfile `FROM <tag>` + `PARAMETER num_ctx <n>`. It shares the base model's files, costs no extra disk, and applies whoever started the server. The local agent launches the derived tag, and the meter shows context against the "runs at" figure. **Builder verifies first** that Ollama's OpenAI-compatible endpoint honours the derived tag's `num_ctx`; if it does not, fall back to `OLLAMA_CONTEXT_LENGTH` on a hub-started server and a warning on the Local row for a pre-existing one.

All three carry Ollama's "tools" capability, which the agent loop needs. The recommended model is the largest eligible one; the user may pick any eligible one.

## Setup flow

Runs only after `ok`. Each step is shown as a line on the page; a failed step stops the flow, reports the error and changes nothing further.

1. **Pick a model** from `eligible`.
2. **Install Ollama if missing.** Show the exact command and ask for confirmation first, because it downloads and runs an installer:
   - macOS with Homebrew: `brew install ollama`.
   - Otherwise: `curl -fsSL https://ollama.com/install.sh | sh`.
   Run in the PTY (`runInPty`, `meter: false`) so the user sees progress and can answer a sudo prompt. Declining returns to the menu.
   The install script sets up Ollama's own background service (the menu-bar app on macOS, a systemd service on Linux). The confirmation says so in plain words. The hub does not stop or disable it afterwards (*my call*: it is Ollama's standard install, loopback-only, and undoing it needs more sudo). `brew install ollama` starts nothing.
3. **Make the server reachable** (see Server lifecycle).
4. **Re-check free disk** for the chosen model (+10 GB), then `ollama pull <tag>` in the PTY. Ctrl-C aborts; Ollama resumes partial downloads on the next attempt.
5. **Create the derived tag** (see Context), then **smoke test.** One short non-streaming request to `POST http://127.0.0.1:11434/api/generate` with the derived tag; success is HTTP 200 with a non-empty `response`. Timeout 180 s (first load of a 65 GB model is slow). Failure → report it, do not mark setup done.
6. **Record** `~/.config/supercoder/local.json` (`{ "model": "<tag>", "setUpAt": "<ISO>" }`, atomic write). This file is what makes the Local row selectable.

**Change local model…** runs the same flow; step 2 is skipped when Ollama is present, and a tag already downloaded skips the pull.

## Server lifecycle

`ensureServer()`: GET `http://127.0.0.1:11434/api/version` (1 s timeout). If it answers, use it and leave it alone. If not, spawn `ollama serve` as a child with `OLLAMA_HOST=127.0.0.1:11434`, wait up to 15 s for the version endpoint, and remember that this hub started it. The hub stops only a server it started: when the local session ends (and after setup), and in the existing `restore()` exit path.

`OLLAMA_HOST` in the user's environment pointing somewhere other than loopback → the Local row shows "Ollama is set to a remote host" and refuses to launch (privacy anti-goal).

## The local agent

**Shared Codex home (the user's decision).** Local sessions use the user's normal `~/.codex`, so their MCP servers, notify hook, plugins and global instructions load in local sessions too. "Private and offline" therefore covers **model traffic**: the model runs locally and Codex's own analytics, feedback and update check are switched off for the launch. An MCP server or hook the user configured may still use the network, and one that needs the internet will fail offline. After a successful setup, and in the README, the hub says this in one plain sentence. The alternative (a separate Codex home for local sessions) was offered and declined.

Because the user's top-level `model` and `model_reasoning_effort` are inherited, the launch sets the model explicitly with `-m`. **Builder verifies first** that an inherited `model_reasoning_effort` (or any other inherited key) does not make a local model fail; if one does, override it with `-c` for the launch.

- `AgentId` becomes `'claude' | 'codex' | 'local'`. Every `Record<AgentId, …>` and id list gains the key (`cliArgs` AGENTS, `config.extraArgs`, `INSTALL_HINTS`, `DISPLAY_NAMES`, lock `AGENT_IDS`). Display name: **Local model**.
- `localAdapter` reuses the Codex adapter's `parseLine`, `newContext`, `sessionId`, `resumeArgs` and log directory.
- `detect`: installed = Codex installed **and** `local.json` names a catalog model; `version` shows the model tag. `loginStatus`: always `logged-in` (rendered as "ready (offline)" for this agent). The agent picker treats "not set up" as disabled with the description "choose Set up local model…".
- `launch` args: `--oss --local-provider ollama -m <tag> -c analytics.enabled=false -c feedback.enabled=false -c check_for_update_on_startup=false`, then resume args and the user's extra args. Nothing is written to `~/.codex/config.toml`.
- **Extra args cannot change the model or provider** (*my call*). For the local agent, `config.extraArgs.local` and anything after `--` are checked before launch; `-m`/`--model`, `--oss`, `--local-provider`, `-p`/`--profile` and any `-c` whose key starts with `model` or `oss_provider` are refused with a one-line message and no launch. Everything else passes through.
- Before a local launch the hub calls `ensureServer()` and confirms the tag is still present (`GET /api/tags`). Missing tag → a one-line notice pointing at **Change local model…**, no launch.
- `supercoder <dir> local` works like the other agent arguments; when not set up it lands on the agent menu with the notice.

### Telling local sessions from Codex sessions

Both write rollouts under `~/.codex/sessions`, so each file must belong to exactly one agent or history double-counts.

- A rollout is **local** when its `session_meta` payload names the `ollama` provider. The Codex adapter's `accept` gains the inverse condition.
- **Builder verifies first** (one real local session, then read the rollout): the exact field carrying the provider in `session_meta`. If no such field exists, fall back to "the first `turn_context` model is a catalog tag". The index and tailer currently decide from the first line only; the fallback would need them to look further, so confirm the field before building on it.
- The busy check's Codex rule ("rollout modified in the last 2 minutes") applies to local sessions too and reports the right agent name.

### Cost and meter

Local models cost nothing. Add the catalog tags to the bundled `pricing.json` with all prices `0` and the context windows above, so the meter shows `$0.00`, tokens, speed and context, and the menu never offers "Add a price" for them. The history comparison lists Local model as its own row.

## Non-interactive check

`supercoder --check-local` prints the same check table as plain text and exits `0` when the host is suitable, `1` when not. No prompts, nothing installed. `--json` gives the `checks`/`eligible`/`ok` object.

## Constraints

- Node ≥ 24, no new runtime dependencies (`os.totalmem`, `fs.statfsSync`, global `fetch`).
- The hub still writes nothing inside the project.
- All new decision logic is pure and unit-tested the way `menus.ts` and `busy.ts` are; I/O sits behind injected probes.

## Left to the builder

- Module layout (suggested: `src/local/{catalog,hostCheck,facts,ollama,setup}.ts`, `src/agents/local.ts`).
- Exact wording and column widths of the pages.
- How the Next menu's "Run this project in … now" lists two other agents instead of one.
- README section and help text.

## Verification

- Unit: `checkHost` over a matrix (8 GB Mac, 16 GB Mac, 128 GB Mac, Intel Mac, Linux no GPU, Linux 24 GB VRAM, low disk, no Codex); menu items before/after setup; local vs. Codex rollout attribution; launch args; `--check-local` exit codes.
- Linux is covered by unit tests only; no Linux host is available for a real run, and the README says the Linux path is untested.
- Real machine (this Mac: M5 Max, 128 GB, Ollama 0.40.5 installed but stopped, no models yet):
  - Setup pulls `gpt-oss:20b`, the smoke test passes, the row turns selectable.
  - A local session shows a moving meter at `$0.00` and appears in history as Local model; a Codex session afterwards is still attributed to Codex and still uses the OpenAI account.
  - **Offline proof:** with Wi-Fi off, a local session answers a prompt and edits a file.
  - **Privacy proof:** during a local session started with MCP servers, hooks and plugins temporarily disabled (`-c` overrides for the test only), the `codex` process holds connections to `127.0.0.1` only (`lsof -i -a -p <pid>`). If Codex itself opens anything else, find the config key that stops it or report it to the user before shipping. Then run once with the user's real config and list which of their MCP servers or hooks connect out, so the README sentence is accurate.
  - A server the hub started is gone after the session; a server that was already running is left running.
- Blocked path: fake facts of 8 GB RAM through an env override used only by tests, and confirm the page offers nothing but **Back to the menu** and no command was run.

## Verified on 2026-11-26

Measured on this Mac (M5 Max, 128 GB, Ollama 0.40.5, Codex CLI 0.167.0) with `gpt-oss:20b`.

- **Local rollouts are marked** by `session_meta.payload.model_provider == "ollama"` (Codex's own sessions say `"openai"`). `turn_context.model` is the launched tag including `:latest`.
- **Derived tag context is honoured.** `ollama ps` shows the Modelfile's `num_ctx` when Codex drives the model, and it overrides `OLLAMA_CONTEXT_LENGTH`.
- **Launch needs three things the design did not list:** the derived tag with an explicit `:latest` (without it Codex does not find the model and tries to pull it), `-c model_provider=ollama` (without it the turn fails with a provider mismatch), and `-c model_context_window=<runContext>` (so Codex compacts before the window overflows).
- **32K context does not work.** With the shared Codex home the prompt alone is 30–60K tokens (plugins and connectors), the tool definitions are cut off, and the model claims edits it never made. At 64K the same task succeeds. `gpt-oss:20b` therefore runs at 64K; it uses 13 GB at that size.
- **Inherited `model_reasoning_effort`** did not break the local model.
- **Connections:** with the shared `~/.codex`, the `codex` process held six TLS connections to `chatgpt.com` for the whole local session, with analytics, feedback and the update check switched off. With a clean, logged-out Codex home it held one connection, to `127.0.0.1:11434`, and the same task used 10.5K tokens instead of 131K.

## Decision changed after verification (2026-11-26)

Shown the connection result above, the user chose a **separate Codex home** for local sessions, replacing "Shared Codex home" in *The local agent*:

- Local sessions run with `CODEX_HOME=~/.config/supercoder/codex-local` (logged out, no plugins, no MCP servers, no global instructions). Regular Codex and `~/.codex` are untouched.
- Local rollouts are written under that home's `sessions/`, so they can never be confused with Codex's own; the shared-directory attribution rules in *Telling local sessions from Codex sessions* no longer apply.
- The sentence shown after setup and in the README becomes: "Local sessions use their own Codex settings: your Codex plugins, MCP servers and global instructions are not available in them."
- The privacy proof is the plain one: during a local session the `codex` process holds connections to `127.0.0.1` only.

## Real-machine verification (2026-11-26, built 0.3.0, driven through a pseudo-terminal)

- **Blocked path:** with memory faked to 8 GB the setup page shows `✗ Memory 8 GB (need 16 GB)`, the "nothing was installed" sentence and a single **Back to the menu** choice; nothing ran and no state was written. `--check-local` exits 1.
- **Setup:** with Ollama stopped and `gpt-oss:20b` on disk, setup started Ollama, built `supercoder-gpt-oss-20b`, passed the smoke test, wrote `local.json`; the row read `Local model gpt-oss:20b ● ready (offline)`; Ollama was not running afterwards.
- **Session:** the hub launched Codex on the local model; it created `hello.txt`. Meter: `local · gpt-oss:20b │ ctx 4.5k 7% │ in 4.5k out 169 │ ~$0.00`. History lists one `local` row at `~$0.00`. Ollama was not running after the hub exited.
- **Connections:** the hub-launched `codex` process held loopback connections only.
- **Resume:** `resume <session id>` after the local flags reopens the session.
- **Pre-existing server:** a server started by hand is reported `startedByHub: false` and is still running after `stop()`.
- **Remote host:** `OLLAMA_HOST=192.168.1.5:11434` → refused, nothing started.
- **Found and fixed:** Codex exits at once when `CODEX_HOME` names a folder that does not exist; the pre-launch check now creates it.
- **Not run:** the Wi-Fi-off test (it would have cut this session's own connection); a normal Codex session beside a local one (it would spend the user's OpenAI quota; the two write to different folders); `qwen3-coder:30b` and `gpt-oss:120b` were not downloaded or tried.
