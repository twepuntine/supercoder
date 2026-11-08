import { describe, expect, it } from 'vitest';
import { Aggregator, MultiAggregator, latencyMs, latestCompletedAt, tokPerSec } from '../../src/metrics/aggregate.js';
import { addUsage, emptyUsage } from '../../src/metrics/types.js';

const T0 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-01T00:00:02.000Z';
const T5 = '2026-01-01T00:00:05.000Z';

describe('usage helpers', () => {
  it('emptyUsage is all zeros', () => {
    expect(emptyUsage()).toEqual({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 });
  });
  it('addUsage sums partial usage onto a total', () => {
    expect(addUsage({ input: 1, cacheRead: 2, cacheWrite: 3, output: 4, reasoning: 5 }, { output: 6, reasoning: 1 }))
      .toEqual({ input: 1, cacheRead: 2, cacheWrite: 3, output: 10, reasoning: 6 });
  });
});

describe('Aggregator', () => {
  it('merges partial events for one turn', () => {
    const a = new Aggregator();
    a.apply({ turnId: 't1', startedAt: T0 });
    a.apply({ turnId: 't1', usage: { input: 100, output: 20 }, model: 'm' });
    a.apply({ turnId: 't1', usage: { output: 30, cacheRead: 5 }, completedAt: T2 });
    const m = a.metrics();
    expect(m.turnCount).toBe(1);
    expect(m.totals).toEqual({ input: 100, cacheRead: 5, cacheWrite: 0, output: 50, reasoning: 0 });
    expect(m.lastLatencyMs).toBe(2000);
    expect(m.lastTokPerSec).toBe(25);
    expect(m.model).toBe('m');
  });

  it('startedAt is first-wins, completedAt and model are last-wins', () => {
    const a = new Aggregator();
    a.apply({ turnId: 't1', startedAt: T2, model: 'old' });
    a.apply({ turnId: 't1', startedAt: T0 });
    a.apply({ turnId: 't1', completedAt: T2 });
    a.apply({ turnId: 't1', completedAt: T5, model: 'new' });
    const t = a.metrics().turns[0];
    expect(t.startedAt).toBe(T2);
    expect(t.completedAt).toBe(T5);
    expect(t.model).toBe('new');
  });

  it('averages ignore turns without both timestamps', () => {
    const a = new Aggregator();
    a.apply({ turnId: 't1', startedAt: T0 });
    a.apply({ turnId: 't1', completedAt: T2, usage: { output: 100 } });
    a.apply({ turnId: 't2', startedAt: T5, usage: { output: 7 } });
    const m = a.metrics();
    expect(m.turnCount).toBe(2);
    expect(m.avgLatencyMs).toBe(2000);
    expect(m.avgTokPerSec).toBe(50);
    expect(m.lastLatencyMs).toBe(2000);
    expect(m.lastTokPerSec).toBe(50);
  });

  it('turns are reported in first-seen order', () => {
    const a = new Aggregator();
    a.apply({ turnId: 'b', startedAt: T0 });
    a.apply({ turnId: 'a', startedAt: T2 });
    a.apply({ turnId: 'b', completedAt: T5 });
    expect(a.metrics().turns.map((t) => t.turnId)).toEqual(['b', 'a']);
  });

  it('empty aggregator yields zeros and nulls', () => {
    const m = new Aggregator().metrics();
    expect(m.turnCount).toBe(0);
    expect(m.totals).toEqual(emptyUsage());
    expect(m.model).toBeNull();
    expect(m.lastLatencyMs).toBeNull();
    expect(m.avgLatencyMs).toBeNull();
    expect(m.lastTokPerSec).toBeNull();
    expect(m.avgTokPerSec).toBeNull();
  });
});

describe('latencyMs / tokPerSec', () => {
  it('latency is completedAt − startedAt, null when either is missing', () => {
    expect(latencyMs({ turnId: 't', startedAt: T0, completedAt: T2, usage: emptyUsage() })).toBe(2000);
    expect(latencyMs({ turnId: 't', startedAt: T0, usage: emptyUsage() })).toBeNull();
    expect(latencyMs({ turnId: 't', completedAt: T2, usage: emptyUsage() })).toBeNull();
  });
  it('latency is null for zero or negative duration', () => {
    expect(latencyMs({ turnId: 't', startedAt: T2, completedAt: T2, usage: emptyUsage() })).toBeNull();
    expect(latencyMs({ turnId: 't', startedAt: T2, completedAt: T0, usage: emptyUsage() })).toBeNull();
  });
  it('tokPerSec is output ÷ seconds, null for no latency or zero output', () => {
    expect(tokPerSec({ turnId: 't', startedAt: T0, completedAt: T2, usage: { ...emptyUsage(), output: 50 } })).toBe(25);
    expect(tokPerSec({ turnId: 't', startedAt: T0, completedAt: T2, usage: emptyUsage() })).toBeNull();
    expect(tokPerSec({ turnId: 't', startedAt: T0, usage: { ...emptyUsage(), output: 50 } })).toBeNull();
  });
});

