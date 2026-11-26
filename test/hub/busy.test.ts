import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeLiveSessions, codexRecentActivity, findBusy, pidAlive, psStartMs, staleGitLock } from '../../src/hub/busy.js';
import { acquireHubLock, type ProcessProbe } from '../../src/store/lock.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sc-busy-')); dirs.push(d); return d; };

const T0 = Date.parse('2026-11-08T10:00:00Z');
const probe = (m: Record<number, number | null>): ProcessProbe => ({ alive: (pid) => pid in m, startMs: (pid) => m[pid] ?? null });
const claudeSession = (dir: string, pid: number, startedAt: number | string, cwd: string) =>
  writeFileSync(join(dir, `${pid}.json`), JSON.stringify({ pid, sessionId: 'abc', cwd, startedAt, status: 'busy' }));

function codexRollout(root: string, rel: string, cwd: string, mtimeMs: number): string {
  const first = JSON.parse(readFileSync('test/fixtures/codex.jsonl', 'utf8').split('\n')[0]) as { payload: { cwd: string } };
  first.payload.cwd = cwd;
  const file = join(root, rel);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(first) + '\n{"type":"turn_context"}\n');
  utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  return file;
}

describe('local model activity', () => {
  it('reports a recent rollout in the local Codex home as the local agent', () => {
    const codex = tmp();
    const local = tmp();
    codexRollout(local, '2026/11/08/rollout-a.jsonl', '/p/app', T0 - 30_000);
    const busy = findBusy({ dir: '/p/app', locksDir: tmp(), claudeSessionsDir: tmp(), codexSessionsDir: codex, localSessionsDir: local, probe: probe({}), nowMs: T0 });
    expect(busy).toEqual([{ agent: 'local', pid: null, sinceMs: T0 - 30_000, source: 'codex' }]);
  });
  it('reports Codex and the local model separately when both wrote recently', () => {
    const codex = tmp();
    const local = tmp();
    codexRollout(codex, '2026/11/08/rollout-a.jsonl', '/p/app', T0 - 10_000);
    codexRollout(local, '2026/11/08/rollout-b.jsonl', '/p/app', T0 - 20_000);
    const busy = findBusy({ dir: '/p/app', locksDir: tmp(), claudeSessionsDir: tmp(), codexSessionsDir: codex, localSessionsDir: local, probe: probe({}), nowMs: T0 });
    expect(busy.map((b) => b.agent).sort()).toEqual(['codex', 'local']);
  });
});

describe('process probe', () => {
  it('psStartMs reads this process\'s start time regardless of the user\'s locale, and null for a dead pid', () => {
    const saved = process.env.LC_ALL;
    process.env.LC_ALL = 'ko_KR.UTF-8';
    try {
      const start = psStartMs(process.pid);
      expect(start).not.toBeNull();
      expect(Math.abs((start as number) - (Date.now() - process.uptime() * 1000))).toBeLessThan(5000);
    } finally {
      if (saved === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = saved;
    }
    expect(psStartMs(2_000_000_000)).toBeNull();
  });
  it('pidAlive is true for this process and false for an impossible pid', () => {
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(2_000_000_000)).toBe(false);
  });
});

describe('claudeLiveSessions', () => {
  it('reports a Claude process whose session file names this folder and whose pid is alive with a matching start time', () => {
    const sessions = tmp();
    const project = tmp();
    claudeSession(sessions, 100, T0 - 3_600_000, project);
    claudeSession(sessions, 101, T0 - 60_000, '/somewhere/else');
    claudeSession(sessions, 102, T0 - 60_000, project); // pid gone
    claudeSession(sessions, 103, T0 - 60_000, project); // pid reused by an unrelated process
    claudeSession(sessions, 104, T0 - 120_000, project); // alive, start time unreadable: counted
    claudeSession(sessions, 105, 'yesterday', project); // alive, startedAt not a number: counted
    writeFileSync(join(sessions, '106.key'), 'not json');
    const p = probe({ 100: T0 - 3_600_000 + 1_500, 101: T0 - 60_000, 103: T0 + 5_000_000, 104: null, 105: T0 - 5000 });
    expect(claudeLiveSessions(sessions, project, p)).toEqual([
      { agent: 'claude', pid: 100, sinceMs: T0 - 3_600_000, source: 'claude' },
      { agent: 'claude', pid: 104, sinceMs: T0 - 120_000, source: 'claude' },
      { agent: 'claude', pid: 105, sinceMs: T0 - 5000, source: 'claude' },
    ]);
  });
  it('a missing sessions dir means nobody is running', () => {
    expect(claudeLiveSessions('/nope/sessions', '/p', probe({}))).toEqual([]);
  });
});

