import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contextWindowFor, costUsd, displayName, findPrice, isStale, loadPricing, loadPricingInfo, writePriceOverride } from '../../src/metrics/pricing.js';
import { loadCatalog } from '../../src/local/catalog.js';
import type { TokenUsage } from '../../src/metrics/types.js';

const t = loadPricing();
const oneOfEach: TokenUsage = { input: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000, output: 1_000_000, reasoning: 0 };

const tmp: string[] = [];
afterEach(() => { for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('local models', () => {
  it.each(['supercoder-gpt-oss-20b:latest', 'gpt-oss:20b', 'gpt-oss:120b', 'supercoder-qwen3-coder-30b:latest', 'supercoder-gpt-oss-120b'])('%s costs nothing', (model) => {
    expect(costUsd(t, model, oneOfEach)).toBe(0);
  });
  it('shows context against what the hub runs the model at', () => {
    expect(contextWindowFor(t, 'supercoder-gpt-oss-20b:latest')).toBe(65536);
  });
  it('shows the base tag as the name', () => {
    expect(displayName(t, 'supercoder-gpt-oss-20b:latest')).toBe('gpt-oss:20b');
  });
});

describe('local models from the list in use', () => {
  const model = { tag: 'newmodel:9b', downloadGb: 5, maxContext: 131072, runContext: 65536, minMemoryGb: { mac: 16, linux: 16 } };
  const withList = loadPricing(undefined, [model, ...loadCatalog()]);
  it('prices a listed model at nothing under both its own tag and the hub tag, without an entry in pricing.json', () => {
    expect(costUsd(t, 'supercoder-newmodel-9b:latest', oneOfEach)).toBeNull();
    expect(costUsd(withList, 'supercoder-newmodel-9b:latest', oneOfEach)).toBe(0);
    expect(costUsd(withList, 'newmodel:9b', oneOfEach)).toBe(0);
    expect(contextWindowFor(withList, 'supercoder-newmodel-9b:latest')).toBe(65536);
    expect(displayName(withList, 'supercoder-newmodel-9b:latest')).toBe('newmodel:9b');
  });
  it.each(['supercoder-qwen4-35b-a3b:latest', 'supercoder-gemma4-31b:latest', 'supercoder-gemma4-12b:latest'])('%s costs nothing', (m) => {
    expect(costUsd(withList, m, oneOfEach)).toBe(0);
  });
});

describe('findPrice', () => {
  it('exact match', () => expect(findPrice(t, 'claude-opus-5-5')!.input).toBe(4));
  it('longest prefix wins', () => expect(findPrice(t, 'claude-opus-5-5-20260401')!.input).toBe(4));
  it('shorter key still matches its own family', () => expect(findPrice(t, 'claude-opus-5-20260101')!.input).toBe(5));
  it('unknown model → null', () => expect(findPrice(t, 'gemini-x')).toBeNull());
  it('null model → null', () => expect(findPrice(t, null)).toBeNull());
});

describe('costUsd', () => {
  it('sums the four priced buckets', () => {
    expect(costUsd(t, 'claude-opus-5-5', oneOfEach)).toBeCloseTo(4 + 0.2 + 5 + 20, 6);
  });
  it('null input/output price → null cost', () => {
    expect(costUsd(t, 'gpt-6-astra', oneOfEach)).toBeNull();
  });
  it('unknown model → null cost', () => {
    expect(costUsd(t, 'nope', oneOfEach)).toBeNull();
  });
  it('scales with token counts', () => {
    expect(costUsd(t, 'claude-sonnet-5-5', { input: 500_000, cacheRead: 0, cacheWrite: 0, output: 100_000, reasoning: 0 })).toBeCloseTo(1 + 1, 6);
  });
});

describe('loadPricing override', () => {
  it('override file wins and null cache fields fall back to 0.1× input (read) and 0 (write, non-Claude)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-pricing-'));
    tmp.push(dir);
    const file = join(dir, 'pricing.json');
    writeFileSync(file, JSON.stringify({ 'gpt-6-astra': { input: 1.25, output: 10, cacheRead: null, cacheWrite: null } }));
    const merged = loadPricing(file);
    expect(findPrice(merged, 'gpt-6-astra')!.input).toBe(1.25);
    expect(findPrice(merged, 'claude-opus-5-5')!.input).toBe(4); // bundled entries kept
    // 1.25 + 0.125 (cacheRead) + 0 (cacheWrite: OpenAI does not bill it) + 10
    expect(costUsd(merged, 'gpt-6-astra', oneOfEach)).toBeCloseTo(1.25 + 0.125 + 0 + 10, 6);
  });
  it('a missing or invalid override file is ignored', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-pricing-'));
    tmp.push(dir);
    expect(findPrice(loadPricing(join(dir, 'nope.json')), 'claude-opus-5-5')!.input).toBe(4);
    writeFileSync(join(dir, 'bad.json'), '{not json');
    expect(findPrice(loadPricing(join(dir, 'bad.json')), 'claude-opus-5-5')!.input).toBe(4);
  });
});

