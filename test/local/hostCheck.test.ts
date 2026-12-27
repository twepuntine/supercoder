import { describe, expect, it } from 'vitest';
import { loadCatalog } from '../../src/local/catalog.js';
import { checkHost, renderChecks, type HostFacts } from '../../src/local/hostCheck.js';

const cat = loadCatalog();
const facts = (over: Partial<HostFacts> = {}): HostFacts => ({
  platform: 'darwin',
  arch: 'arm64',
  totalMemGb: 128,
  gpus: [],
  freeDiskGb: 500,
  modelDir: '/Users/me/.ollama/models',
  codex: { installed: true, version: '0.167.0' },
  ollama: { installed: true, version: '0.40.5', serverUp: false },
  downloadedTags: [],
  ...over,
});
const tags = (f: HostFacts) => checkHost(f, cat).eligible.map((e) => e.model.tag);
const check = (f: HostFacts, id: string) => checkHost(f, cat).checks.find((c) => c.id === id)!;

describe('checkHost', () => {
  it('passes a large Apple Silicon Mac and offers every model, largest first', () => {
    const r = checkHost(facts(), cat);
    expect(r.ok).toBe(true);
    expect(tags(facts())).toEqual(['gpt-oss:120b', 'qwen4:35b-a3b', 'gemma4:31b', 'qwen3-coder:30b', 'gpt-oss:20b', 'gemma4:12b']);
  });
  it('blocks 8 GB of memory', () => {
    const f = facts({ totalMemGb: 8 });
    expect(checkHost(f, cat).ok).toBe(false);
    expect(check(f, 'memory').pass).toBe(false);
    expect(check(f, 'memory').need).toContain('16 GB');
    expect(tags(f)).toEqual([]);
  });
  it('offers only the two smallest models at 16 GB', () => {
    expect(checkHost(facts({ totalMemGb: 16 }), cat).ok).toBe(true);
    expect(tags(facts({ totalMemGb: 16 }))).toEqual(['gpt-oss:20b', 'gemma4:12b']);
  });
  it('offers everything but the largest model at 64 GB, and leaves Qwen 4 out below that', () => {
    expect(tags(facts({ totalMemGb: 64 }))).toEqual(['qwen4:35b-a3b', 'gemma4:31b', 'qwen3-coder:30b', 'gpt-oss:20b', 'gemma4:12b']);
    expect(tags(facts({ totalMemGb: 48 }))).toEqual(['gemma4:31b', 'qwen3-coder:30b', 'gpt-oss:20b', 'gemma4:12b']);
  });
  it('blocks an Intel Mac', () => {
    const f = facts({ arch: 'x64' });
    expect(checkHost(f, cat).ok).toBe(false);
    expect(check(f, 'platform').pass).toBe(false);
  });
  it('blocks Windows', () => {
    const f = facts({ platform: 'win32', arch: 'x64' });
    expect(checkHost(f, cat).ok).toBe(false);
    expect(check(f, 'platform').pass).toBe(false);
  });
  it('blocks Linux without a GPU even with plenty of RAM', () => {
    const f = facts({ platform: 'linux', arch: 'x64', totalMemGb: 64, gpus: [] });
    const r = checkHost(f, cat);
    expect(r.ok).toBe(false);
    expect(check(f, 'accelerator').pass).toBe(false);
    expect(r.usableMemGb).toBe(0);
  });
  it('uses the largest single GPU on Linux', () => {
    const f = facts({ platform: 'linux', arch: 'x64', totalMemGb: 64, gpus: [{ vendor: 'nvidia', vramGb: 8 }, { vendor: 'nvidia', vramGb: 24 }] });
    const r = checkHost(f, cat);
    expect(r.ok).toBe(true);
    expect(r.usableMemGb).toBe(24);
    expect(tags(f)).toEqual(['gemma4:31b', 'qwen3-coder:30b', 'gpt-oss:20b', 'gemma4:12b']);
  });
  it('blocks when the smallest model does not fit on disk', () => {
    const f = facts({ freeDiskGb: 15 });
    expect(checkHost(f, cat).ok).toBe(false);
    expect(check(f, 'disk').pass).toBe(false);
    expect(check(f, 'disk').need).toContain('18 GB');
  });
  it('lets a downloaded model through on a full disk', () => {
    const r = checkHost(facts({ freeDiskGb: 15, downloadedTags: ['gpt-oss:20b'] }), cat);
    expect(r.ok).toBe(true);
    expect(r.eligible).toEqual([{ model: expect.objectContaining({ tag: 'gpt-oss:20b' }), downloaded: true }]);
  });
  it('fails the disk check when free space is unknown', () => {
    const f = facts({ freeDiskGb: null });
    expect(check(f, 'disk').pass).toBe(false);
    expect(check(f, 'disk').value).toBe('unknown');
  });
  it('blocks without Codex and says how to install it', () => {
    const f = facts({ codex: { installed: false } });
    expect(checkHost(f, cat).ok).toBe(false);
    expect(check(f, 'codex').need).toContain('npm i -g @openai/codex');
  });
  it('does not block on a missing Ollama', () => {
    const f = facts({ ollama: { installed: false, serverUp: false } });
    expect(checkHost(f, cat).ok).toBe(true);
    expect(check(f, 'ollama').hard).toBe(false);
  });
});

describe('renderChecks', () => {
  it('marks pass and fail with glyphs', () => {
    const text = renderChecks(checkHost(facts({ totalMemGb: 8 }), cat), { ascii: false });
    expect(text).toContain('✓');
    expect(text).toContain('✗');
    expect(text).toContain('8 GB');
  });
  it('stays ASCII when asked', () => {
    const text = renderChecks(checkHost(facts({ totalMemGb: 8 }), cat), { ascii: true });
    // eslint-disable-next-line no-control-regex
    expect(text.replace(/\x1b\[[0-9;]*m/g, '')).toMatch(/^[\x20-\x7e\n]*$/);
  });
});
