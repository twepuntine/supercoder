import type { TokenUsage } from '../metrics/types.js';

export interface Glyphs {
  clock: string;
  sep: string;
  dot: string;
  on: string;
  off: string;
  bad: string;
  pointer: string;
}

export function glyphs(ascii: boolean): Glyphs {
  return ascii
    ? { clock: 't', sep: '|', dot: '.', on: '*', off: 'o', bad: 'x', pointer: '>' }
    : { clock: '⏱', sep: '│', dot: '·', on: '●', off: '○', bad: '✗', pointer: '❯' };
}

export interface MeterState {
  /** Folder name of the project the session runs in; null when unknown. */
  project: string | null;
  agent: string;
  model: string | null;
  /** Display name for the model; falls back to the raw id. */
  modelName: string | null;
  elapsedMs: number;
  totals: TokenUsage;
  estCostUsd: number | null;
  /** false → the model has no usable price ("no price"). */
  priced: boolean;
  lastTurnCostUsd: number | null;
  /** Show "+$x" for the last turn (the session runtime keeps it on for a few seconds). */
  showDelta: boolean;
  lastTurnMs: number | null;
  lastTokPerSec: number | null;
  /** Tokens the last completed turn sent (input + cache); null before the first turn. */
  contextTokens: number | null;
  contextWindow: number | null;
  overBudget: boolean;
  style: 'inverse' | 'dim';
  ascii: boolean;
}

export const MIN_COLS = 40;
export const FULL_COLS = 60;
/** Longest project name the bar shows before shortening it. */
export const PROJECT_MAX = 24;

function shortProject(name: string, ascii: boolean): string {
  if (name.length <= PROJECT_MAX) return name;
  const tail = ascii ? '...' : '…';
  return name.slice(0, PROJECT_MAX - tail.length) + tail;
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

/** 12s · 14m22s · 1h04m */
export function fmtDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h === 0) return `${m}m${String(s).padStart(2, '0')}s`;
  return `${h}h${String(m).padStart(2, '0')}m`;
}

/** Turn time: one decimal under a minute, then m s. */
export function fmtTurn(ms: number | null): string {
  if (ms === null) return '—';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m${String(s).padStart(2, '0')}s`;
}

/** Back-compat alias used by older renderers. */
export const fmtLatency = fmtTurn;

export function fmtCost(usd: number | null, opts?: { partial?: boolean }): string {
  if (usd === null) return 'no price';
  return `~$${usd.toFixed(2)}${opts?.partial ? '+' : ''}`;
}

export function fmtPct(n: number | null): string {
  return n === null ? '' : `${Math.round(n * 100)}%`;
}

const RED = (s: string) => `\x1b[31m${s}\x1b[39m`;

/** One line, exactly `cols` wide (ANSI excluded); short form under 60 cols; '' under 40. */
export function formatStatusLine(s: MeterState, cols: number): string {
  if (cols < MIN_COLS) return '';
  const g = glyphs(s.ascii);
  const SEP = ` ${g.sep} `;

  const costText = () => {
    const base = s.priced ? fmtCost(s.estCostUsd ?? 0) : fmtCost(null);
    const delta = s.priced && s.showDelta && s.lastTurnCostUsd !== null ? ` +$${s.lastTurnCostUsd.toFixed(2)}` : '';
    return base + delta;
  };

  if (cols < FULL_COLS) {
    const baseCost = s.priced ? fmtCost(s.estCostUsd ?? 0) : fmtCost(null);
    const short = ` ${s.agent} ${fmtTokens(s.totals.input)}/${fmtTokens(s.totals.output)} ${baseCost}`;
    const plain = short.length > cols ? short.slice(0, cols) : short.padEnd(cols);
    return s.overBudget ? plain.replace(baseCost, RED(baseCost)) : plain;
  }

  const build = (o: { up: boolean; tokps: boolean; ctx: boolean; cache: boolean; project: boolean }): { plain: string[]; cost: string } => {
    const segs: string[] = [];
    if (o.project && s.project) segs.push(shortProject(s.project, s.ascii));
    segs.push(s.modelName || s.model ? `${s.agent} ${g.dot} ${s.modelName ?? s.model}` : s.agent);
    if (o.ctx && s.contextTokens !== null) {
      const pct = s.contextWindow ? ` ${fmtPct(s.contextTokens / s.contextWindow)}` : '';
      segs.push(`ctx ${fmtTokens(s.contextTokens)}${pct}`);
    }
    let tokens = `in ${fmtTokens(s.totals.input)}  out ${fmtTokens(s.totals.output)}`;
    if (o.cache) tokens += `  cache ${fmtTokens(s.totals.cacheRead + s.totals.cacheWrite)}`;
    segs.push(tokens);
    const cost = costText();
    segs.push(cost);
    let perf = `turn ${fmtTurn(s.lastTurnMs)}`;
    if (o.tokps && s.lastTokPerSec !== null) perf += ` ${g.dot} ${Math.round(s.lastTokPerSec)} tok/s`;
    segs.push(perf);
    if (o.up) segs.push(`up ${fmtDuration(s.elapsedMs)}`);
    return { plain: segs, cost };
  };

  const ladder = [
    { up: true, tokps: true, ctx: true, cache: true, project: true },
    { up: false, tokps: true, ctx: true, cache: true, project: true },
    { up: false, tokps: false, ctx: true, cache: true, project: true },
    { up: false, tokps: false, ctx: false, cache: true, project: true },
    { up: false, tokps: false, ctx: false, cache: false, project: true },
    { up: false, tokps: false, ctx: false, cache: false, project: false },
  ];

  let segs: string[] = [];
  let cost = '';
  let plain = '';
  for (const o of ladder) {
    ({ plain: segs, cost } = build(o));
    plain = ' ' + segs.join(SEP);
    if (plain.length <= cols) break;
  }
  if (plain.length > cols) return plain.slice(0, cols);

  const padded = plain.padEnd(cols);
  return s.overBudget ? padded.replace(cost, RED(cost)) : padded;
}
