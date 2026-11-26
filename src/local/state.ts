import { readFileSync } from 'node:fs';
import { writeFileAtomic } from '../store/atomicWrite.js';

/** Which model setup finished for. Its presence is what makes the Local model row selectable. */
export interface LocalState {
  /** Base catalog tag, e.g. "gpt-oss:20b". */
  model: string;
  setUpAt: string;
  /** Context the derived tag was built with; absent in files written before this was recorded. */
  context?: number;
}

/** null when setup never finished, or the file is unreadable or malformed. */
export function readLocalState(path: string): LocalState | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    if (typeof o.model !== 'string' || !o.model) return null;
    const state: LocalState = { model: o.model, setUpAt: typeof o.setUpAt === 'string' ? o.setUpAt : '' };
    if (typeof o.context === 'number' && o.context > 0) state.context = o.context;
    return state;
  } catch {
    return null;
  }
}

export function writeLocalState(path: string, model: string, now: Date, context?: number): void {
  writeFileAtomic(path, JSON.stringify({ model, setUpAt: now.toISOString(), ...(context ? { context } : {}) }, null, 2) + '\n');
}
