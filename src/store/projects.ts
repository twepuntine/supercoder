import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { projectKey } from './projectKey.js';

export const MAX_RECENT = 10;

export function loadRecent(path: string): string[] {
  try {
    const v: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Move `dir` to the front of the recent list (deduped by canonical path), cap it, write it, return it. */
export function pushRecent(path: string, dir: string): string[] {
  const key = projectKey(dir);
  const next = [key, ...loadRecent(path).map(projectKey).filter((k) => k !== key)].slice(0, MAX_RECENT);
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(next, null, 2) + '\n');
  } catch {
    // best effort: the list still works for this run
  }
  return next;
}
