# supercoder

One terminal for **Codex CLI**, **Claude Code** and a **local open-source model**, with the meter running.

`supercoder` launches the agent you pick inside the project you pick, keeps a one-row live meter on the last line of your terminal while it runs, and shows what every session in that folder cost when it exits. Numbers come from the agents' own session logs, never from the screen.

```
 my-project │ claude · Fable 5.1 │ ctx 115.2k 12% │ in 34  out 110  cache 115.2k │ ~$0.33 +$0.12 │ turn 6.7s · 17 tok/s │ up 26s
```

```
 Session  claude · Fable 5.1 · 30s · 1 turn (41% thinking)
          in 34 · out 110 · cache 115.2k · ~$0.33 · avg turn 6.7s · 17 tok/s · id 04c62678

 sc-e2e — every session logged here · today ~$0.71 · 7 days ~$0.71 · all ~$0.71
  agent    model         sess      in   out    cache      est.$   avg turn   tok/s
  claude   Fable 5.1        2      68   219   230.4k     ~$0.71       6.4s      17
  codex    GPT-6 Astra      3   72.2k   120    34.8k   no price       4.3s       9
  — no price for gpt-6-astra · "Add a price" in the menu writes ~/.config/supercoder/pricing.json
  est.$ = API-equivalent at list price (as of 2026-11-07); on a subscription it is a comparison figure, not a bill
```

## Install

Requirements: Node 24+, macOS or Linux, and `codex` and/or `claude` on your `PATH` (both agents are themselves Node tools, so Node is already there).

From npm (the package is `supercoder-cli`; the bare name `supercoder` on npm is an unrelated project):

```bash
npm install -g supercoder-cli    # or:  npx supercoder-cli   (the command is `supercoder`)
```

From a clone:

```bash
npm install && npm run build && npm link     # puts `supercoder` on your PATH
```

`npm pack` produces the publishable tarball (`dist/`, `pricing.json`, `README.md`; ~87 kB). `prepublishOnly` runs typecheck, tests and the build. The only native dependency is `node-pty`, pinned to `1.2.0-beta.19`, which ships prebuilt binaries for macOS, Linux (x64 and arm64, glibc) and Windows, so a normal Linux install needs no compiler. Alpine and other musl systems still build it on install (needs `python3` and a C++ toolchain). `scripts/verify-linux.sh` repeats the Linux install check in a clean Ubuntu container.

### Windows

