import { describe, expect, it } from 'vitest';
import { renderComparison, renderSessionBlock } from '../../src/hub/summary.js';
import type { SessionMetrics } from '../../src/metrics/types.js';
import type { AgentTotals } from '../../src/store/index.js';

// eslint-disable-next-line no-control-regex
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

const metrics: SessionMetrics = {
  turns: [],
  turnCount: 7,
  totals: { input: 48_200, cacheRead: 31_000, cacheWrite: 0, output: 6_100, reasoning: 0 },
  model: 'gpt-6-astra',
  lastLatencyMs: 3_800,
  avgLatencyMs: 3_600,
  lastTokPerSec: 41,
  avgTokPerSec: 44.4,
};

const rows: AgentTotals[] = [
  { agent: 'claude', model: 'claude-fable-5-1', sessions: 3, totals: { input: 100_000, cacheRead: 100_000, cacheWrite: 12_000, output: 12_000, reasoning: 0 }, estCostUsd: 1.84, avgLatencyMs: 4_100, avgTokPerSec: 52 },
  { agent: 'codex', model: 'gpt-6-astra', sessions: 2, totals: { input: 90_000, cacheRead: 0, cacheWrite: 0, output: 6_000, reasoning: 0 }, estCostUsd: null, avgLatencyMs: 3_600, avgTokPerSec: 44 },
];

describe('renderSessionBlock', () => {
  it('shows agent, model, elapsed, turns, tokens, cost, latency and tok/s', () => {
    const s = strip(renderSessionBlock('codex', metrics, 862_000, 0.4712));
    expect(s).toContain('codex · gpt-6-astra');
    expect(s).toContain('14m22s');
    expect(s).toContain('7 turns');
    expect(s).toContain('in 48.2k');
    expect(s).toContain('out 6.1k');
    expect(s).toContain('cache 31.0k');
    expect(s).toContain('~$0.47');
    expect(s).toContain('avg 3.6s');
    expect(s).toContain('44 tok/s');
  });
  it('shows — for unknown cost and handles a session with no turns', () => {
    const s = strip(renderSessionBlock('claude', { ...metrics, turnCount: 0, model: null, avgLatencyMs: null, avgTokPerSec: null }, 5_000, null));
    expect(s).toContain('0 turns');
    expect(s).toContain('—');
    expect(s).not.toContain('tok/s');
  });
});

describe('renderComparison', () => {
  it('renders one aligned row per agent plus a header', () => {
    const lines = strip(renderComparison(rows, [])).split('\n').filter((l) => l.trim());
    expect(lines[0]).toMatch(/agent\s+model\s+sess\s+tokens\s+est\.\$\s+avg lat\s+tok\/s/);
    expect(lines[1]).toMatch(/^\s*claude\s+claude-fable-5-1\s+3\s+224\.0k\s+~\$1\.84\s+4\.1s\s+52\s*$/);
    expect(lines[2]).toMatch(/^\s*codex\s+gpt-6-astra\s+2\s+96\.0k\s+no price\s+3\.6s\s+44\s*$/);
    // columns line up: every "tokens" value ends where the header's "tokens" ends
    const col = lines[0].indexOf('tokens') + 'tokens'.length;
    expect(lines[1].slice(0, col).trimEnd().endsWith('224.0k')).toBe(true);
    expect(lines[2].slice(0, col).trimEnd().endsWith('96.0k')).toBe(true);
  });
  it('footnotes unpriced models', () => {
    const s = strip(renderComparison(rows, ['gpt-6-astra']));
    expect(s).toContain('no price for gpt-6-astra');
    expect(s).toContain('pricing.json');
  });
  it('says so when there is no history', () => {
    expect(strip(renderComparison([], []))).toContain('no sessions yet');
  });
});
