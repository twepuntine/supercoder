# supercoder

One terminal for **Codex CLI** and **Claude Code**, with the meter running.

`supercoder` asks which project you're working on (new or existing), shows which agents are installed and logged in, and launches the one you pick inside that project. Folder prompts complete as you type: `~` works, matching directories are listed, **Tab** completes the highlighted one (a trailing `/` descends into it), Enter accepts. While the agent runs, the last row of your terminal shows a live meter fed from the agent's own session logs:

```
 codex · gpt-6-astra │ myapp │ ⏱ 14:22 │ in 48.2k  out 6.1k  cache 31.0k │ ~$0.47 │ last 3.8s · 41 tok/s
```

When the agent exits you're back in the hub with a summary of that session and a per-agent comparison of **every** session ever logged for that folder, whether or not it was started through the hub.

```
 Session: claude · claude-fable-5-1 · 00:23 · 1 turn · in 34 / out 109 / cache 115.2k · ~$0.38 · avg 6.2s · 18 tok/s

 myapp  — every session logged for this folder
  agent    model              sess   tokens    est.$   avg lat   tok/s
  claude   claude-fable-5-1      3   212.0k   ~$1.84      4.1s      52
  codex    gpt-6-astra           2    96.0k        —      3.6s      44
  — no price for gpt-6-astra; add one to ~/.config/supercoder/pricing.json
```

## Install

Requires Node 24+, macOS (Linux should work), and at least one of `codex` and `claude` on your `PATH`.

```bash
npm install
npm run build
npm link        # puts `supercoder` on your PATH
supercoder
```

For development: `npm run dev`, `npm test`, `npm run typecheck`.

## How the numbers are produced

- **Turn** = one of your prompts through to the final answer, tool calls included, for both agents.
- **Tokens** come from the agents' logs: `~/.codex/sessions/**/*.jsonl` and `~/.claude/projects/<project>/**/*.jsonl`. Nothing is scraped from the screen and nothing is written into those directories.
- **in** is *uncached* input for both agents; cache reads and writes are shown separately.
- **Latency** is wall time per turn; **tok/s** is output tokens over that time. The bar shows the last turn, summaries show averages.
- **Cost** is an *estimated API-equivalent* at list prices (`~$`). Both agents are usually billed through a subscription, so treat it as a comparison figure, not an invoice.

## Adding or changing a price

Prices live in `pricing.json` (USD per 1M tokens) and are matched by the longest key that is a prefix of the model id. To override or add one, create `~/.config/supercoder/pricing.json`:

```json
{
  "gpt-6-astra": { "input": 1.25, "output": 10, "cacheRead": null, "cacheWrite": null }
}
```

`null` cache prices fall back to 0.1× (read) and 1.25× (write) the input price. A model with no `input`/`output` price shows `—` and a footnote.

## Where state lives

`~/.config/supercoder/` holds `projects.json` (recent projects), `index.json` (a cache of parsed sessions keyed by file size and mtime) and your optional `pricing.json`. Delete the folder to start fresh.

## Notes

- The meter row is hidden when the terminal is narrower than 60 columns.
- Codex clears the screen on resize; the bar reappears within 50 ms.
- If `node-pty` fails with `posix_spawnp failed`, its prebuilt helper lost its execute bit during install; supercoder fixes that automatically on first launch.