Not supported yet. The pieces that would need work: the launcher uses POSIX `which` and a POSIX pseudo-terminal model (node-pty's ConPTY backend behaves differently on resize and alt-screen), the output filter assumes xterm sequences (fine in Windows Terminal, not in the legacy console), and the agents' log locations and session formats on Windows have not been checked. Running inside WSL works like Linux.

## Use

```
supercoder                       project menu; "This folder" is first when you are inside a project
supercoder .                     agent menu for the current folder (any path works, ~ expands)
supercoder codex                 launch Codex here;  supercoder ~/Projects/app claude
supercoder -- --model opus       everything after -- goes to the agent
supercoder --history [dir]       print the folder's history and exit   (--json for the raw records)
supercoder --export csv [dir]    session records to stdout (csv or json)
supercoder local                 launch the local open-source model here (after setup from the menu)
supercoder --check-local         can this machine run a local model? exit 0 = yes, 1 = no  (--json for the raw result)
supercoder --help | --version
```

Inside the hub: folder prompts complete as you type (`~` works, **Tab** completes, a trailing `/` descends). The agent menu offers **Show history** (last 10 sessions with dates and first prompts) and **Add a price** for any model the table cannot price. After a session the **Next** menu offers **Resume this session**, **Run … again**, **Run this project in the other agent now**, Switch agent, Show history, Change project.

## Local model

The agent menu has a third entry, **Local model**: an open-source model that runs entirely on your machine, for working offline, keeping code private and avoiding API cost. Claude Code and Codex stay in the same menu, so you can switch back to a frontier model at any launch.

Choose **Set up local model…** in the agent menu. supercoder checks the machine first and prints each requirement with a pass or fail:

```
 Local model — checking this machine

  ✓ Platform   macOS on Apple Silicon
  ✓ Memory     128 GB                  (need 16 GB)
  ✓ Free disk  537 GB                  (need 18 GB for gemma4:12b)
  ✓ Codex CLI  0.167.0
  ✓ Ollama     0.40.5                  (not running; supercoder starts it when needed)
```

If any hard requirement fails, setup stops there and installs nothing. `supercoder --check-local` prints the same table without the menu.

| Requirement | Minimum |
|---|---|
| Platform | Apple Silicon Mac, or Linux with an NVIDIA or AMD GPU. Intel Macs and CPU-only Linux are not supported. |
| Memory | 16 GB (unified memory on a Mac, VRAM of one GPU on Linux) |
| Free disk | the model's download plus 10 GB (18 GB for the smallest model) |
| Codex CLI | installed; no login needed |

| Model | Download | Needs (Mac / Linux VRAM) |
|---|---|---|
| `gemma4:12b` | 8 GB | 16 GB / 16 GB |
| `gpt-oss:20b` | 14 GB | 16 GB / 16 GB |
| `qwen3-coder:30b` | 19 GB | 32 GB / 24 GB |
| `gemma4:31b` | 20 GB | 32 GB / 24 GB |
| `qwen4:35b-a3b` | 37 GB | 64 GB / 48 GB |
| `gpt-oss:120b` | 65 GB | 96 GB / 80 GB |

Setup then installs [Ollama](https://ollama.com) if it is missing (it shows the command and asks first), downloads the model you pick, and asks it one question to prove it works. The memory figures for every model but `gpt-oss:20b` are estimates, and the Qwen 4 and Gemma 4 entries have not been run through a full session yet.

How it runs:

- A local session is Codex CLI driving the model through Ollama on `127.0.0.1`. The meter shows tokens, speed and context; cost is `$0.00`.
- Local sessions use their own Codex settings: your Codex plugins, MCP servers and global instructions are not available in them. They run from a separate, logged-out Codex home (`~/.config/supercoder/codex-local`), so nothing from your Codex account is loaded and your `~/.codex` is never changed.
- supercoder starts Ollama when a local session needs it and stops it afterwards. A server that was already running is left alone.
- If `OLLAMA_HOST` points anywhere but this machine, the Local model entry refuses to launch.
- Arguments that would change the model or provider (`-m`, `--oss`, `--profile`, `-c model…`) are refused for local sessions.
- To switch models choose **Change local model…**. To delete a downloaded model: `ollama rm <tag>`.
- The list of models ships with supercoder. **Check for new local models…** downloads the current list from this repository (`local-models.json` on `main`) and keeps it in `~/.config/supercoder/local-models.json`, so a newly added model can be set up without upgrading. It runs only when you choose it, and it is the only time supercoder itself contacts the internet. Delete that file to go back to the shipped list.

On Linux, install and the full test suite have been run on Ubuntu 24.04 in a container on a Mac (arm64 natively, x64 under emulation), not on a physical Linux desktop. The local-model path there (GPU detection, Ollama, the model itself) is covered by unit tests only and has not been run on a real Linux GPU host.

## What the numbers mean

- **Turn** = one of your prompts through to the final answer, tool calls included, for both agents.
- **turn 6.7s / avg turn** = wall time of a turn. It includes tool runs and any permission prompt you had to answer, so it is a measure of *waiting*, not model speed. **tok/s** = output tokens over that time.
- **in** = uncached input tokens; **cache** = cache reads + writes; **ctx 115.2k 12%** = tokens the last turn sent, and how much of the model's context window that is.
- **~$** = *estimated API-equivalent* cost at list price, summed per turn at that turn's model. `~$1.84+` means part of the work had no price. `no price` means none of it did. Both agents are usually billed through a subscription, so treat it as a comparison figure.
- **+$0.12** flashes for five seconds after each turn: what that turn cost.
- **(41% thinking)** = share of output tokens that were reasoning.
- A **bell** rings once when the cost crosses your budget, and once when a turn longer than `longTurnSeconds` finishes.

## Two agents on one folder

Agents launched from the hub run one at a time, and the hub never writes inside your project (it only ever creates a new project's folder and `git init`). Before every launch it also checks whether something else is already working in the folder: another supercoder (a lock under `~/.config/supercoder/locks/`), a Claude Code process whose own session marker names the folder, or a Codex log for the folder written in the last two minutes. If it finds one, you see who it is and how long it has been running, and the default answer is **Back to the menu**; **Launch anyway** is there when you know it is safe. Hub state files are written atomically, so two hubs finishing at the same instant cannot corrupt the cache. If a session leaves `.git/index.lock` behind (a git command was interrupted), the Next menu says so; supercoder never deletes it.

## Config `~/.config/supercoder/config.json`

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
Every key is optional. `extraArgs` are added to every launch of that agent; `barStyle` is `inverse` or `dim`; `ascii` swaps the box-drawing glyphs.

## Prices `~/.config/supercoder/pricing.json`

Bundled prices live in `pricing.json` (USD per 1M tokens, matched by the longest key that prefixes the model id, with a display `name` and `contextWindow`). Override or add a model:

```json
{ "gpt-6-astra": { "input": 1.25, "output": 10, "cacheRead": null, "cacheWrite": null } }
```

`cacheRead: null` falls back to 10% of input. `cacheWrite: null` falls back to 1.25× input for `claude-*` models and 0 for everything else (OpenAI does not bill cache writes). The "Add a price" menu action writes this file for you.

## Where state lives

`~/.config/supercoder/`: `projects.json` (recent projects), `index.json` (cache of parsed sessions, rebuilt automatically when prices change), `config.json`, `pricing.json`, `local.json` (which local model is set up), `local-models.json` (the model list, once you have checked for new models) and `codex-local/` (the Codex home local sessions use). Delete the folder to start fresh. The agents' own logs under `~/.claude` and `~/.codex` are only ever read.

## Notes

- The bar needs 60 columns for the full form, 40 for the short form (`claude 34/110 ~$0.33`), and hides below that.
- Codex clears the screen on resize; the bar reappears within 50 ms.
- On macOS, if `node-pty` fails with `posix_spawnp failed`, its prebuilt helper lost its execute bit during install; supercoder fixes that on first launch.
