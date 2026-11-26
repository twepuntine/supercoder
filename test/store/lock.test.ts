import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireHubLock, lockFile, readHubLock, type ProcessProbe, otherLiveLocks } from '../../src/store/lock.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sc-lock-')); dirs.push(d); return d; };

const T0 = Date.parse('2026-11-08T10:00:00Z');
/** pid → start time (null = alive but start unknown); pids not listed are dead. */
const probe = (m: Record<number, number | null>): ProcessProbe => ({ alive: (pid) => pid in m, startMs: (pid) => m[pid] ?? null });

describe('hub lock', () => {
  it('lockFile is one file per canonical project path inside the locks dir', () => {
    expect(lockFile('/locks', '/Users/me/Projects/app/')).toBe(lockFile('/locks', '/Users/me/Projects/app'));
    expect(lockFile('/locks', '/a/b')).not.toBe(lockFile('/locks', '/a/c'));
    expect(lockFile('/locks', '/a/b').startsWith('/locks/')).toBe(true);
  });

  it('finds other hubs running the same agent, ignoring itself, dead hubs and other agents', () => {
    const locks = tmp();
    acquireHubLock(locks, tmp(), 'local', { pid: 111, now: new Date(T0) }); // this hub
    acquireHubLock(locks, tmp(), 'local', { pid: 222, now: new Date(T0) }); // another live hub
    acquireHubLock(locks, tmp(), 'local', { pid: 333, now: new Date(T0) }); // dead
    acquireHubLock(locks, tmp(), 'codex', { pid: 444, now: new Date(T0) }); // other agent
    const p = probe({ 111: T0 - 1000, 222: T0 - 1000, 444: T0 - 1000 });
    expect(otherLiveLocks(locks, 'local', p, 111).map((l) => l.pid)).toEqual([222]);
    expect(otherLiveLocks(tmp(), 'local', p, 111)).toEqual([]);
    expect(otherLiveLocks(join(tmp(), 'missing'), 'local', p, 111)).toEqual([]);
  });

  it('a lock held by the local agent is read back', () => {
    const locks = tmp();
    const dir = tmp();
    acquireHubLock(locks, dir, 'local', { pid: 4242, now: new Date(T0) });
    expect(readHubLock(locks, dir, probe({ 4242: T0 - 60_000 }))?.agent).toBe('local');
  });

  it('acquire writes the lock, read returns it while the pid is alive, release removes it', () => {
    const locks = tmp();
    const dir = tmp();
    const release = acquireHubLock(locks, dir, 'codex', { pid: 4242, now: new Date(T0) });
    const p = probe({ 4242: T0 - 60_000 }); // the hub started a minute before locking
    expect(readHubLock(locks, dir, p)).toEqual({ pid: 4242, agent: 'codex', dir: expect.any(String), startedMs: T0 });
    release();
    expect(readHubLock(locks, dir, p)).toBeNull();
    expect(readdirSync(locks)).toEqual([]);
  });

  it('a lock whose pid is gone, or whose pid now belongs to a newer process, is stale: dropped and deleted', () => {
    const locks = tmp();
    const dir = tmp();
    acquireHubLock(locks, dir, 'claude', { pid: 7, now: new Date(T0) });
    expect(readHubLock(locks, dir, probe({}))).toBeNull();
    expect(existsSync(lockFile(locks, dir))).toBe(false);
    acquireHubLock(locks, dir, 'claude', { pid: 7, now: new Date(T0) });
    expect(readHubLock(locks, dir, probe({ 7: T0 + 60_000 }))).toBeNull(); // pid reused by a process started after the lock
  });

  it('an alive pid whose start time cannot be read keeps the lock (ps unavailable is not "dead")', () => {
    const locks = tmp();
    const dir = tmp();
    acquireHubLock(locks, dir, 'claude', { pid: 7, now: new Date(T0) });
    expect(readHubLock(locks, dir, probe({ 7: null }))?.pid).toBe(7);
    expect(existsSync(lockFile(locks, dir))).toBe(true);
  });

  it('release only removes a lock this process wrote: a "Launch anyway" hub that overwrote it keeps its own', () => {
    const locks = tmp();
    const dir = tmp();
    const releaseA = acquireHubLock(locks, dir, 'codex', { pid: 1, now: new Date(T0) });
    acquireHubLock(locks, dir, 'claude', { pid: 2, now: new Date(T0 + 1000) });
    releaseA();
    expect(readHubLock(locks, dir, probe({ 1: T0 - 1, 2: T0 }))?.pid).toBe(2);
  });

  it('a lock written for a different folder that maps to the same file name is ignored and left alone', () => {
    const locks = tmp();
    const base = tmp();
    mkdirSync(join(base, 'foo-bar'));
    mkdirSync(join(base, 'foo', 'bar'), { recursive: true });
    expect(lockFile(locks, join(base, 'foo-bar'))).toBe(lockFile(locks, join(base, 'foo', 'bar')));
    acquireHubLock(locks, join(base, 'foo-bar'), 'codex', { pid: 1, now: new Date(T0) });
    expect(readHubLock(locks, join(base, 'foo', 'bar'), probe({ 1: T0 - 1 }))).toBeNull();
    expect(readHubLock(locks, join(base, 'foo-bar'), probe({ 1: T0 - 1 }))?.pid).toBe(1);
  });

  it('an unreadable lock file, or one naming an unknown agent, is treated as absent', () => {
    const locks = tmp();
    const dir = tmp();
    writeFileSync(lockFile(locks, dir), '{nope');
    expect(readHubLock(locks, dir, probe({ 1: T0 }))).toBeNull();
    writeFileSync(lockFile(locks, dir), JSON.stringify({ pid: 1, agent: 'gemini', dir, startedMs: T0 }));
    expect(readHubLock(locks, dir, probe({ 1: T0 }))).toBeNull();
  });
});
