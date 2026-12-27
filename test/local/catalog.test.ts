import { describe, expect, it } from 'vitest';
import { contextFor, derivedTag, findModel, loadCatalog } from '../../src/local/catalog.js';

describe('catalog', () => {
  it('lists the bundled models largest first', () => {
    expect(loadCatalog().map((m) => m.tag)).toEqual(['gpt-oss:120b', 'qwen4:35b-a3b', 'gemma4:31b', 'qwen3-coder:30b', 'gpt-oss:20b', 'gemma4:12b']);
  });
  it('carries the spec values for the smallest model', () => {
    expect(findModel(loadCatalog(), 'gpt-oss:20b')).toMatchObject({ downloadGb: 14, maxContext: 131072, runContext: 65536, minMemoryGb: { mac: 16, linux: 16 } });
  });
  it('names the derived tag after the base tag', () => {
    expect(derivedTag('gpt-oss:20b')).toBe('supercoder-gpt-oss-20b');
    expect(derivedTag('qwen3-coder:30b')).toBe('supercoder-qwen3-coder-30b');
  });
  it('runs a model at 32K on a machine with little memory to spare, and at its normal context otherwise', () => {
    const m = findModel(loadCatalog(), 'gpt-oss:20b')!;
    expect(contextFor(m, 16)).toBe(32768);
    expect(contextFor(m, 23.9)).toBe(32768);
    expect(contextFor(m, 24)).toBe(65536);
    expect(contextFor(m, 128)).toBe(65536);
  });
  it('never resolves a cloud tag', () => {
    expect(findModel(loadCatalog(), 'gpt-oss:20b-cloud')).toBeNull();
  });
});
