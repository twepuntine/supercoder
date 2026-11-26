import { readFileSync } from 'node:fs';
import { writeFileAtomic } from '../store/atomicWrite.js';

/** Which model setup finished for. Its presence is what makes the Local model row selectable. */
export interface LocalState {
  /** Base catalog tag, e.g. "gpt-oss:20b". */
  model: string;
  setUpAt: string;
}

/** null when setup never finished, or the file is unreadable or malformed. */
export function readLocalState(path: string): LocalState | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    if (typeof o.model !== 'string' || !o.model) return null;
    return { model: o.model, setUpAt: typeof o.setUpAt === 'string' ? o.setUpAt : '' };
  } catch {
    return null;
  }
}

export function writeLocalState(path: string, model: string, now: Date): void {
  writeFileAtomic(path, JSON.stringify({ model, setUpAt: now.toISOString() }, null, 2) + '\n');
}
