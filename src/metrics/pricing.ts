import { existsSync, readFileSync } from 'node:fs';
import { writeFileAtomic } from '../store/atomicWrite.js';
import { dirname } from 'node:path';
import { derivedTag, type LocalModel } from '../local/catalog.js';
import type { TokenUsage } from './types.js';

/** USD per 1M tokens. null = unknown. */
export interface ModelPrice {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  /** Human-readable name ("Fable 5.1"). */
  name?: string;
  /** Context window in tokens, when known. */
  contextWindow: number | null;
}

export type PricingTable = Record<string, ModelPrice>;

export interface PricingInfo {
  table: PricingTable;
  /** ISO date the bundled table was last checked. */
  asOf: string | null;
  /** Set when the user's override file exists but could not be read as JSON. */
  warning: string | null;
}

// Works both from src/ (tsx) and dist/ (tsc): the file sits two levels up either way.
const BUNDLED_URL = new URL('../../pricing.json', import.meta.url);

function numOrNull(x: unknown): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

function normalize(v: Record<string, unknown>, base?: ModelPrice): ModelPrice {
  const pick = (k: 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'contextWindow'): number | null =>
    k in v ? numOrNull(v[k]) : (base?.[k] ?? null);
  const name = typeof v.name === 'string' && v.name ? v.name : base?.name;
  const out: ModelPrice = {
    input: pick('input'),
    output: pick('output'),
    cacheRead: pick('cacheRead'),
    cacheWrite: pick('cacheWrite'),
    contextWindow: pick('contextWindow'),
  };
  if (name) out.name = name;
  return out;
}

function readRaw(path: string | URL): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function entriesOf(raw: Record<string, unknown> | null): [string, Record<string, unknown>][] {
  if (!raw) return [];
  return Object.entries(raw).filter(
    (e): e is [string, Record<string, unknown>] => !e[0].startsWith('_') && typeof e[1] === 'object' && e[1] !== null,
  );
}

/** Bundled table, then the local models in use at no cost, merged per model with the user's override file (override fields win). */
export function loadPricingInfo(userOverridePath?: string, localModels: LocalModel[] = []): PricingInfo {
  const bundledRaw = readRaw(BUNDLED_URL);
  const table: PricingTable = {};
  for (const [k, v] of entriesOf(bundledRaw)) table[k] = normalize(v);
  // A local model costs nothing, whether it shipped with this version or came with a downloaded list.
  for (const m of localModels) {
    const free: ModelPrice = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, name: m.tag, contextWindow: m.runContext };
    table[m.tag] ??= free;
    table[derivedTag(m.tag)] ??= free;
  }
  let warning: string | null = null;
  if (userOverridePath && existsSync(userOverridePath)) {
    const raw = readRaw(userOverridePath);
    if (raw === null) warning = `could not read ${userOverridePath} as JSON; using bundled prices only`;
    for (const [k, v] of entriesOf(raw)) table[k] = normalize(v, table[k]);
  }
  const asOf = bundledRaw && typeof bundledRaw._asOf === 'string' ? bundledRaw._asOf : null;
  return { table, asOf, warning };
}

export function loadPricing(userOverridePath?: string, localModels: LocalModel[] = []): PricingTable {
  return loadPricingInfo(userOverridePath, localModels).table;
}

/** The key whose text is the longest prefix of the model id. */
export function findPriceKey(table: PricingTable, model: string | null): string | null {
  if (!model) return null;
  let best: string | null = null;
  for (const key of Object.keys(table)) {
    if (model.startsWith(key) && (best === null || key.length > best.length)) best = key;
  }
  return best;
}

export function findPrice(table: PricingTable, model: string | null): ModelPrice | null {
  const key = findPriceKey(table, model);
  return key === null ? null : table[key];
}

export function displayName(table: PricingTable, model: string | null): string | null {
  if (!model) return null;
  return findPrice(table, model)?.name ?? model;
}

export function contextWindowFor(table: PricingTable, model: string | null): number | null {
  return findPrice(table, model)?.contextWindow ?? null;
}

/** Estimated API-equivalent cost in USD; null when the model has no usable price. */
export function costUsd(table: PricingTable, model: string | null, usage: TokenUsage): number | null {
  const key = findPriceKey(table, model);
  if (key === null) return null;
  const p = table[key];
  if (p.input === null || p.output === null) return null;
  const cacheRead = p.cacheRead ?? p.input * 0.1;
  // Anthropic bills cache writes at 1.25× input; OpenAI does not bill them at all.
  const cacheWrite = p.cacheWrite ?? (key.startsWith('claude-') ? p.input * 1.25 : 0);
  const perToken = 1 / 1_000_000;
  return (
    usage.input * p.input * perToken +
    usage.cacheRead * cacheRead * perToken +
    usage.cacheWrite * cacheWrite * perToken +
    usage.output * p.output * perToken
  );
}

export function isStale(asOf: string | null, now: Date, days = 60): boolean {
  if (!asOf) return true;
  const t = Date.parse(asOf);
  if (!Number.isFinite(t)) return true;
  return now.getTime() - t > days * 24 * 3600 * 1000;
}

/** Merge one model's price into the user's override file, creating it (and its folder) if needed. */
export function writePriceOverride(path: string, model: string, price: ModelPrice): void {
  const existing = existsSync(path) ? readRaw(path) ?? {} : {};
  const entry: Record<string, unknown> = {
    input: price.input,
    output: price.output,
    cacheRead: price.cacheRead,
    cacheWrite: price.cacheWrite,
  };
  if (price.name) entry.name = price.name;
  if (price.contextWindow !== null && price.contextWindow !== undefined) entry.contextWindow = price.contextWindow;
  const next = { ...existing, [model]: { ...(typeof existing[model] === 'object' && existing[model] !== null ? (existing[model] as object) : {}), ...entry } };
  writeFileAtomic(path, JSON.stringify(next, null, 2) + '\n');
}
