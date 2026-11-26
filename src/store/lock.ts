import { readFileSync, unlinkSync, readdirSync } from 'node:fs';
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

/** How we ask the OS about a pid. `startMs` is null when the start time cannot be read (not the same as dead). */
export interface ProcessProbe {
  alive(pid: number): boolean;
  startMs(pid: number): number | null;
}

/** A pid is considered reused when its process started this much later than the record says. */
export const PID_REUSE_TOLERANCE_MS = 10_000;

const AGENT_IDS: ReadonlySet<string> = new Set<AgentId>(['claude', 'codex', 'local']);

export function lockFile(locksDir: string, dir: string): string {
  return join(locksDir, projectKey(dir).replace(/[^a-zA-Z0-9]/g, '-') + '.json');
}

function parseLock(file: string): HubLock | null {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<HubLock>;
    if (typeof v.pid !== 'number' || typeof v.startedMs !== 'number' || typeof v.agent !== 'string' || !AGENT_IDS.has(v.agent)) return null;
    return { pid: v.pid, agent: v.agent, dir: typeof v.dir === 'string' ? v.dir : '', startedMs: v.startedMs };
  } catch {
    return null;
  }
}

/** The live lock for `dir`, or null. A lock whose process is gone or was replaced is deleted on the way. */
export function readHubLock(locksDir: string, dir: string, probe: ProcessProbe): HubLock | null {
  const file = lockFile(locksDir, dir);
  const lock = parseLock(file);
  if (!lock || lock.dir !== projectKey(dir)) return null; // absent, unreadable, or another folder with the same slug
  const start = probe.startMs(lock.pid);
  const stale = !probe.alive(lock.pid) || (start !== null && start > lock.startedMs + PID_REUSE_TOLERANCE_MS);
  if (stale) {
    try {
      unlinkSync(file);
    } catch {
      // already gone
    }
    return null;
  }
  return lock;
}

/** Live locks held by other supercoder processes running `agent`, in any folder. Read-only: stale files are skipped, not removed. */
export function otherLiveLocks(locksDir: string, agent: AgentId, probe: ProcessProbe, selfPid: number = process.pid): HubLock[] {
  let names: string[];
  try {
    names = readdirSync(locksDir);
  } catch {
    return [];
  }
  const out: HubLock[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const lock = parseLock(join(locksDir, name));
    if (!lock || lock.agent !== agent || lock.pid === selfPid || !probe.alive(lock.pid)) continue;
    const start = probe.startMs(lock.pid);
    if (start !== null && start > lock.startedMs + PID_REUSE_TOLERANCE_MS) continue; // pid reused
    out.push(lock);
  }
  return out.sort((a, b) => a.pid - b.pid);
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
    // Only remove what we wrote: a "Launch anyway" hub may have replaced the file with its own lock.
    if (parseLock(file)?.pid !== lock.pid) return;
    try {
      unlinkSync(file);
    } catch {
      // already gone
    }
  };
}
