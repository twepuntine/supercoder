import { describe, expect, it } from 'vitest';
import { renderComparison, renderSessionBlock, renderSessions, renderWindows, type RenderOpts } from '../../src/hub/summary.js';
import { loadPricing } from '../../src/metrics/pricing.js';
import type { SessionMetrics } from '../../src/metrics/types.js';
import type { AgentTotals, SessionRecord } from '../../src/store/index.js';

// eslint-disable-next-line no-control-regex
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
const lines = (s: string) => strip(s).split('\n').filter((l) => l.trim().length > 0);

const now = new Date(2026, 10, 9, 12, 0, 0); // local time
const o: RenderOpts = { ascii: false, cols: 120, pricing: loadPricing(), asOf: '2026-11-07', now };

const metrics: SessionMetrics = {
  turns: [],
  turnCount: 1,
  totals: { input: 34, cacheRead: 86_977, cacheWrite: 28_221, output: 110, reasoning: 45 },
  model: 'claude-fable-5-1',
  lastLatencyMs: 6_700,
  avgLatencyMs: 6_700,
  lastTokPerSec: 17,
  avgTokPerSec: 17,
  firstPrompt: 'Run the shell command echo e2e-ok',
  lastContextTokens: 115_232,
  lastContextWindow: 1_000_000,
  turnsWithTime: 1,
  sumTurnMs: 6_700,
  reasoningShare: 45 / 110,
};

const rows: AgentTotals[] = [
  { agent: 'claude', model: 'claude-fable-5-1', sessions: 2, totals: { input: 68, cacheRead: 200_000, cacheWrite: 30_400, output: 219, reasoning: 0 }, estCostUsd: 0.71, costPartial: false, avgTurnMs: 6_400, avgTokPerSec: 17, avgLatencyMs: 6_400 },
  { agent: 'claude', model: 'claude-mystery-1', sessions: 1, totals: { input: 10, cacheRead: 0, cacheWrite: 0, output: 600, reasoning: 0 }, estCostUsd: 1.84, costPartial: true, avgTurnMs: 60_000, avgTokPerSec: 10, avgLatencyMs: 60_000 },
  { agent: 'codex', model: 'gpt-6-astra', sessions: 3, totals: { input: 66_500, cacheRead: 40_300, cacheWrite: 0, output: 170, reasoning: 0 }, estCostUsd: null, costPartial: false, avgTurnMs: 4_300, avgTokPerSec: 9, avgLatencyMs: 4_300 },
];

const rec = (over: Partial<SessionRecord>): SessionRecord => ({
  agent: 'claude', model: 'claude-fable-5-1', projectDir: '/p', file: '/x/s.jsonl', startedAt: now.toISOString(), endedAt: null,
  turnCount: 1, totals: { input: 34, cacheRead: 86_977, cacheWrite: 28_221, output: 110, reasoning: 0 }, avgLatencyMs: 6_700, avgTokPerSec: 17,
  viaHub: true, isSubagent: false, sessionId: 's', firstPrompt: 'Run the shell command echo e2e-ok and then tell me the sum of 2 and 3 in one word.',
  estCostUsd: 0.33, costPartial: false, turnsWithTime: 1, sumTurnMs: 6_700, ...over,
});

describe('renderSessionBlock', () => {
  it('renders two rows: identity, then numbers', () => {
    const ls = lines(renderSessionBlock('claude', metrics, 30_000, { usd: 0.33, partial: false }, '04c62678-3444-46cf-88c7-f7359973107b', o));
    expect(ls.length).toBe(2);
    expect(ls[0]).toMatch(/^\s*Session\s+claude · Fable 5\.1 · 30s · 1 turn \(41% thinking\)$/);
    expect(ls[1]).toMatch(/^\s+in 34 · out 110 · cache 115\.2k · ~\$0\.33 · avg turn 6\.7s · 17 tok\/s · id 04c62678$/);
  });
  it('wraps to a third row rather than exceeding the width', () => {
    const ls = lines(renderSessionBlock('claude', metrics, 30_000, { usd: 0.33, partial: true }, '04c62678-3444-46cf-88c7-f7359973107b', { ...o, cols: 60 }));
    expect(ls.length).toBeGreaterThanOrEqual(3);
    for (const l of ls) expect(l.length).toBeLessThanOrEqual(60);
    expect(ls.join(' ')).toContain('~$0.33+');
  });
  it('hides the thinking share when negligible, shows no price, pluralises turns', () => {
    const ls = lines(renderSessionBlock('codex', { ...metrics, model: 'gpt-6-astra', reasoningShare: 0.004, turnCount: 7 }, 862_000, { usd: null, partial: false }, null, o));
    expect(ls[0]).toContain('codex · GPT-6 Astra · 14m22s · 7 turns');
    expect(ls[0]).not.toContain('thinking');
    expect(ls[1]).toContain('no price');
    expect(ls[1]).not.toContain(' id ');
  });
});

