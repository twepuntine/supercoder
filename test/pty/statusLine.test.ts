import { describe, expect, it } from 'vitest';
import { fmtCost, fmtDuration, fmtTokens, formatStatusLine, type MeterState } from '../../src/pty/statusLine.js';

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

const full: MeterState = {
  agent: 'codex',
  model: 'gpt-6-astra',
  project: 'myapp',
  elapsedMs: 862_000,
  totals: { input: 48_200, cacheRead: 31_000, cacheWrite: 0, output: 6_100, reasoning: 0 },
  estCostUsd: 0.4712,
  lastLatencyMs: 3_800,
  lastTokPerSec: 41.2,
};

describe('formatters', () => {
  it('fmtTokens', () => {
    expect(fmtTokens(0)).toBe('0');
    expect(fmtTokens(950)).toBe('950');
    expect(fmtTokens(48_200)).toBe('48.2k');
    expect(fmtTokens(1_200_000)).toBe('1.2M');
  });
  it('fmtDuration', () => {
    expect(fmtDuration(0)).toBe('00:00');
    expect(fmtDuration(862_000)).toBe('14:22');
    expect(fmtDuration(3_723_000)).toBe('1:02:03');
  });
  it('fmtCost', () => {
    expect(fmtCost(null)).toBe('—');
    expect(fmtCost(0.4712)).toBe('~$0.47');
    expect(fmtCost(12.5)).toBe('~$12.50');
  });
});

describe('formatStatusLine', () => {
  it('keeps every segment at 120 cols and pads to exactly the width', () => {
    const line = stripAnsi(formatStatusLine(full, 120));
    expect(line.length).toBe(120);
    expect(line).toContain('codex · gpt-6-astra');
    expect(line).toContain('myapp');
    expect(line).toContain('⏱ 14:22');
    expect(line).toContain('in 48.2k');
    expect(line).toContain('out 6.1k');
    expect(line).toContain('cache 31.0k');
    expect(line).toContain('~$0.47');
    expect(line).toContain('last 3.8s');
    expect(line).toContain('41 tok/s');
  });

  it('drops tok/s first when the line does not fit', () => {
    const line = stripAnsi(formatStatusLine(full, 80));
    expect(line.length).toBe(80);
    expect(line).not.toContain('tok/s');
    expect(line).toContain('last 3.8s');
    expect(line).toContain('~$0.47');
  });

  it('returns empty below 60 cols', () => {
    expect(formatStatusLine(full, 59)).toBe('');
    expect(formatStatusLine(full, 0)).toBe('');
  });

  it('is never wider than cols', () => {
    for (const c of [60, 64, 70, 80, 100, 160]) {
      expect(stripAnsi(formatStatusLine(full, c)).length).toBe(c);
    }
  });

  it('shows the agent alone when the model is unknown and — for unknown cost and latency', () => {
    const line = stripAnsi(formatStatusLine({ ...full, model: null, estCostUsd: null, lastLatencyMs: null, lastTokPerSec: null }, 120));
    expect(line).toContain(' codex │');
    expect(line).not.toContain('·  ');
    expect(line).toContain('│ — │');
    expect(line).toContain('last —');
    expect(line).not.toContain('tok/s');
  });
});
