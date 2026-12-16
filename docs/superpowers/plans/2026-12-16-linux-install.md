# Linux Install Fix (0.3.1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm install -g supercoder-cli` works on stock Ubuntu 24.04 with only Node 24, and supercoder is shown to run there.

**Architecture:** Swap the one native dependency to a version that ships prebuilt Linux binaries, then verify the packed tarball in a clean Ubuntu container and fix what that turns up.

**Tech Stack:** TypeScript, Node 24, node-pty, vitest, Docker (via Colima) for the Ubuntu check.

**Spec:** `docs/superpowers/specs/2026-12-16-linux-install-design.md`

## Global Constraints

- `node-pty` is pinned to exactly `1.2.0-beta.19` (no `^` or `~`).
- Package version becomes `0.3.1`.
- No behaviour change for macOS users; the full suite passes on macOS.
- npm is the only install path. No Alpine/musl, no Windows.
- The uncommitted edits on `main` (`README.md`, `src/meter.ts`, `src/pty/statusLine.ts`, `src/session.ts`, `test/meter.test.ts`, `test/pty/statusLine.test.ts`) are not part of this work: never stage, commit, revert or stash them. Stage files by explicit path and, for `README.md`, by hunk.
- No `npm publish`, no `git push`.
- A Linux failure larger than a small fix stops the work and is reported.

## Review Focus

- npm run with `--ignore-scripts`: the prebuilt binary must still load on Linux (it is inside the package, not fetched by a script). Checked in Task 2.
- x64 Linux, not just the arm64 the Mac host runs natively. Checked in Task 2 under emulation, or reported as not run.
- A child killed by a signal on Linux: exit reporting must match macOS. Covered by the existing `test/pty/exitCode.test.ts` and `runner.int.test.ts`, run on Linux in Task 2.
- No `spawn-helper` on Linux: `ensureSpawnHelperExecutable` must return quietly. Pinned by a test in Task 1.
- Running as root in the container versus a normal user on a desktop: the install is repeated as a non-root user with a user-level npm prefix in Task 2.

---

### Task 1: Pin node-pty 1.2.0-beta.19 and bump to 0.3.1

Facts already established: the 1.2.0-beta.19 tarball contains `prebuilds/{darwin,linux,win32}-{arm64,x64}/pty.node`; `spawn-helper` exists only under the two `darwin-*` folders, at the same path 1.1.0 used. So `ensureSpawnHelperExecutable` needs no path change.

**Files:**
- Modify: `package.json` (dependency, version), `package-lock.json`
- Modify: `src/pty/runner.ts:28-31` (comment only)
- Test: `test/pty/spawnHelper.test.ts` (create)

- [ ] **Step 1: Branch.** `git switch -c linux-install` (the uncommitted edits ride along untouched).

- [ ] **Step 2: Write the test** in `test/pty/spawnHelper.test.ts`:

```ts
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { accessSync, constants, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ensureSpawnHelperExecutable } from '../../src/pty/runner.js';

const require = createRequire(import.meta.url);
const pkgDir = dirname(require.resolve('node-pty/package.json'));
const prebuilt = join(pkgDir, 'prebuilds', `${process.platform}-${process.arch}`);

describe('node-pty prebuilt binary', () => {
  it('ships a prebuilt binary for this platform', () => {
    expect(existsSync(join(prebuilt, 'pty.node'))).toBe(true);
  });

  it('leaves the spawn helper executable where one exists, and does nothing where none does', () => {
    expect(() => ensureSpawnHelperExecutable()).not.toThrow();
    const helper = join(prebuilt, 'spawn-helper');
    if (process.platform === 'darwin') expect(existsSync(helper)).toBe(true);
    if (existsSync(helper)) expect(() => accessSync(helper, constants.X_OK)).not.toThrow();
  });
});
```

- [ ] **Step 3: Run it on macOS.** `npx vitest run test/pty/spawnHelper.test.ts` — expected PASS on macOS already (1.1.0 has darwin prebuilds); the first test is the one that fails on Linux with 1.1.0 and is run there in Task 2.

- [ ] **Step 4: Change the dependency.** `npm install --save-exact node-pty@1.2.0-beta.19`, then `npm version 0.3.1 --no-git-tag-version`. Confirm `package.json` reads `"node-pty": "1.2.0-beta.19"`.

- [ ] **Step 5: Update the comment** above `ensureSpawnHelperExecutable` to say the helper exists only in the macOS prebuilds and Linux has none.

