import { costUsd, type PricingTable } from './pricing.js';
import { hasUsage, type SessionMetrics, type Turn } from './types.js';

export interface CostResult {
  /** Priced subset in USD; null only when nothing at all could be priced. */
  usd: number | null;
  /** true when some turns or files had no usable price and were left out. */
  partial: boolean;
}

/** Cost of one turn at its own model, else the session's model. */
export function turnCost(table: PricingTable, t: Turn, fallbackModel: string | null): number | null {
  return costUsd(table, t.model ?? fallbackModel, t.usage);
}

/** Σ per turn, so a mid-session model switch is priced correctly. */
export function sessionCost(table: PricingTable, m: SessionMetrics): CostResult {
  let usd = 0;
  let priced = 0;
  let unpriced = 0;
  for (const t of m.costTurns) {
    if (!hasUsage(t.usage)) continue; // a prompt with no reply costs nothing, whatever the model
    const c = turnCost(table, t, m.model);
    if (c === null) unpriced++;
    else {
      usd += c;
      priced++;
    }
  }
  if (priced === 0 && unpriced > 0) return { usd: null, partial: false };
  return { usd, partial: unpriced > 0 };
}

/** Combine several results (files, sessions): null only when every part was null. */
export function sumCosts(parts: CostResult[]): CostResult {
  let usd = 0;
  let any = false;
  let partial = false;
  for (const p of parts) {
    if (p.usd === null) partial = true;
    else {
      usd += p.usd;
      any = true;
    }
    if (p.partial) partial = true;
  }
  if (!any) return { usd: parts.length ? null : 0, partial: false };
  return { usd, partial };
}
