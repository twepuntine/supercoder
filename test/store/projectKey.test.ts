import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { projectKey } from '../../src/store/projectKey.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('projectKey', () => {
  it('strips a trailing slash', () => {
    expect(projectKey('/tmp/')).toBe(realpathSync.native('/tmp'));
    expect(projectKey('/')).toBe('/');
  });
  it('resolves symlinks for existing paths', () => {
    const base = mkdtempSync(join(tmpdir(), 'sc-key-'));
    dirs.push(base);
    const real = join(base, 'real');
    mkdirSync(real);
    symlinkSync(real, join(base, 'link'));
    expect(projectKey(join(base, 'link'))).toBe(realpathSync.native(real));
    expect(projectKey(join(base, 'link') + '/')).toBe(realpathSync.native(real));
  });
  it('resolves relative and non-existent paths without throwing', () => {
    expect(projectKey('does/not/exist/')).toBe(resolve('does/not/exist'));
  });
  it('is idempotent', () => {
    const k = projectKey('/tmp/');
    expect(projectKey(k)).toBe(k);
  });
});
