import { readFileSync } from 'node:fs';
import type { TokenUsage } from './types.js';

/** USD per 1M tokens. null = unknown. */
export interface ModelPrice {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}

export type PricingTable = Record<string, ModelPrice>;

// Works both from src/ (tsx) and dist/ (tsc): the file sits two levels up either way.
const BUNDLED_URL = new URL('../../pricing.json', import.meta.url);

function readTable(path: string | URL): PricingTable {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    const table: PricingTable = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key.startsWith('_') || typeof value !== 'object' || value === null) continue;
      const v = value as Partial<ModelPrice>;
      table[key] = {
        input: numOrNull(v.input),
        output: numOrNull(v.output),
        cacheRead: numOrNull(v.cacheRead),
        cacheWrite: numOrNull(v.cacheWrite),
      };
    }
    return table;
  } catch {
    return {};
  }
}

function numOrNull(x: unknown): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

/** Bundled table merged with the user's override file (override keys win). */
export function loadPricing(userOverridePath?: string): PricingTable {
  const bundled = readTable(BUNDLED_URL);
  const override = userOverridePath ? readTable(userOverridePath) : {};
  return { ...bundled, ...override };
}

/** The entry whose key is the longest prefix of the model id. */
export function findPrice(table: PricingTable, model: string | null): ModelPrice | null {
  if (!model) return null;
  let best: string | null = null;
  for (const key of Object.keys(table)) {
    if (model.startsWith(key) && (best === null || key.length > best.length)) best = key;
  }
  return best === null ? null : table[best];
}

/** Estimated API-equivalent cost in USD; null when the model has no usable price. */
export function costUsd(table: PricingTable, model: string | null, usage: TokenUsage): number | null {
  const p = findPrice(table, model);
  if (!p || p.input === null || p.output === null) return null;
  const cacheRead = p.cacheRead ?? p.input * 0.1;
  const cacheWrite = p.cacheWrite ?? p.input * 1.25;
  const perToken = 1 / 1_000_000;
  return (
    usage.input * p.input * perToken +
    usage.cacheRead * cacheRead * perToken +
    usage.cacheWrite * cacheWrite * perToken +
    usage.output * p.output * perToken
  );
}
