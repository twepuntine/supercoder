import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const MAX_CANDIDATES = 25;

/** `~` and `~/x` relative to `home`; anything else unchanged. */
export function expandHome(p: string, home: string = homedir()): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return join(home, p.slice(2));
  return p;
}

/**
 * Directories that complete what the user has typed so far, as absolute paths with a
 * trailing slash so that accepting one and typing on descends into it. A trailing slash
 * on the input lists that directory's children. Dot-directories appear only when the
 * typed name starts with a dot.
 */
export function dirCandidates(partial: string, home: string = homedir()): string[] {
  if (!partial.trim()) return [];
  const expanded = expandHome(partial.trim(), home);
  const endsWithSlash = expanded.endsWith('/');
  const abs = resolve(expanded);
  const parent = endsWithSlash ? abs : dirname(abs);
  const prefix = endsWithSlash ? '' : basename(abs);
  let entries;
  try {
    entries = readdirSync(parent, { withFileTypes: true });
  } catch {
    return [];
  }
  const lower = prefix.toLowerCase();
  const names = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((n) => n.toLowerCase().startsWith(lower))
    .filter((n) => !n.startsWith('.') || prefix.startsWith('.'))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  return names.slice(0, MAX_CANDIDATES).map((n) => join(parent, n) + '/');
}
