# supercoder — busy check and atomic state (v0.2.1)

**Question answered:** how does the hub prevent locks or file corruption when switching agents on the same project?

## What already held
- Agents launched from the hub run strictly one after another; the hub waits for the PTY child to exit before showing a menu.
- The hub never writes inside the project (new-project `mkdir` + `git init` excepted). Agent logs are read-only.
- The agents keep separate state (`~/.claude`, `~/.codex`), so switching cannot damage either one's store.

## Gaps closed
1. **Hub state written atomically.** `writeFileAtomic` (temp file beside the target, then rename) is used for `index.json`, `projects.json` and the price override. Two hubs finishing at once can no longer tear the cache.
2. **Busy check before every launch** (`findBusy`), one entry per agent, in priority order:
   - **another supercoder**: `~/.config/supercoder/locks/<project-slug>.json` `{pid, agent, dir, startedMs}` written while an agent runs, released after; stale when the pid is gone or its process started more than 10 s after the lock (pid reuse). Checked with `ps -o lstart= -p`.
   - **Claude Code started anywhere**: `~/.claude/sessions/<pid>.json` carries `cwd` and `startedAt`; live when the pid exists and its start time matches `startedAt` within 10 s. (lsof by cwd does not work: Claude Code chdirs to `$HOME` and its process name is its version string.)
   - **Codex started anywhere**: no pid file exists, so a rollout for this cwd modified within the last 2 minutes counts as "probably running"; the hub's own sessions from this run are excluded.
   The warning page names each agent, how it was seen and how long ago; choices are **Back to the menu** (default) and **Launch anyway**.
3. **Interrupted git**: after a session, if `.git/index.lock` exists the Next page says so. Never deleted by the hub.

## Still not covered
- A Codex session idle at its prompt for more than two minutes is invisible (it writes nothing). An agent on another machine sharing the folder is invisible.
- Windows: `ps -o lstart=` is POSIX; the check degrades to "nothing found" where `ps` fails.

## Verification
- Unit: `test/store/atomicWrite.test.ts`, `test/store/lock.test.ts`, `test/hub/busy.test.ts`, busy cases in `test/hub/menus.test.ts` and `test/config.test.ts`.
- Real machine: `findBusy` on this repo while a Claude Code session is open reports `{agent: claude, pid, source: claude}` in ~13 ms; on a quiet folder it reports nothing.
- Screen: `supercoder . claude` inside a folder with a live Claude Code shows the warning page; Enter returns to the agent menu without launching.
