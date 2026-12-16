import { accessSync, chmodSync, constants, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import * as pty from 'node-pty';
import { filterChildOutput, newFilterState, scrollRegion } from './filter.js';

export interface RunOptions {
  cmd: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Reserve the last row for the meter. false = the child gets the whole terminal. */
  meter: boolean;
  /** How the meter row is drawn: reverse video (default) or dim text. */
  style?: 'inverse' | 'dim';
}

export interface RunHandle {
  /** Replace the meter text (already formatted to width). '' clears the row. */
  setMeter(line: string): void;
  /** Ring the terminal bell once. */
  bell(): void;
  exited: Promise<{ exitCode: number }>;
}

const PAINT_THROTTLE_MS = 50;

/**
 * npm may skip node-pty's install script, leaving the prebuilt macOS spawn helper
 * without its execute bit; node-pty then fails with "posix_spawnp failed".
 * Only the macOS prebuilds carry a helper; on Linux there is none and this does nothing.
 */
export function ensureSpawnHelperExecutable(): void {
  try {
    const require = createRequire(import.meta.url);
    const pkgDir = dirname(require.resolve('node-pty/package.json'));
    const helper = join(pkgDir, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
    if (!existsSync(helper)) return;
    try {
      accessSync(helper, constants.X_OK);
    } catch {
      chmodSync(helper, 0o755);
    }
  } catch {
    // best effort
  }
}

/** Drop the markers Claude Code uses to recognise a nested session, so a child is a normal top-level one. */
export function sanitizedEnv(extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (k.startsWith('CLAUDE_CODE_') || k === 'CLAUDECODE' || k === 'CLAUDE_PID' || k === 'CLAUDE_EFFORT') continue;
    env[k] = v;
  }
  if (!env.TERM) env.TERM = 'xterm-256color';
  return { ...env, ...extra };
}

/**
 * node-pty reports a child killed by a signal as exit code 0 plus a signal number. Callers that
 * act on the code (setup) must see that as a failure, so it is folded in shell style: 128 + signal.
 */
export function exitCodeOf(e: { exitCode: number; signal?: number }): number {
  return e.signal ? 128 + e.signal : e.exitCode;
}

export function runInPty(opts: RunOptions): RunHandle {
  ensureSpawnHelperExecutable();
  const out = process.stdout;
  const inp = process.stdin;
  let cols = out.columns || 80;
  let rows = out.rows || 24;
  const childRows = () => (opts.meter ? Math.max(1, rows - 1) : rows);

  const child = pty.spawn(opts.cmd, opts.args, {
    name: 'xterm-256color',
    cols,
    rows: childRows(),
    cwd: opts.cwd,
    env: sanitizedEnv(opts.env),
  });

  const filter = newFilterState();
  let meterLine = '';
  let paintTimer: NodeJS.Timeout | null = null;
  let done = false;

  const dim = opts.style === 'dim';
  const paint = () => {
    if (!opts.meter || done) return;
    const body = meterLine ? (dim ? `\x1b[2m${meterLine}\x1b[22m\x1b[0m` : `\x1b[7m${meterLine}\x1b[0m`) : '';
    out.write(`\x1b7\x1b[${rows};1H\x1b[2K${body}\x1b8`);
  };
  const schedulePaint = () => {
    if (!opts.meter || paintTimer || done) return;
    paintTimer = setTimeout(() => {
      paintTimer = null;
      paint();
    }, PAINT_THROTTLE_MS);
  };

  if (opts.meter) {
    out.write(scrollRegion(childRows()));
    paint();
  }

  child.onData((data) => {
    out.write(opts.meter ? filterChildOutput(data, filter, { rows: childRows() }) : data);
    schedulePaint();
  });

  const onInput = (d: Buffer) => child.write(d.toString('utf8'));
  const wasRaw = inp.isTTY ? inp.isRaw : false;
  if (inp.isTTY) inp.setRawMode(true);
  inp.resume();
  inp.on('data', onInput);

  const onResize = () => {
    cols = out.columns || cols;
    rows = out.rows || rows;
    try {
      child.resize(cols, childRows());
    } catch {
      // child already gone
    }
    if (opts.meter) {
      out.write(scrollRegion(childRows()));
      paint();
    }
  };
  out.on('resize', onResize);

  const exited = new Promise<{ exitCode: number }>((resolve) => {
    child.onExit((e) => {
      const exitCode = exitCodeOf(e);
      done = true;
      if (paintTimer) clearTimeout(paintTimer);
      out.off('resize', onResize);
      inp.off('data', onInput);
      if (inp.isTTY) inp.setRawMode(wasRaw);
      inp.pause();
      if (opts.meter) {
        // reset region, drop the bar, leave the cursor on a fresh line below the child's output
        out.write(`\x1b[r\x1b[${rows};1H\x1b[2K\r\n`);
      } else {
        out.write('\r\n');
      }
      resolve({ exitCode });
    });
  });

  return {
    setMeter(line: string) {
      meterLine = line;
      schedulePaint();
    },
    bell() {
      if (!done) out.write('\x07');
    },
    exited,
  };
}
