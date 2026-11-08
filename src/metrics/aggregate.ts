import { addUsage, emptyUsage, hasUsage, type SessionMetrics, type Turn, type TurnEvent } from './types.js';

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

/** Tokens the turn sent as context: uncached input plus cache reads and writes. */
export function contextTokens(t: Turn): number {
  return t.usage.input + t.usage.cacheRead + t.usage.cacheWrite;
}

function average(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/** Fold a list of turns (already merged) into session metrics; totals may be overridden by a caller that owns more files. */
export function metricsFromTurns(turns: Turn[], totalsOverride?: ReturnType<typeof emptyUsage>, costTurns: Turn[] = turns): SessionMetrics {
  const totals = totalsOverride ?? turns.reduce((acc, t) => addUsage(acc, t.usage), emptyUsage());
  const latencies = turns.map(latencyMs).filter((x): x is number => x !== null);
  const rates = turns.map(tokPerSec).filter((x): x is number => x !== null);
  const lastWithModel = [...turns].reverse().find((t) => t.model);
  const lastWithUsage = [...turns].reverse().find((t) => hasUsage(t.usage));
  const lastWithWindow = [...turns].reverse().find((t) => t.contextWindow);
  const firstWithPrompt = turns.find((t) => t.prompt);
  return {
    turns,
    costTurns,
    turnCount: turns.length,
    totals,
    model: lastWithModel?.model ?? null,
    lastLatencyMs: latencies.length ? latencies[latencies.length - 1] : null,
    avgLatencyMs: average(latencies),
    lastTokPerSec: rates.length ? rates[rates.length - 1] : null,
    avgTokPerSec: average(rates),
    firstPrompt: firstWithPrompt?.prompt ?? null,
    lastContextTokens: lastWithUsage ? contextTokens(lastWithUsage) : null,
    lastContextWindow: lastWithWindow?.contextWindow ?? null,
    turnsWithTime: latencies.length,
    sumTurnMs: latencies.reduce((a, b) => a + b, 0),
    reasoningShare: totals.output > 0 ? totals.reasoning / totals.output : null,
  };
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
    if (ev.prompt && !t.prompt) t.prompt = ev.prompt;
    if (ev.contextWindow) t.contextWindow = ev.contextWindow;
  }

  turnList(): Turn[] {
    return [...this.turns.values()];
  }

  totals() {
    return this.turnList().reduce((acc, t) => addUsage(acc, t.usage), emptyUsage());
  }

  metrics(): SessionMetrics {
    return metricsFromTurns(this.turnList());
  }
}

/**
 * One Aggregator per log file a launch touches. Turns, prompts and turn timing come from
 * primary transcripts only; tokens (and so cost and reasoning share) come from every file,
 * so a Claude subagent's work is paid for but never counted as the human's turns.
 */
export class MultiAggregator {
  private readonly perFile = new Map<string, { agg: Aggregator; isSubagent: boolean }>();

  forFile(file: string, isSubagent: boolean): Aggregator {
    let e = this.perFile.get(file);
    if (!e) {
      e = { agg: new Aggregator(), isSubagent };
      this.perFile.set(file, e);
    }
    return e.agg;
  }

  files(): string[] {
    return [...this.perFile.keys()];
  }

  metrics(): SessionMetrics {
    const primaryTurns: Turn[] = [];
    const allTurns: Turn[] = [];
    let totals = emptyUsage();
    for (const { agg, isSubagent } of this.perFile.values()) {
      totals = addUsage(totals, agg.totals());
      const list = agg.turnList();
      allTurns.push(...list);
      if (!isSubagent) primaryTurns.push(...list);
    }
    return metricsFromTurns(primaryTurns, totals, allTurns);
  }
}

/** completedAt of the newest timed primary turn — "the last moment the agent answered". */
export function latestCompletedAt(m: SessionMetrics): string | null {
  let best: string | null = null;
  for (const t of m.turns) {
    if (latencyMs(t) === null || !t.completedAt) continue;
    if (best === null || t.completedAt > best) best = t.completedAt;
  }
  return best;
}
