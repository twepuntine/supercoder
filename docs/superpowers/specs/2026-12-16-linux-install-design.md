# Linux install fix (0.3.1) — design

Date: 2026-12-16. Size: small change.

## Intent

A colleague ran `npm install -g supercoder-cli` on an Ubuntu desktop and it failed. supercoder
already claims Linux support (`os` in `package.json`, README, the local-model Linux branch), but
nothing past unit tests has ever run on Linux. Make the install work on a stock Ubuntu desktop
and confirm the app actually runs there.

## What fails today

Reproduced on clean Ubuntu 24.04 (arm64) with Node 24.24.0:

```
gyp ERR! find Python ... Could not find any Python installation to use
gyp ERR! cwd .../supercoder-cli/node_modules/node-pty
```

`node-pty` 1.1.0 ships prebuilt binaries for macOS and Windows only. On Linux its install script
falls back to `node-gyp rebuild`, which needs `python3`, `make` and `g++`. Stock Ubuntu has none.

## Goals

- `npm install -g supercoder-cli` succeeds on stock Ubuntu 24.04, x64 and arm64, with only
  Node 24 installed. No compiler, no Python.
- supercoder starts on Linux and can launch a child program in its pseudo-terminal with the
  meter line painted.
- No regression on macOS: full test suite passes.

## Non-goals

- Standalone binaries, `.deb`, AppImage, or any install path other than npm.
- Alpine/musl. No prebuilt binary exists for it; it keeps compiling from source.
- Windows.
- Verifying the local-model path on a real Linux GPU host. No such host is available; that path
  stays unit-tested only and the README keeps saying so.

## Anti-goal

A Linux fix that changes behaviour for existing Mac users.

## Approaches

1. **`node-pty` 1.2.0-beta.19, pinned exactly — chosen.** The official package; this version
   ships prebuilds for linux-x64 and linux-arm64 alongside darwin and win32. No import changes.
   Trade-off: it is a beta, so it is pinned (no `^`) and the full suite is re-run on both
   platforms.
2. `@lydell/node-pty` fork. Same prebuilds, no install script. Rejected: third-party maintainer
   and an import rename for no gain over 1.
3. Keep 1.1.0 and document `sudo apt install python3 build-essential`. Rejected: every Linux
   user still hits the wall.

The user picked 1.

## Design

- `package.json`: `"node-pty": "1.2.0-beta.19"` (exact), version `0.3.1`. Refresh the lockfile.
- `src/pty/runner.ts` `ensureSpawnHelperExecutable`: check that the helper path
  (`prebuilds/<platform>-<arch>/spawn-helper`) still matches the 1.2.0 layout on macOS and on
  Linux; adjust the path and the comment if it moved. Keep it best-effort.
- Linux verification, in an Ubuntu 24.04 container with only Node 24 added:
  1. `npm pack` the working tree, `npm install -g` the tarball. Must succeed with no toolchain.
  2. `supercoder --version` / help runs.
  3. Run the test suite in the container, including the pty integration test
     (`test/pty/runner.int.test.ts`).
  4. Repeat the install for the other CPU architecture (x64 under emulation) if the container
     host allows it; otherwise state that it was not run.
- Fix whatever Linux-only failures the verification turns up, each with a test. If a failure is
  larger than a small fix, stop and report it rather than growing this change.
- README: replace the "Linux builds it on install" sentence with the prebuilt-binary fact, note
  musl still compiles, and update the "has not been run on a real Linux host" line to say
  exactly what was and was not run.

## Left to the builder

- Whether the spawn-helper function needs any change at all.
- How the container test is scripted. It is a one-off verification, not a CI job.

## Out of this change

Publishing 0.3.1 to npm and pushing to GitHub are separate, user-triggered steps. The
uncommitted meter/status-line edits on `main` are not part of this work and are left untouched.
