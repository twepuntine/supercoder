import { describe, expect, it } from 'vitest';
import { defaultConfig, type Config } from '../src/config.js';
import { decideMeter, type MeterInputs } from '../src/meter.js';
import { Aggregator } from '../src/metrics/aggregate.js';
import { loadPricing } from '../src/metrics/pricing.js';

const pricing = loadPricing();
const T0 = '2026-01-01T00:00:00.000Z';
const T40 = '2026-01-01T00:00:40.000Z';

/** One completed 40-second turn on the given model with 10k output tokens (≈ $0.20 on opus-5-5). */
function metricsFor(model: string | null, opts: { output?: number; turnMs?: number; context?: number } = {}) {
  const a = new Aggregator();
  a.apply({ turnId: 't1', startedAt: T0, model: model ?? undefined });
  a.apply({
    turnId: 't1',
    usage: { input: opts.context ?? 1000, output: opts.output ?? 10_000 },
    completedAt: new Date(Date.parse(T0) + (opts.turnMs ?? 40_000)).toISOString(),
  });
  return a.metrics();
}

function inputs(over: Partial<MeterInputs> = {}, cfg: Partial<Config> = {}): MeterInputs {
  return {
    agent: 'claude',
    project: 'sc-e2e',
    metrics: metricsFor('claude-opus-5-5'),
    pricing,
    config: { ...defaultConfig(), ...cfg },
    elapsedMs: 26_000,
    now: Date.parse(T40) + 1000,
    lastTurnCompletedAt: Date.parse(T40),
    budgetAlerted: false,
    longTurnAlertedFor: 0,
    ...over,
  };
}

describe('decideMeter', () => {
  it('builds the bar state from metrics, pricing and config', () => {
    const d = decideMeter(inputs());
    expect(d.state.agent).toBe('claude');
    expect(d.state.model).toBe('claude-opus-5-5');
    expect(d.state.modelName).toBe('Opus 5.5');
    expect(d.state.estCostUsd).toBeCloseTo(0.004 + 0.2, 6);
    expect(d.state.priced).toBe(true);
    expect(d.state.lastTurnCostUsd).toBeCloseTo(0.204, 6);
    expect(d.state.lastTurnMs).toBe(40_000);
    expect(d.state.lastTokPerSec).toBe(250);
    expect(d.state.contextTokens).toBe(1000);
    expect(d.state.contextWindow).toBe(1_000_000); // from pricing.json
    expect(d.state.elapsedMs).toBe(26_000);
    expect(d.state.style).toBe('inverse');
    expect(d.state.ascii).toBe(false);
  });

  it('shows the per-turn delta for five seconds after a turn completes', () => {
    expect(decideMeter(inputs({ now: Date.parse(T40) + 1000 })).state.showDelta).toBe(true);
    expect(decideMeter(inputs({ now: Date.parse(T40) + 4999 })).state.showDelta).toBe(true);
    expect(decideMeter(inputs({ now: Date.parse(T40) + 6000 })).state.showDelta).toBe(false);
    expect(decideMeter(inputs({ lastTurnCompletedAt: null })).state.showDelta).toBe(false);
  });

  it('rings once when the budget is crossed, and marks it alerted', () => {
    const first = decideMeter(inputs({}, { budgetUsd: 0.1 }));
    expect(first.state.overBudget).toBe(true);
    expect(first.ringBell).toBe(true);
    expect(first.budgetAlerted).toBe(true);
    const second = decideMeter(inputs({ budgetAlerted: true, longTurnAlertedFor: 1 }, { budgetUsd: 0.1 }));
    expect(second.state.overBudget).toBe(true);
    expect(second.ringBell).toBe(false);
    expect(decideMeter(inputs({}, { budgetUsd: 5 })).state.overBudget).toBe(false);
  });

  it('rings once per long turn (after the agent has gone quiet)', () => {
    const quiet = Date.parse(T40) + 6000;
    const d1 = decideMeter(inputs({ now: quiet }, { longTurnSeconds: 30 }));
    expect(d1.ringBell).toBe(true);
    expect(d1.longTurnAlertedFor).toBe(1);
    const d2 = decideMeter(inputs({ now: quiet, longTurnAlertedFor: 1 }, { longTurnSeconds: 30 }));
    expect(d2.ringBell).toBe(false);
    const short = decideMeter(inputs({ now: quiet, metrics: metricsFor('claude-opus-5-5', { turnMs: 10_000 }) }, { longTurnSeconds: 30 }));
    expect(short.ringBell).toBe(false);
    expect(short.longTurnAlertedFor).toBe(0);
  });

  it('never rings when the bell is off', () => {
    const d = decideMeter(inputs({ now: Date.parse(T40) + 6000 }, { bell: false, budgetUsd: 0.1, longTurnSeconds: 30 }));
    expect(d.state.overBudget).toBe(true);
    expect(d.ringBell).toBe(false);
    expect(d.budgetAlerted).toBe(true);
  });

  it('priced is false for an unpriced model with usage, true for an empty session', () => {
    const unpriced = decideMeter(inputs({ metrics: metricsFor('gpt-6-astra') }));
    expect(unpriced.state.priced).toBe(false);
    expect(unpriced.state.estCostUsd).toBeNull();
    expect(unpriced.state.modelName).toBe('GPT-6 Astra');
    const empty = decideMeter(inputs({ metrics: new Aggregator().metrics(), lastTurnCompletedAt: null }));
    expect(empty.state.priced).toBe(true);
    expect(empty.state.estCostUsd).toBe(0);
    expect(empty.state.contextTokens).toBeNull();
    expect(empty.state.lastTurnCostUsd).toBeNull();
  });

  it('prefers the context window the log reported over the bundled one, and passes style/ascii through', () => {
    const a = new Aggregator();
    a.apply({ turnId: 't', startedAt: T0, model: 'gpt-6-astra', contextWindow: 258_400 });
    a.apply({ turnId: 't', usage: { input: 44_000, cacheRead: 100, output: 5 }, completedAt: T40 });
    const d = decideMeter(inputs({ metrics: a.metrics() }, { barStyle: 'dim', ascii: true }));
    expect(d.state.contextWindow).toBe(258_400);
    expect(d.state.contextTokens).toBe(44_100);
    expect(d.state.style).toBe('dim');
    expect(d.state.ascii).toBe(true);
  });
});