describe('codexRecentActivity', () => {
  it('reports a rollout for this folder written inside the window, ignoring other folders, old files and excluded files', () => {
    const root = tmp();
    const project = tmp();
    codexRollout(root, '2026/11/08/rollout-a.jsonl', project, T0 - 30_000);
    codexRollout(root, '2026/11/08/rollout-b.jsonl', '/other', T0 - 30_000);
    codexRollout(root, '2026/11/07/rollout-c.jsonl', project, T0 - 3_600_000);
    const mine = codexRollout(root, '2026/11/08/rollout-d.jsonl', project, T0 - 10_000);
    expect(codexRecentActivity(root, project, T0, 120_000, new Set([mine]))).toEqual([{ agent: 'codex', pid: null, sinceMs: T0 - 30_000, source: 'codex' }]);
  });
  it('a missing sessions dir means nobody is running', () => {
    expect(codexRecentActivity('/nope', '/p', T0, 120_000, new Set())).toEqual([]);
  });
});

describe('staleGitLock', () => {
  it('is true only when .git/index.lock exists', () => {
    const project = tmp();
    expect(staleGitLock(project)).toBe(false);
    mkdirSync(join(project, '.git'));
    expect(staleGitLock(project)).toBe(false);
    writeFileSync(join(project, '.git', 'index.lock'), '');
    expect(staleGitLock(project)).toBe(true);
  });
  it('follows a worktree\'s .git file to the real git dir', () => {
    const main = tmp();
    const wt = tmp();
    mkdirSync(join(main, '.git', 'worktrees', 'wt'), { recursive: true });
    writeFileSync(join(wt, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'wt')}\n`);
    expect(staleGitLock(wt)).toBe(false);
    writeFileSync(join(main, '.git', 'worktrees', 'wt', 'index.lock'), '');
    expect(staleGitLock(wt)).toBe(true);
  });
});

describe('findBusy', () => {
  it('merges hub locks, Claude sessions and Codex activity, one entry per agent with the hub lock preferred, and skips our own pid', () => {
    const locks = tmp();
    const claudeSessions = tmp();
    const codexSessions = tmp();
    const project = tmp();
    acquireHubLock(locks, project, 'claude', { pid: 500, now: new Date(T0 - 600_000) });
    claudeSession(claudeSessions, 501, T0 - 590_000, project); // the Claude that hub 500 launched
    codexRollout(codexSessions, '2026/11/08/rollout-x.jsonl', project, T0 - 20_000);
    const p = probe({ 500: T0 - 700_000, 501: T0 - 590_000 });
    const busy = findBusy({ dir: project, locksDir: locks, claudeSessionsDir: claudeSessions, codexSessionsDir: codexSessions, probe: p, nowMs: T0, selfPid: 999 });
    expect(busy).toEqual([
      { agent: 'claude', pid: 500, sinceMs: T0 - 600_000, source: 'hub' },
      { agent: 'codex', pid: null, sinceMs: T0 - 20_000, source: 'codex' },
    ]);
    expect(findBusy({ dir: project, locksDir: locks, claudeSessionsDir: '/nope', codexSessionsDir: '/nope', probe: p, nowMs: T0, selfPid: 500 })).toEqual([]);
  });
});
