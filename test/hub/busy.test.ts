import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeLiveSessions, codexRecentActivity, findBusy, staleGitLock } from '../../src/hub/busy.js';
import { acquireHubLock } from '../../src/store/lock.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sc-busy-')); dirs.push(d); return d; };

const T0 = Date.parse('2026-11-08T10:00:00Z');
const claudeSession = (dir: string, pid: number, startedAt: number, cwd: string) =>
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

describe('claudeLiveSessions', () => {
  it('reports a Claude process whose session file names this folder and whose pid is alive with a matching start time', () => {
    const sessions = tmp();
    const project = tmp();
    claudeSession(sessions, 100, T0 - 3_600_000, project);
    claudeSession(sessions, 101, T0 - 60_000, '/somewhere/else');
    claudeSession(sessions, 102, T0 - 60_000, project); // pid gone
    claudeSession(sessions, 103, T0 - 60_000, project); // pid reused by an unrelated process
    writeFileSync(join(sessions, '104.key'), 'not json');
    const psStart = (pid: number) => ({ 100: T0 - 3_600_000 + 1_500, 101: T0 - 60_000, 103: T0 + 5_000_000 } as Record<number, number>)[pid] ?? null;
    expect(claudeLiveSessions(sessions, project, psStart)).toEqual([{ agent: 'claude', pid: 100, sinceMs: T0 - 3_600_000, source: 'claude' }]);
  });
  it('a missing sessions dir means nobody is running', () => {
    expect(claudeLiveSessions('/nope/sessions', '/p', () => null)).toEqual([]);
  });
});

describe('codexRecentActivity', () => {
  it('reports a rollout for this folder written inside the window, ignoring other folders, old files and excluded files', () => {
    const root = tmp();
    const project = tmp();
    const live = codexRollout(root, '2026/11/08/rollout-a.jsonl', project, T0 - 30_000);
    codexRollout(root, '2026/11/08/rollout-b.jsonl', '/other', T0 - 30_000);
    codexRollout(root, '2026/11/07/rollout-c.jsonl', project, T0 - 3_600_000);
    const mine = codexRollout(root, '2026/11/08/rollout-d.jsonl', project, T0 - 10_000);
    expect(codexRecentActivity(root, project, T0, 120_000, new Set([mine]))).toEqual([{ agent: 'codex', pid: null, sinceMs: T0 - 30_000, source: 'codex' }]);
    expect(live).toBeTruthy();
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
    const psStart = (pid: number) => ({ 500: T0 - 700_000, 501: T0 - 590_000 } as Record<number, number>)[pid] ?? null;
    const busy = findBusy({ dir: project, locksDir: locks, claudeSessionsDir: claudeSessions, codexSessionsDir: codexSessions, psStart, nowMs: T0, selfPid: 999 });
    expect(busy).toEqual([
      { agent: 'claude', pid: 500, sinceMs: T0 - 600_000, source: 'hub' },
      { agent: 'codex', pid: null, sinceMs: T0 - 20_000, source: 'codex' },
    ]);
    expect(findBusy({ dir: project, locksDir: locks, claudeSessionsDir: '/nope', codexSessionsDir: '/nope', psStart, nowMs: T0, selfPid: 500 })).toEqual([]);
  });
});
