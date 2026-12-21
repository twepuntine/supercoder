import { describe, expect, it } from 'vitest';
import {
  fmtCost, fmtDuration, fmtPct, fmtTokens, fmtTurn, formatStatusLine, glyphs, type MeterState,
} from '../../src/pty/statusLine.js';

// eslint-disable-next-line no-control-regex
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

const full: MeterState = {
  project: 'sc-e2e',
  agent: 'claude',
  model: 'claude-fable-5-1',
  modelName: 'Fable 5.1',
  elapsedMs: 26_000,
  totals: { input: 34, cacheRead: 115_200, cacheWrite: 0, output: 110, reasoning: 45 },
  estCostUsd: 0.33,
  priced: true,
  lastTurnCostUsd: 0.12,
  showDelta: true,
  lastTurnMs: 6_700,
  lastTokPerSec: 17,
  contextTokens: 115_234,
  contextWindow: 1_000_000,
  overBudget: false,
  style: 'inverse',
  ascii: false,
};

describe('formatters', () => {
  it('fmtTokens', () => {
    expect(fmtTokens(950)).toBe('950');
    expect(fmtTokens(48_200)).toBe('48.2k');
    expect(fmtTokens(1_200_000)).toBe('1.2M');
  });
  it('fmtDuration uses s / m s / h m', () => {
    expect(fmtDuration(0)).toBe('0s');
    expect(fmtDuration(12_000)).toBe('12s');
    expect(fmtDuration(862_000)).toBe('14m22s');
    expect(fmtDuration(3_840_000)).toBe('1h04m');
  });
  it('fmtTurn keeps one decimal under a minute', () => {
    expect(fmtTurn(null)).toBe('—');
    expect(fmtTurn(6_700)).toBe('6.7s');
    expect(fmtTurn(59_950)).toBe('60.0s');
    expect(fmtTurn(75_000)).toBe('1m15s');
  });
  it('fmtCost distinguishes no price, zero, partial', () => {
    expect(fmtCost(null)).toBe('no price');
    expect(fmtCost(0)).toBe('~$0.00');
    expect(fmtCost(1.843)).toBe('~$1.84');
    expect(fmtCost(1.843, { partial: true })).toBe('~$1.84+');
  });
  it('fmtPct', () => {
    expect(fmtPct(null)).toBe('');
    expect(fmtPct(0.123)).toBe('12%');
    expect(fmtPct(0.9949)).toBe('99%');
  });
  it('glyphs', () => {
    expect(glyphs(false).sep).toBe('│');
    expect(glyphs(true)).toEqual({ clock: 't', sep: '|', dot: '.', on: '*', off: 'o', bad: 'x', pointer: '>' });
  });
});

