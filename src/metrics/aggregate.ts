import { addUsage, emptyUsage, type SessionMetrics, type Turn, type TurnEvent } from './types.js';

/** Wall time of a turn in ms; null when a timestamp is missing or the span is not positive. */
export function latencyMs(t: Turn): number | null {
  if (!t.startedAt || !t.completedAt) return null;
  const ms = Date.parse(t.completedAt) - Date.parse(t.startedAt);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/** Output tokens per second over the turn; null without a latency or without output. */
export function tokPerSec(t: Turn): number | null {
  const ms = latencyMs(t);
  if (ms === null || t.usage.output <= 0) return null;
  return t.usage.output / (ms / 1000);
}

function average(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/** Folds partial TurnEvents into Turns keyed by turnId, in first-seen order. */
export class Aggregator {
  private readonly turns = new Map<string, Turn>();

  apply(ev: TurnEvent): void {
    let t = this.turns.get(ev.turnId);
    if (!t) {
      t = { turnId: ev.turnId, usage: emptyUsage() };
      this.turns.set(ev.turnId, t);
    }
    if (ev.startedAt && !t.startedAt) t.startedAt = ev.startedAt;
    if (ev.completedAt) t.completedAt = ev.completedAt;
    if (ev.model) t.model = ev.model;
    if (ev.usage) t.usage = addUsage(t.usage, ev.usage);
  }

  metrics(): SessionMetrics {
    const turns = [...this.turns.values()];
    const totals = turns.reduce((acc, t) => addUsage(acc, t.usage), emptyUsage());
    const latencies = turns.map(latencyMs).filter((x): x is number => x !== null);
    const rates = turns.map(tokPerSec).filter((x): x is number => x !== null);
    const lastWithModel = [...turns].reverse().find((t) => t.model);
    return {
      turns,
      turnCount: turns.length,
      totals,
      model: lastWithModel?.model ?? null,
      lastLatencyMs: latencies.length ? latencies[latencies.length - 1] : null,
      avgLatencyMs: average(latencies),
      lastTokPerSec: rates.length ? rates[rates.length - 1] : null,
      avgTokPerSec: average(rates),
    };
  }
}
