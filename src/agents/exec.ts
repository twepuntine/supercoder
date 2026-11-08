import { execFile } from 'node:child_process';
import type { Exec } from './types.js';

/** Run a command to completion without a TTY. Never throws; a missing binary yields code 127. */
export const defaultExec: Exec = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15_000, maxBuffer: 4 * 1024 * 1024, env: process.env }, (err, stdout, stderr) => {
      if (err) {
        const code = typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
          ? ((err as unknown as { code: number }).code)
          : 127;
        resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? err.message) });
        return;
      }
      resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });

/** Shared `which` + `--version` detection. */
export async function detectBinary(
  exec: Exec,
  name: string,
  parseVersion: (stdout: string) => string | undefined,
): Promise<{ installed: boolean; version?: string; path?: string }> {
  const which = await exec('which', [name]);
  if (which.code !== 0 || !which.stdout.trim()) return { installed: false };
  const path = which.stdout.trim().split('\n')[0];
  const ver = await exec(name, ['--version']);
  const version = ver.code === 0 ? parseVersion(ver.stdout) : undefined;
  return version ? { installed: true, version, path } : { installed: true, path };
}