- [ ] **Step 6: Verify on macOS.** `npm run typecheck && npm test` — expected: all pass. A failure in `test/meter.test.ts` or `test/pty/statusLine.test.ts` belongs to the user's uncommitted edits: confirm with `git stash`-free means (run the same test on a clean `git worktree` of `main`) and report it, do not fix it here.

- [ ] **Step 7: Commit.**

```bash
git add package.json package-lock.json src/pty/runner.ts test/pty/spawnHelper.test.ts \
  docs/superpowers/specs/2026-12-16-linux-install-design.md docs/superpowers/plans/2026-12-16-linux-install.md
git commit -m "fix(install): pin node-pty 1.2.0-beta.19 for prebuilt Linux binaries (0.3.1)"
```

### Task 2: Verify on Ubuntu and fix what turns up

**Files:**
- Create: `scripts/verify-linux.sh` (kept in the repo so the check can be repeated; not in the published `files`)
- Modify: whatever a Linux-only failure requires, each with a test beside the existing ones

**Interfaces:**
- Consumes: the committed tree from Task 1.

- [ ] **Step 1: Write `scripts/verify-linux.sh`.** Usage: `scripts/verify-linux.sh [linux/arm64|linux/amd64]`. It must, on the host, export the committed tree (`git archive HEAD`) to a temp dir (so the user's uncommitted edits are excluded), then `docker run --rm --platform "$1" ubuntu:24.04` with that dir mounted read-only, and inside the container, with `set -euo pipefail`:
  1. install only `curl ca-certificates xz-utils`, then the latest Node 24 tarball from nodejs.org for the container's arch;
  2. assert `python3`, `make` and `g++` are all absent (fail if any is present — the check is meaningless otherwise);
  3. copy the tree to a writable dir, `npm ci`, `npm run build`, `npm pack`;
  4. as root: `npm install -g ./supercoder-cli-0.3.1.tgz`, then `supercoder --version` prints `0.3.1`;
  5. as a new non-root user with `npm config set prefix ~/.npm-global`: `npm install -g --ignore-scripts` the same tarball, then `supercoder --version` prints `0.3.1`, and a one-line `node -e` from the installed package dir that `require`s `node-pty` and spawns `/bin/echo ok` through it, printing `ok`;
  6. `npm test` in the tree (includes `test/pty/runner.int.test.ts` and `spawnHelper.test.ts`);
  7. print `VERIFY-LINUX OK <arch>` as the last line.

- [ ] **Step 2: Run arm64.** `scripts/verify-linux.sh linux/arm64` — expected last line `VERIFY-LINUX OK arm64`.

- [ ] **Step 3: Run x64.** `scripts/verify-linux.sh linux/amd64` — expected `VERIFY-LINUX OK x64`. If emulation is unavailable or the run fails for emulation reasons (not product reasons), record the exact output and report x64 as not verified.

- [ ] **Step 4: Fix Linux-only failures.** For each: write a failing test that reproduces it (runs on Linux; must not break macOS), fix, re-run Steps 2-3 and `npm test` on macOS. Stop and report if a fix is not small.

- [ ] **Step 5: Commit.** `git add scripts/verify-linux.sh <files fixed>`; message `test(linux): container install and suite check` (plus one `fix(linux): …` commit per fix).

### Task 3: README

**Files:**
- Modify: `README.md:39` (packaging sentence), `README.md:103` (Linux-verification line), `README.md:153` (troubleshooting line)

`README.md` already has one uncommitted user edit. Edit only the lines below and stage with `git add -p README.md`, taking only this task's hunks.

- [ ] **Step 1: Line 39.** Replace the last sentence with: the only native dependency is `node-pty`, pinned to `1.2.0-beta.19`, which ships prebuilt binaries for macOS, Linux (x64, arm64, glibc) and Windows; Alpine/musl still compiles it on install and needs `python3` and a C++ toolchain. Update the tarball size if `npm pack` reports a different one.
- [ ] **Step 2: Line 103.** State exactly what Task 2 ran: install and full test suite on Ubuntu 24.04 in a container, for each architecture that passed; the local-model path (GPU detection, Ollama) has still not been run on a real Linux GPU host.
- [ ] **Step 3: Line 153.** Say the `posix_spawnp failed` note applies to macOS.
- [ ] **Step 4: Commit.** `git add -p README.md`; `git commit -m "docs: Linux install notes for 0.3.1"`. Confirm with `git status` that the six originally modified files still show as modified and unstaged.
