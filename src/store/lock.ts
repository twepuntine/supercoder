import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentId } from '../agents/types.js';
import { writeFileAtomic } from './atomicWrite.js';
import { projectKey } from './projectKey.js';

/** One supercoder running one agent in one folder. Lives under the config dir, never inside the project. */
export interface HubLock {
  pid: number;
  agent: AgentId;
  dir: string;
  /** When the lock was taken (ms since epoch). A process that started later than this reused the pid. */
  startedMs: number;
}

/** A pid is considered reused when its process started this much later than the record says. */
export const PID_REUSE_TOLERANCE_MS = 10_000;

export function lockFile(locksDir: string, dir: string): string {
  return join(locksDir, projectKey(dir).replace(/[^a-zA-Z0-9]/g, '-') + '.json');
}

/** The live lock for `dir`, or null. A lock whose process is gone or was replaced is deleted on the way. */
export function readHubLock(locksDir: string, dir: string, psStart: (pid: number) => number | null): HubLock | null {
  const file = lockFile(locksDir, dir);
  let lock: HubLock;
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<HubLock>;
    if (typeof v.pid !== 'number' || typeof v.startedMs !== 'number' || typeof v.agent !== 'string') return null;
    lock = { pid: v.pid, agent: v.agent, dir: typeof v.dir === 'string' ? v.dir : '', startedMs: v.startedMs };
  } catch {
    return null;
  }
  const start = psStart(lock.pid);
  if (start === null || start > lock.startedMs + PID_REUSE_TOLERANCE_MS) {
    try {
      unlinkSync(file);
    } catch {
      // already gone
    }
    return null;
  }
  return lock;
}

/** Record that this process is running `agent` in `dir`. Returns the release function. Best effort: never throws. */
export function acquireHubLock(locksDir: string, dir: string, agent: AgentId, opts: { pid?: number; now?: Date } = {}): () => void {
  const file = lockFile(locksDir, dir);
  const lock: HubLock = { pid: opts.pid ?? process.pid, agent, dir: projectKey(dir), startedMs: (opts.now ?? new Date()).getTime() };
  try {
    writeFileAtomic(file, JSON.stringify(lock));
  } catch {
    // the busy check degrades to the agents' own markers
  }
  return () => {
    try {
      unlinkSync(file);
    } catch {
      // already gone
    }
  };
}
