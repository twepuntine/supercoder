import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { codexAdapter } from '../agents/codex.js';
import type { AgentId } from '../agents/types.js';
import { readFirstLine } from '../metrics/tailer.js';
import { PID_REUSE_TOLERANCE_MS, readHubLock, type ProcessProbe } from '../store/lock.js';
import { projectKey } from '../store/projectKey.js';

/** Something else that is, or very probably is, working in the project folder right now. */
export interface BusyAgent {
  agent: AgentId;
  pid: number | null;
  sinceMs: number | null;
  /** hub = another supercoder's lock; claude = Claude Code's own per-process session file; codex = a rollout written moments ago. */
  source: 'hub' | 'claude' | 'codex';
}

/** Start time of a process in ms since epoch, or null when it cannot be read (no such pid, no usable `ps`, odd format). */
export function psStartMs(pid: number): number | null {
  // LC_ALL=C: `ps` localizes lstart, and only the C form ("Sat Nov  7 09:24:07 2026") parses reliably.
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  if (r.error || r.status !== 0) return null;
  const s = (r.stdout ?? '').trim();
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

/** Does a process with this pid exist? EPERM means it exists but belongs to someone else. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export const realProbe: ProcessProbe = { alive: pidAlive, startMs: psStartMs };

/** Claude Code writes ~/.claude/sessions/<pid>.json with its cwd while it runs; stale files from dead pids are common. */
export function claudeLiveSessions(sessionsDir: string, dir: string, probe: ProcessProbe): BusyAgent[] {
  const key = projectKey(dir);
  let names: string[];
  try {
    names = readdirSync(sessionsDir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out: BusyAgent[] = [];
  for (const name of names) {
    let v: { pid?: unknown; cwd?: unknown; startedAt?: unknown };
    try {
      v = JSON.parse(readFileSync(join(sessionsDir, name), 'utf8')) as typeof v;
    } catch {
      continue;
    }
    if (typeof v.pid !== 'number' || typeof v.cwd !== 'string' || projectKey(v.cwd) !== key) continue;
    if (!probe.alive(v.pid)) continue;
    const start = probe.startMs(v.pid);
    const recorded = typeof v.startedAt === 'number' ? v.startedAt : null;
    if (start !== null && recorded !== null && Math.abs(start - recorded) > PID_REUSE_TOLERANCE_MS) continue; // pid reused
    out.push({ agent: 'claude', pid: v.pid, sinceMs: recorded ?? start, source: 'claude' });
  }
  return out.sort((a, b) => (a.pid ?? 0) - (b.pid ?? 0));
}

function walk(dir: string, out: string[]): void {
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
}

/**
 * Codex leaves no pid file, so the best signal is a rollout for this folder modified within `windowMs`.
 * Files in `exclude` (the sessions this hub itself just ran) are ignored. At most one entry, the newest.
 * Local-model sessions are Codex writing into its own home, so the same rule covers them under `agent`.
 */
export function codexRecentActivity(sessionsDir: string, dir: string, nowMs: number, windowMs: number, exclude: Set<string>, agent: AgentId = 'codex'): BusyAgent[] {
  const key = projectKey(dir);
  const files: string[] = [];
  walk(sessionsDir, files);
  let newest: number | null = null;
  for (const file of files) {
    if (exclude.has(file)) continue;
    let mtime: number;
    try {
      mtime = Math.round(statSync(file).mtimeMs);
    } catch {
      continue;
    }
    if (nowMs - mtime > windowMs) continue;
    const first = readFirstLine(file);
    if (first === null) continue;
    const cwd = codexAdapter.sessionCwd(first);
    if (cwd === null || projectKey(cwd) !== key) continue;
    if (newest === null || mtime > newest) newest = mtime;
  }
  return newest === null ? [] : [{ agent, pid: null, sinceMs: newest, source: 'codex' }];
}

/** A git command was interrupted in this project and left its lock behind. We only report it. */
export function staleGitLock(dir: string): boolean {
  let gitDir = join(dir, '.git');
  try {
    if (statSync(gitDir).isFile()) {
      // a worktree or submodule: ".git" is a file holding "gitdir: <path>"
      const m = /^gitdir:\s*(.+)\s*$/m.exec(readFileSync(gitDir, 'utf8'));
      if (!m) return false;
      gitDir = isAbsolute(m[1]) ? m[1] : join(dir, m[1]);
    }
  } catch {
    return false;
  }
  return existsSync(join(gitDir, 'index.lock'));
}

export interface FindBusyOpts {
  dir: string;
  locksDir: string;
  claudeSessionsDir: string;
  codexSessionsDir: string;
  /** Rollouts of local-model sessions (their own Codex home); omitted = not checked. */
  localSessionsDir?: string;
  probe: ProcessProbe;
  nowMs: number;
  /** How recent a Codex rollout write counts as activity. Default 2 minutes. */
  windowMs?: number;
  selfPid?: number;
  /** Rollout files this hub itself produced in the current run. */
  exclude?: Set<string>;
}

/** Everything working in `dir` right now, one entry per agent; another supercoder's lock wins over the agent's own marker. */
export function findBusy(o: FindBusyOpts): BusyAgent[] {
  const selfPid = o.selfPid ?? process.pid;
  const out: BusyAgent[] = [];
  const hub = readHubLock(o.locksDir, o.dir, o.probe);
  if (hub && hub.pid !== selfPid) out.push({ agent: hub.agent, pid: hub.pid, sinceMs: hub.startedMs, source: 'hub' });
  const add = (xs: BusyAgent[]) => {
    for (const x of xs) if (!out.some((y) => y.agent === x.agent)) out.push(x);
  };
  add(claudeLiveSessions(o.claudeSessionsDir, o.dir, o.probe));
  add(codexRecentActivity(o.codexSessionsDir, o.dir, o.nowMs, o.windowMs ?? 120_000, o.exclude ?? new Set()));
  if (o.localSessionsDir) add(codexRecentActivity(o.localSessionsDir, o.dir, o.nowMs, o.windowMs ?? 120_000, o.exclude ?? new Set(), 'local'));
  return out;
}
