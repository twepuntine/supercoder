import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

/** Canonical form of a project path: absolute, symlinks resolved when it exists, no trailing slash. */
export function projectKey(dir: string): string {
  const abs = resolve(dir);
  let real = abs;
  try {
    real = realpathSync.native(abs);
  } catch {
    // does not exist (yet): keep the resolved absolute path
  }
  return real.length > 1 ? real.replace(/\/+$/, '') : real;
}
