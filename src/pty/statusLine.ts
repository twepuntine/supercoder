import chalk from 'chalk';
import type { TokenUsage } from '../metrics/types.js';

export interface MeterState {
  agent: string;
  model: string | null;
  project: string;
  elapsedMs: number;
  totals: TokenUsage;
  estCostUsd: number | null;
  lastLatencyMs: number | null;
  lastTokPerSec: number | null;
}

export const MIN_COLS = 60;

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function fmtDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function fmtCost(usd: number | null): string {
  return usd === null ? '—' : `~$${usd.toFixed(2)}`;
}

export function fmtLatency(ms: number | null): string {
  if (ms === null) return '—';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m${String(s).padStart(2, '0')}s`;
}

/** One line, exactly `cols` wide (ANSI excluded), or '' when the terminal is too narrow. */
export function formatStatusLine(s: MeterState, cols: number): string {
  if (cols < MIN_COLS) return '';

  const build = (opts: { tokps: boolean; cache: boolean; elapsed: boolean; project: boolean }): string[] => {
    const segs: string[] = [];
    segs.push(s.model ? `${s.agent} · ${s.model}` : s.agent);
    if (opts.project) segs.push(s.project);
    if (opts.elapsed) segs.push(`⏱ ${fmtDuration(s.elapsedMs)}`);
    let tokens = `in ${fmtTokens(s.totals.input)}  out ${fmtTokens(s.totals.output)}`;
    if (opts.cache) tokens += `  cache ${fmtTokens(s.totals.cacheRead + s.totals.cacheWrite)}`;
    segs.push(tokens);
    segs.push(fmtCost(s.estCostUsd));
    let perf = `last ${fmtLatency(s.lastLatencyMs)}`;
    if (opts.tokps && s.lastTokPerSec !== null) perf += ` · ${Math.round(s.lastTokPerSec)} tok/s`;
    segs.push(perf);
    return segs;
  };

  const attempts = [
    { tokps: true, cache: true, elapsed: true, project: true },
    { tokps: false, cache: true, elapsed: true, project: true },
    { tokps: false, cache: false, elapsed: true, project: true },
    { tokps: false, cache: false, elapsed: false, project: true },
    { tokps: false, cache: false, elapsed: false, project: false },
  ];

  const SEP = ' │ ';
  let plain = '';
  let segs: string[] = [];
  for (const a of attempts) {
    segs = build(a);
    plain = ' ' + segs.join(SEP);
    if (plain.length <= cols) break;
  }
  if (plain.length > cols) {
    // Still too wide (very long model name): hard-truncate the last attempt.
    return (' ' + segs.join(SEP)).slice(0, cols);
  }
  const padded = segs.join(chalk.dim(SEP)) + ' '.repeat(cols - plain.length);
  return ' ' + padded;
}
