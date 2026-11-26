import { describe, expect, it } from 'vitest';
import { derivedTag, findModel, loadCatalog } from '../../src/local/catalog.js';

describe('catalog', () => {
  it('lists the bundled models largest first', () => {
    expect(loadCatalog().map((m) => m.tag)).toEqual(['gpt-oss:120b', 'qwen3-coder:30b', 'gpt-oss:20b']);
  });
  it('carries the spec values for the smallest model', () => {
    expect(findModel(loadCatalog(), 'gpt-oss:20b')).toMatchObject({ downloadGb: 14, maxContext: 131072, runContext: 65536, minMemoryGb: { mac: 16, linux: 16 } });
  });
  it('names the derived tag after the base tag', () => {
    expect(derivedTag('gpt-oss:20b')).toBe('supercoder-gpt-oss-20b');
    expect(derivedTag('qwen3-coder:30b')).toBe('supercoder-qwen3-coder-30b');
  });
  it('never resolves a cloud tag', () => {
    expect(findModel(loadCatalog(), 'gpt-oss:20b-cloud')).toBeNull();
  });
});