describe('decideMeter project', () => {
  it('passes the project name through to the bar', () => {
    expect(decideMeter(inputs()).state.project).toBe('sc-e2e');
  });
});

describe('decideMeter review fixes', () => {
  it('the long-turn bell waits for the turn to go quiet and does not ring again when the next turn opens', () => {
    // still active (delta window): no ring yet
    const active = decideMeter(inputs({ now: Date.parse(T40) + 1000 }, { longTurnSeconds: 30 }));
    expect(active.ringBell).toBe(false);
    expect(active.longTurnAlertedFor).toBe(0);
    // quiet for 5 s: ring once
    const quiet = decideMeter(inputs({ now: Date.parse(T40) + 6000 }, { longTurnSeconds: 30 }));
    expect(quiet.ringBell).toBe(true);
    expect(quiet.longTurnAlertedFor).toBe(1);
    // next human prompt opens turn 2 while lastLatency still belongs to turn 1: no second ring
    const m = metricsFor('claude-opus-5-5');
    const a = new Aggregator();
    for (const tr of m.turns) { a.apply({ turnId: tr.turnId, startedAt: tr.startedAt, model: tr.model, usage: tr.usage }); a.apply({ turnId: tr.turnId, completedAt: tr.completedAt }); }
    a.apply({ turnId: 't2', startedAt: '2026-01-01T00:01:00.000Z' });
    const next = decideMeter(inputs({ metrics: a.metrics(), now: Date.parse(T40) + 60_000, longTurnAlertedFor: 1 }, { longTurnSeconds: 30 }));
    expect(next.state.lastTurnMs).toBe(40_000);
    expect(next.ringBell).toBe(false);
    expect(next.longTurnAlertedFor).toBe(1);
  });
});
