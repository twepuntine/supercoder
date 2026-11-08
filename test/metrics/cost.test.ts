import { describe, expect, it } from 'vitest';
import { Aggregator, MultiAggregator } from '../../src/metrics/aggregate.js';
import { sessionCost, turnCost } from '../../src/metrics/cost.js';
import { loadPricing } from '../../src/metrics/pricing.js';
import { emptyUsage } from '../../src/metrics/types.js';

const t = loadPricing();
const M = 1_000_000;

describe('turnCost', () => {
  it('prices a turn at its own model, falling back to the session model', () => {
    const u = { ...emptyUsage(), input: M, output: M };
    expect(turnCost(t, { turnId: 'a', model: 'claude-opus-5-5', usage: u }, 'claude-haiku-5-5')).toBeCloseTo(4 + 20, 6);
    expect(turnCost(t, { turnId: 'b', usage: u }, 'claude-haiku-5-5')).toBeCloseTo(0.1 + 0.5, 6);
    expect(turnCost(t, { turnId: 'c', usage: u }, null)).toBeNull();
    expect(turnCost(t, { turnId: 'd', model: 'gpt-6-astra', usage: u }, 'claude-opus-5-5')).toBeNull();
  });
});

describe('sessionCost', () => {
  const session = (turns: { model?: string; output: number }[]) => {
    const agg = new Aggregator();
    turns.forEach((x, i) => agg.apply({ turnId: `t${i}`, model: x.model, usage: { input: 0, output: x.output } }));
    return agg.metrics();
  };

  it('sums per turn at each turn\'s model (a model switch is not priced at the last model)', () => {
    const m = session([{ model: 'claude-opus-5-5', output: M }, { model: 'claude-haiku-5-5', output: M }]);
    expect(m.model).toBe('claude-haiku-5-5');
    expect(sessionCost(t, m)).toEqual({ usd: expect.closeTo(20 + 0.5, 6), partial: false });
  });

  it('is partial when some turns cannot be priced', () => {
    const m = session([{ model: 'claude-opus-5-5', output: M }, { model: 'gpt-6-astra', output: M }]);
    const c = sessionCost(t, m);
    expect(c.partial).toBe(true);
    expect(c.usd).toBeCloseTo(20, 6);
  });

  it('is null and not partial when nothing can be priced', () => {
    expect(sessionCost(t, session([{ model: 'gpt-6-astra', output: M }]))).toEqual({ usd: null, partial: false });
  });

  it('a turn without a model uses the session model; an empty session costs 0', () => {
    const m = session([{ model: 'claude-sonnet-5-5', output: M }, { output: M }]);
    expect(sessionCost(t, m)).toEqual({ usd: expect.closeTo(10 + 10, 6), partial: false });
    expect(sessionCost(t, new Aggregator().metrics())).toEqual({ usd: 0, partial: false });
  });
});

describe('sessionCost review fixes', () => {
  it('prices every file\'s turns (subagents included)', () => {
    const multi = new MultiAggregator();
    multi.forFile('/p/s.jsonl', false).apply({ turnId: 'h', model: 'claude-opus-5-5', usage: { output: M } });
    multi.forFile('/p/s/subagents/a.jsonl', true).apply({ turnId: 'r', model: 'claude-opus-5-5', usage: { output: M } });
    expect(sessionCost(t, multi.metrics())).toEqual({ usd: expect.closeTo(40, 6), partial: false });
  });
  it('a prompt-only turn (no usage, no model) costs nothing and is not "unpriced"', () => {
    const a = new Aggregator();
    a.apply({ turnId: 'abandoned', startedAt: '2026-01-01T00:00:00.000Z' });
    a.apply({ turnId: 'real', model: 'claude-opus-5-5', usage: { output: M } });
    expect(sessionCost(t, a.metrics())).toEqual({ usd: expect.closeTo(20, 6), partial: false });
    const only = new Aggregator();
    only.apply({ turnId: 'abandoned', startedAt: '2026-01-01T00:00:00.000Z' });
    expect(sessionCost(t, only.metrics())).toEqual({ usd: 0, partial: false });
  });
});