describe('renderComparison', () => {
  it('one aligned row per (agent, model) with split token columns and display names', () => {
    const ls = lines(renderComparison(rows, ['gpt-6-astra'], o));
    expect(ls[0]).toMatch(/agent\s+model\s+sess\s+in\s+out\s+cache\s+est\.\$\s+avg turn\s+tok\/s/);
    expect(ls[1]).toMatch(/^\s*claude\s+Fable 5\.1\s+2\s+68\s+219\s+230\.4k\s+~\$0\.71\s+6\.4s\s+17\s*$/);
    expect(ls[2]).toMatch(/^\s*claude\s+claude-mystery-1\s+1\s+10\s+600\s+0\s+~\$1\.84\+\s+1m00s\s+10\s*$/);
    expect(ls[3]).toMatch(/^\s*codex\s+GPT-6 Astra\s+3\s+66\.5k\s+170\s+40\.3k\s+no price\s+4\.3s\s+9\s*$/);
    const col = ls[0].indexOf('cache') + 'cache'.length;
    expect(ls[1].slice(0, col).trimEnd().endsWith('230.4k')).toBe(true);
    expect(ls[3].slice(0, col).trimEnd().endsWith('40.3k')).toBe(true);
  });
  it('footnotes unpriced models and captions the estimate with its date', () => {
    const s = strip(renderComparison(rows, ['gpt-6-astra'], o));
    expect(s).toContain('no price for gpt-6-astra');
    expect(s).toContain('Add a price');
    expect(s).toContain('API-equivalent at list price (as of 2026-11-07)');
    expect(s).toContain('not a bill');
    expect(s).not.toContain('check prices');
  });
  it('flags stale prices', () => {
    expect(strip(renderComparison(rows, [], { ...o, now: new Date(2027, 5, 1) }))).toContain('(check prices)');
  });
  it('says so when there is no history', () => {
    expect(strip(renderComparison([], [], o))).toContain('no sessions yet');
  });
});

describe('renderWindows', () => {
  it('today / 7 days / all with partial and no-price handling', () => {
    expect(strip(renderWindows({ today: { usd: 0.71, partial: false }, week: { usd: 9.1, partial: true }, all: { usd: null, partial: false } }, o)).trim())
      .toBe('today ~$0.71 · 7 days ~$9.10+ · all no price');
  });
});

describe('renderSessions', () => {
  it('formats when as today / yesterday / date, and truncates the prompt to the width', () => {
    const today = new Date(2026, 10, 9, 9, 5);
    const yesterday = new Date(2026, 10, 8, 8, 2);
    const older = new Date(2026, 10, 3, 14, 10);
    const ls = lines(renderSessions([
      rec({ startedAt: today.toISOString() }),
      rec({ startedAt: yesterday.toISOString(), agent: 'codex', model: 'gpt-6-astra', estCostUsd: null, totals: { input: 44_000, cacheRead: 0, cacheWrite: 0, output: 60, reasoning: 0 } }),
      rec({ startedAt: older.toISOString(), estCostUsd: 1.5, costPartial: true, firstPrompt: null }),
    ], { ...o, cols: 100 }));
    expect(ls[0]).toMatch(/when\s+agent\s+model\s+turns\s+tokens\s+est\.\$\s+first prompt/);
    expect(ls[1]).toMatch(/^\s*today 09:05\s+claude\s+Fable 5\.1\s+1\s+115\.3k\s+~\$0\.33\s+Run the shell command/);
    expect(ls[2]).toMatch(/^\s*yesterday 08:02\s+codex\s+GPT-6 Astra\s+1\s+44\.1k\s+no price\s+Run the shell/);
    expect(ls[3]).toMatch(/^\s*Nov 3 14:10\s+claude\s+Fable 5\.1\s+1\s+115\.3k\s+~\$1\.50\+\s*$/);
    for (const l of ls) expect(l.length).toBeLessThanOrEqual(100);
    expect(ls[1].endsWith('…')).toBe(true);
  });
  it('empty state', () => {
    expect(strip(renderSessions([], o))).toContain('no sessions yet');
  });
});
