import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { accessSync, constants, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ensureSpawnHelperExecutable } from '../../src/pty/runner.js';

const require = createRequire(import.meta.url);
const pkgDir = dirname(require.resolve('node-pty/package.json'));
const prebuilt = join(pkgDir, 'prebuilds', `${process.platform}-${process.arch}`);

describe('node-pty prebuilt binary', () => {
  it('ships a prebuilt binary for this platform', () => {
    expect(existsSync(join(prebuilt, 'pty.node'))).toBe(true);
  });

  it('leaves the spawn helper executable where one exists, and does nothing where none does', () => {
    expect(() => ensureSpawnHelperExecutable()).not.toThrow();
    const helper = join(prebuilt, 'spawn-helper');
    if (process.platform === 'darwin') expect(existsSync(helper)).toBe(true);
    if (existsSync(helper)) expect(() => accessSync(helper, constants.X_OK)).not.toThrow();
  });
});