describe('pricing metadata (v2)', () => {
  it('loadPricingInfo exposes the as-of date and loads names and context windows', () => {
    const info = loadPricingInfo();
    expect(info.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(displayName(info.table, 'claude-fable-5-1')).toBe('Fable 5.1');
    expect(displayName(info.table, 'claude-opus-5-5-20260401')).toBe('Opus 5.5');
    expect(displayName(info.table, 'gpt-6-astra')).toBe('GPT-6 Astra');
    expect(displayName(info.table, 'mystery-9')).toBe('mystery-9');
    expect(displayName(info.table, null)).toBeNull();
    expect(contextWindowFor(info.table, 'claude-sonnet-5-5')).toBe(1_000_000);
    expect(contextWindowFor(info.table, 'claude-haiku-4-5')).toBe(200_000);
    expect(contextWindowFor(info.table, 'gpt-6-astra')).toBeNull();
  });

  it('isStale after 60 days', () => {
    expect(isStale('2026-11-07', new Date('2027-01-05T00:00:00Z'))).toBe(false); // 59 days
    expect(isStale('2026-11-07', new Date('2027-01-07T00:00:00Z'))).toBe(true); // 61 days
    expect(isStale(null, new Date())).toBe(true);
  });

  it('cache-write fallback is 1.25× input for claude keys and 0 for others', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-pricing-'));
    tmp.push(dir);
    const file = join(dir, 'pricing.json');
    writeFileSync(file, JSON.stringify({
      'gpt-6-astra': { input: 1.25, output: 10, cacheRead: null, cacheWrite: null },
      'claude-test-9': { input: 2, output: 8, cacheRead: null, cacheWrite: null },
    }));
    const t2 = loadPricing(file);
    expect(costUsd(t2, 'gpt-6-astra', oneOfEach)).toBeCloseTo(1.25 + 0.125 + 0 + 10, 6);
    expect(costUsd(t2, 'claude-test-9', oneOfEach)).toBeCloseTo(2 + 0.2 + 2.5 + 8, 6);
  });

  it('writePriceOverride creates the file, merges, and the model becomes priced', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-pricing-'));
    tmp.push(dir);
    const file = join(dir, 'nested', 'pricing.json');
    writePriceOverride(file, 'gpt-6-astra', { input: 2, output: 8, cacheRead: 0.5, cacheWrite: null });
    writePriceOverride(file, 'other-model', { input: 1, output: 1, cacheRead: null, cacheWrite: null });
    const t2 = loadPricing(file);
    expect(findPrice(t2, 'gpt-6-astra')).toEqual({ input: 2, output: 8, cacheRead: 0.5, cacheWrite: null, name: 'GPT-6 Astra', contextWindow: null });
    expect(findPrice(t2, 'other-model')!.input).toBe(1);
    expect(costUsd(t2, 'gpt-6-astra', oneOfEach)).toBeCloseTo(2 + 0.5 + 0 + 8, 6);
    expect(findPrice(t2, 'claude-opus-5-5')!.input).toBe(4); // bundled entries kept
  });

  it('a corrupt override still yields the bundled as-of date', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-pricing-'));
    tmp.push(dir);
    writeFileSync(join(dir, 'bad.json'), '{nope');
    expect(loadPricingInfo(join(dir, 'bad.json')).asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('pricing override warnings', () => {
  it('a corrupt override yields a warning naming the file; a missing one does not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-pricing-'));
    tmp.push(dir);
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{ not json');
    expect(loadPricingInfo(bad).warning).toContain(bad);
    expect(loadPricingInfo(join(dir, 'missing.json')).warning).toBeNull();
    expect(loadPricingInfo().warning).toBeNull();
  });
});
