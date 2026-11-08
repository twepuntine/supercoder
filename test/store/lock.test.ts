import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireHubLock, lockFile, readHubLock } from '../../src/store/lock.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sc-lock-')); dirs.push(d); return d; };

const T0 = Date.parse('2026-11-08T10:00:00Z');

describe('hub lock', () => {
  it('lockFile is one file per canonical project path inside the locks dir', () => {
    expect(lockFile('/locks', '/Users/me/Projects/app/')).toBe(lockFile('/locks', '/Users/me/Projects/app'));
    expect(lockFile('/locks', '/a/b')).not.toBe(lockFile('/locks', '/a/c'));
    expect(lockFile('/locks', '/a/b').startsWith('/locks/')).toBe(true);
  });

  it('acquire writes the lock, read returns it while the pid is alive, release removes it', () => {
    const locks = tmp();
    const dir = tmp();
    const release = acquireHubLock(locks, dir, 'codex', { pid: 4242, now: new Date(T0) });
    const alive = (pid: number) => (pid === 4242 ? T0 - 60_000 : null); // the hub started a minute before locking
    const lock = readHubLock(locks, dir, alive);
    expect(lock).toEqual({ pid: 4242, agent: 'codex', dir: expect.any(String), startedMs: T0 });
    release();
    expect(readHubLock(locks, dir, alive)).toBeNull();
    expect(readdirSync(locks)).toEqual([]);
  });

  it('a lock whose pid is gone, or whose pid now belongs to a newer process, is stale: dropped and deleted', () => {
    const locks = tmp();
    const dir = tmp();
    acquireHubLock(locks, dir, 'claude', { pid: 7, now: new Date(T0) });
    expect(readHubLock(locks, dir, () => null)).toBeNull();
    expect(existsSync(lockFile(locks, dir))).toBe(false);
    acquireHubLock(locks, dir, 'claude', { pid: 7, now: new Date(T0) });
    expect(readHubLock(locks, dir, () => T0 + 60_000)).toBeNull(); // pid reused by a process started after the lock
  });

  it('an unreadable lock file is treated as absent', () => {
    const locks = tmp();
    const dir = tmp();
    writeFileSync(lockFile(locks, dir), '{nope');
    expect(readHubLock(locks, dir, () => T0)).toBeNull();
  });
});