describe('Aggregator v2 fields', () => {
  it('keeps the first prompt, the latest context window, and the last turn\'s context tokens', () => {
    const a = new Aggregator();
    a.apply({ turnId: 't1', startedAt: T0, prompt: 'first question' });
    a.apply({ turnId: 't1', prompt: 'ignored later prompt', usage: { input: 100, cacheRead: 50, cacheWrite: 10, output: 20 }, completedAt: T2 });
    a.apply({ turnId: 't1', contextWindow: 200_000 });
    a.apply({ turnId: 't2', startedAt: T5, prompt: 'second', contextWindow: 258_400 });
    a.apply({ turnId: 't2', usage: { input: 300, cacheRead: 0, cacheWrite: 0, output: 40, reasoning: 10 } });
    const m = a.metrics();
    expect(m.firstPrompt).toBe('first question');
    expect(m.turns[0].prompt).toBe('first question');
    expect(m.lastContextTokens).toBe(300);
    expect(m.lastContextWindow).toBe(258_400);
    expect(m.turnsWithTime).toBe(1);
    expect(m.sumTurnMs).toBe(2000);
    expect(m.reasoningShare).toBeCloseTo(10 / 60, 6);
  });

  it('lastContext falls back to the last turn that had usage, and reasoningShare is null without output', () => {
    const a = new Aggregator();
    a.apply({ turnId: 't1', usage: { input: 10, cacheRead: 5, cacheWrite: 0, output: 0 } });
    a.apply({ turnId: 't2', startedAt: T0 });
    const m = a.metrics();
    expect(m.lastContextTokens).toBe(15);
    expect(m.lastContextWindow).toBeNull();
    expect(m.reasoningShare).toBeNull();
    expect(new Aggregator().metrics().firstPrompt).toBeNull();
    expect(new Aggregator().metrics().lastContextTokens).toBeNull();
  });
});

describe('MultiAggregator', () => {
  it('counts turns from primary files only, tokens from every file', () => {
    const multi = new MultiAggregator();
    const main = multi.forFile('/p/s1.jsonl', false);
    main.apply({ turnId: 'h1', startedAt: T0, prompt: 'hello', model: 'm' });
    main.apply({ turnId: 'h1', usage: { input: 100, output: 10 }, completedAt: T2 });
    main.apply({ turnId: 'h2', startedAt: T5, usage: { output: 5 } });
    const sub = multi.forFile('/p/s1/subagents/a.jsonl', true);
    sub.apply({ turnId: 'r1', usage: { input: 1000, output: 100, reasoning: 50 }, model: 'sub-m' });
    sub.apply({ turnId: 'r2', usage: { input: 1000, output: 100 } });
    sub.apply({ turnId: 'r3', usage: { input: 1000, output: 100 } });
    const m = multi.metrics();
    expect(m.turnCount).toBe(2);
    expect(m.turns.map((t) => t.turnId)).toEqual(['h1', 'h2']);
    expect(m.firstPrompt).toBe('hello');
    expect(m.model).toBe('m');
    expect(m.totals).toEqual({ input: 3100, cacheRead: 0, cacheWrite: 0, output: 315, reasoning: 50 });
    expect(m.reasoningShare).toBeCloseTo(50 / 315, 6);
    expect(m.lastLatencyMs).toBe(2000);
    expect(m.turnsWithTime).toBe(1);
    expect(multi.files().sort()).toEqual(['/p/s1.jsonl', '/p/s1/subagents/a.jsonl']);
    expect(multi.forFile('/p/s1.jsonl', false)).toBe(main);
  });

  it('with no primary file yet, reports zero turns but still sums subagent tokens', () => {
    const multi = new MultiAggregator();
    multi.forFile('/p/x/subagents/a.jsonl', true).apply({ turnId: 'r', usage: { output: 7 } });
    const m = multi.metrics();
    expect(m.turnCount).toBe(0);
    expect(m.totals.output).toBe(7);
  });
});

describe('MultiAggregator cost turns and latest activity (review fixes)', () => {
  it('exposes every file\'s turns for pricing, primary turns for counting', () => {
    const multi = new MultiAggregator();
    multi.forFile('/p/s.jsonl', false).apply({ turnId: 'h', model: 'claude-opus-5-5', usage: { output: 1_000_000 } });
    multi.forFile('/p/s/subagents/a.jsonl', true).apply({ turnId: 'r', model: 'claude-opus-5-5', usage: { output: 1_000_000 } });
    const m = multi.metrics();
    expect(m.turnCount).toBe(1);
    expect(m.costTurns.length).toBe(2);
    expect(new Aggregator().metrics().costTurns).toEqual([]);
    const single = new Aggregator();
    single.apply({ turnId: 'x', usage: { output: 1 } });
    const sm = single.metrics();
    expect(sm.costTurns).toBe(sm.turns);
  });

  it('latestCompletedAt follows the newest timed turn as assistant lines keep arriving', () => {
    const a = new Aggregator();
    a.apply({ turnId: 't1', startedAt: T0 });
    expect(latestCompletedAt(a.metrics())).toBeNull();
    a.apply({ turnId: 't1', completedAt: T2, usage: { output: 1 } });
    expect(latestCompletedAt(a.metrics())).toBe(T2);
    a.apply({ turnId: 't1', completedAt: T5, usage: { output: 1 } });
    expect(latestCompletedAt(a.metrics())).toBe(T5);
    a.apply({ turnId: 't2', startedAt: T5 });
    expect(latestCompletedAt(a.metrics())).toBe(T5); // t2 not timed yet
  });
});
