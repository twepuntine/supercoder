import { afterEach, describe, expect, it, vi } from 'vitest';
import * as pty from 'node-pty';
import * as xtermNs from '@xterm/headless';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ensureSpawnHelperExecutable } from '../../src/pty/runner.js';

// CJS/ESM interop: the class lives on the namespace or on default depending on the loader.
const Terminal: typeof xtermNs.Terminal = (xtermNs as unknown as { Terminal?: typeof xtermNs.Terminal }).Terminal
  ?? (xtermNs as unknown as { default: { Terminal: typeof xtermNs.Terminal } }).default.Terminal;

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const tsx = join(root, 'node_modules', '.bin', 'tsx');
const childScript = join(here, 'runner-child.ts');

interface Rig {
  outer: pty.IPty;
  term: InstanceType<typeof Terminal>;
  raw: string[];
  exit: () => number | null;
  rows: () => string[];
  resize: (cols: number, rows: number) => void;
}

const rigs: Rig[] = [];
afterEach(() => {
  for (const r of rigs.splice(0)) {
    try {
      r.outer.kill();
    } catch {
      /* already gone */
    }
  }
});

function rig(cols: number, rows: number, arg = ''): Rig {
  ensureSpawnHelperExecutable();
  let size = { cols, rows };
  const term = new Terminal({ cols, rows, allowProposedApi: true });
  const outer = pty.spawn(tsx, [childScript, ...(arg ? [arg] : [])], {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: root,
    env: process.env as Record<string, string>,
  });
  const raw: string[] = [];
  let exitCode: number | null = null;
  outer.onData((d) => {
    raw.push(d);
    term.write(d);
  });
  outer.onExit(({ exitCode: c }) => (exitCode = c));
  const r: Rig = {
    outer,
    term,
    raw,
    exit: () => exitCode,
    rows: () => {
      const buf = term.buffer.active;
      const out: string[] = [];
      for (let i = 0; i < size.rows; i++) out.push(buf.getLine(buf.baseY + i)?.translateToString(true) ?? '');
      return out;
    },
    resize: (c, rw) => {
      size = { cols: c, rows: rw };
      term.resize(c, rw);
      outer.resize(c, rw);
    },
  };
  rigs.push(r);
  return r;
}

const waitFor = (fn: () => boolean, timeout = 8000) =>
  vi.waitFor(() => expect(fn()).toBe(true), { timeout, interval: 50 });

describe('runInPty (integration)', () => {
  it('keeps the meter on the last row through typing, resize and exit', async () => {
    const r = rig(100, 30);
    await waitFor(() => r.rows()[29].includes('METER'));

    r.outer.write('echo hello-from-child\r');
    await waitFor(() => r.rows().slice(0, 29).some((l) => l.includes('hello-from-child') && !l.includes('echo')));
    expect(r.rows()[29]).toContain('METER');
    expect(r.rows().filter((l) => l.includes('METER')).length).toBe(1);

    r.resize(80, 24);
    await waitFor(() => r.rows()[23].includes('METER'));
    await new Promise((res) => setTimeout(res, 300));
    expect(r.rows().filter((l) => l.includes('METER')).length).toBe(1);

    r.outer.write('exit\r');
    await waitFor(() => r.exit() !== null);
    expect(r.exit()).toBe(0);
    const all = r.raw.join('');
    expect(all).toContain('\x1b[r'); // scroll region reset on exit
    expect(all).toContain('CHILD_EXIT=0');
  }, 20000);

  it('with meter off the child gets every row and nothing is painted', async () => {
    const r = rig(80, 24, 'nometer');
    r.outer.write('echo rows=$(tput lines)\r');
    await waitFor(() => r.rows().some((l) => l.includes('rows=24')));
    expect(r.raw.join('')).not.toContain('METER');
    r.outer.write('exit\r');
    await waitFor(() => r.exit() !== null);
  }, 20000);
});
