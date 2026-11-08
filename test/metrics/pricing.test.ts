import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { costUsd, findPrice, loadPricing } from '../../src/metrics/pricing.js';
import type { TokenUsage } from '../../src/metrics/types.js';

const t = loadPricing();
const oneOfEach: TokenUsage = { input: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000, output: 1_000_000, reasoning: 0 };

const tmp: string[] = [];
afterEach(() => { for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true }); });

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
  it('override file wins and null cache fields fall back to 0.1× / 1.25× input', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-pricing-'));
    tmp.push(dir);
    const file = join(dir, 'pricing.json');
    writeFileSync(file, JSON.stringify({ 'gpt-6-astra': { input: 1.25, output: 10, cacheRead: null, cacheWrite: null } }));
    const merged = loadPricing(file);
    expect(findPrice(merged, 'gpt-6-astra')!.input).toBe(1.25);
    expect(findPrice(merged, 'claude-opus-5-5')!.input).toBe(4); // bundled entries kept
    // 1.25 + 0.125 (cacheRead) + 1.5625 (cacheWrite) + 10
    expect(costUsd(merged, 'gpt-6-astra', oneOfEach)).toBeCloseTo(1.25 + 0.125 + 1.5625 + 10, 6);
  });
  it('a missing or invalid override file is ignored', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-pricing-'));
    tmp.push(dir);
    expect(findPrice(loadPricing(join(dir, 'nope.json')), 'claude-opus-5-5')!.input).toBe(4);
    writeFileSync(join(dir, 'bad.json'), '{not json');
    expect(findPrice(loadPricing(join(dir, 'bad.json')), 'claude-opus-5-5')!.input).toBe(4);
  });
});
