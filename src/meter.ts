import type { AgentId } from './agents/types.js';
import type { Config } from './config.js';
import { sessionCost, turnCost } from './metrics/cost.js';
import { contextWindowFor, displayName, findPrice, type PricingTable } from './metrics/pricing.js';
import { hasUsage, type SessionMetrics } from './metrics/types.js';
import type { MeterState } from './pty/statusLine.js';

export const DELTA_VISIBLE_MS = 5000;

export interface MeterInputs {
  agent: AgentId;
  /** Folder name of the project, shown first on the bar. */
  project: string | null;
  metrics: SessionMetrics;
  pricing: PricingTable;
  config: Config;
  elapsedMs: number;
  /** ms epoch */
  now: number;
  /** ms epoch when the latest turn completed; null before the first completion. */
  lastTurnCompletedAt: number | null;
  budgetAlerted: boolean;
  /** turnCount at the last long-turn alert (0 = never). */
  longTurnAlertedFor: number;
}

export interface MeterDecision {
  state: MeterState;
  ringBell: boolean;
  budgetAlerted: boolean;
  longTurnAlertedFor: number;
}

/** Pure: everything the bar shows and whether the terminal bell should ring this tick. */
export function decideMeter(i: MeterInputs): MeterDecision {
  const m = i.metrics;
  const cost = sessionCost(i.pricing, m);
  const anyUsage = hasUsage(m.totals);
  // Before anything is billed, an unknown model is assumed priced so the bar reads ~$0.00, not "no price".
  const priced = cost.usd !== null || (!anyUsage && (m.model === null || findPrice(i.pricing, m.model) !== null));
  const lastWithUsage = [...m.turns].reverse().find((t) => hasUsage(t.usage));
  const lastTurnCostUsd = lastWithUsage ? turnCost(i.pricing, lastWithUsage, m.model) : null;

  const overBudget = i.config.budgetUsd !== null && cost.usd !== null && cost.usd >= i.config.budgetUsd;
  const showDelta = i.lastTurnCompletedAt !== null && i.now - i.lastTurnCompletedAt < DELTA_VISIBLE_MS;
  // A turn counts as "finished" once the agent has been quiet for the delta window; the alert is
  // keyed on completed turns so the next human prompt cannot re-trigger it.
  const longTurn = m.lastLatencyMs !== null && m.lastLatencyMs >= i.config.longTurnSeconds * 1000 && m.turnsWithTime > 0;
  const longTurnPending = longTurn && !showDelta && m.turnsWithTime > i.longTurnAlertedFor;

  const ringBudget = overBudget && !i.budgetAlerted;
  const ringLong = longTurnPending;

  return {
    state: {
      project: i.project,
      agent: i.agent,
      model: m.model,
      modelName: displayName(i.pricing, m.model),
      elapsedMs: i.elapsedMs,
      totals: m.totals,
      estCostUsd: cost.usd ?? (priced ? 0 : null),
      priced,
      lastTurnCostUsd,
      showDelta,
      lastTurnMs: m.lastLatencyMs,
      lastTokPerSec: m.lastTokPerSec,
      contextTokens: m.lastContextTokens,
      contextWindow: m.lastContextWindow ?? contextWindowFor(i.pricing, m.model),
      overBudget,
      style: i.config.barStyle,
      ascii: i.config.ascii,
    },
    ringBell: i.config.bell && (ringBudget || ringLong),
    budgetAlerted: i.budgetAlerted || overBudget,
    longTurnAlertedFor: longTurnPending ? m.turnsWithTime : i.longTurnAlertedFor,
  };
}