describe('formatStatusLine', () => {
  it('keeps every segment at 130 cols and pads to exactly the width', () => {
    const line = strip(formatStatusLine(full, 130));
    expect(line.length).toBe(130);
    expect(line.startsWith(' sc-e2e │ claude · Fable 5.1 │ ')).toBe(true);
    expect(line).toContain('ctx 115.2k 12%');
    expect(line).toContain('in 34  out 110  cache 115.2k');
    expect(line).toContain('~$0.33 +$0.12');
    expect(line).toContain('turn 6.7s · 17 tok/s');
    expect(line).toContain('up 26s');
  });

  it('drops up, then tok/s, then ctx, then cache, then the project as the width shrinks', () => {
    const at = (c: number) => strip(formatStatusLine(full, c));
    const fullLen = (' ' + ['sc-e2e', 'claude · Fable 5.1', 'ctx 115.2k 12%', 'in 34  out 110  cache 115.2k', '~$0.33 +$0.12', 'turn 6.7s · 17 tok/s', 'up 26s'].join(' │ ')).length;
    expect(at(fullLen)).toContain('up 26s');
    const l1 = at(fullLen - 1);
    expect(l1).not.toContain('up ');
    expect(l1).toContain('tok/s');
    const l2 = at(fullLen - 1 - ' │ up 26s'.length);
    expect(l2).not.toContain('tok/s');
    expect(l2).toContain('ctx');
    const l3 = at(l2.trimEnd().length - 1);
    expect(l3).not.toContain('ctx');
    expect(l3).toContain('cache');
    const l4 = at(l3.trimEnd().length - 1);
    expect(l4).not.toContain('cache');
    expect(l4).toContain('sc-e2e');
    const l5 = at(l4.trimEnd().length - 1);
    expect(l5).not.toContain('sc-e2e');
    expect(l5).toContain('claude · Fable 5.1');
    expect(l5).toContain('~$0.33');
  });

  it('uses the short form between 40 and 59 cols', () => {
    for (const c of [40, 50, 59]) {
      const line = strip(formatStatusLine(full, c));
      expect(line.length).toBe(c);
      expect(line).toBe(' claude 34/110 ~$0.33'.padEnd(c));
    }
  });

  it('shortens a long project name to 24 characters', () => {
    const line = strip(formatStatusLine({ ...full, project: 'a-very-long-project-folder-name' }, 160));
    expect(line.startsWith(' a-very-long-project-fol… │ claude')).toBe(true);
    const ascii = strip(formatStatusLine({ ...full, ascii: true, project: 'a-very-long-project-folder-name' }, 160));
    expect(ascii.startsWith(' a-very-long-project-f... | claude')).toBe(true);
  });

  it('has no project segment when the project is unknown', () => {
    expect(strip(formatStatusLine({ ...full, project: null }, 120)).startsWith(' claude · Fable 5.1 │ ')).toBe(true);
  });

  it('is empty below 40 cols', () => {
    expect(formatStatusLine(full, 39)).toBe('');
    expect(formatStatusLine(full, 0)).toBe('');
  });

  it('is never wider than cols', () => {
    for (const c of [40, 45, 60, 64, 70, 80, 100, 160]) expect(strip(formatStatusLine(full, c)).length).toBe(c);
  });

  it('shows no price when unpriced and ~$0.00 when priced with zero usage', () => {
    const unpriced = strip(formatStatusLine({ ...full, priced: false, estCostUsd: null, lastTurnCostUsd: null, showDelta: false }, 120));
    expect(unpriced).toContain('│ no price │');
    const zero = strip(formatStatusLine({ ...full, estCostUsd: 0, lastTurnCostUsd: null, showDelta: false, totals: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 } }, 120));
    expect(zero).toContain('│ ~$0.00 │');
    expect(zero).not.toContain('+$');
  });

  it('hides the delta when showDelta is false and omits ctx when unknown', () => {
    const line = strip(formatStatusLine({ ...full, showDelta: false, contextTokens: null, contextWindow: null }, 120));
    expect(line).not.toContain('+$');
    expect(line).not.toContain('ctx');
  });

  it('ctx shows tokens only when the window is unknown', () => {
    const line = strip(formatStatusLine({ ...full, contextWindow: null }, 120));
    expect(line).toContain('ctx 115.2k │');
    expect(line).not.toContain('%');
  });

  it('agent alone when the model is unknown, and turn — when no turn yet', () => {
    const line = strip(formatStatusLine({ ...full, model: null, modelName: null, lastTurnMs: null, lastTokPerSec: null }, 120));
    expect(line).toContain(' claude │');
    expect(line).toContain('turn —');
    expect(line).not.toContain('tok/s');
  });

  it('colours the cost segment red when over budget', () => {
    const raw = formatStatusLine({ ...full, overBudget: true }, 120);
    expect(raw).toContain('\x1b[31m~$0.33 +$0.12\x1b[39m');
    expect(strip(raw).length).toBe(120);
  });

  it('ascii glyphs replace unicode', () => {
    const line = strip(formatStatusLine({ ...full, ascii: true }, 120));
    expect(line).toContain('claude . Fable 5.1 | ctx');
    expect(line).not.toContain('│');
    expect(line).not.toContain('·');
  });
});
