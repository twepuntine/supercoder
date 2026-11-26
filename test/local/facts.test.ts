import { describe, expect, it } from 'vitest';
import type { Exec } from '../../src/agents/types.js';
import { gatherFacts, modelDir, parseNvidiaSmi, type FactDeps } from '../../src/local/facts.js';

const GIB = 2 ** 30;
type Result = { code: number; stdout: string; stderr: string };
const ok = (stdout: string): Result => ({ code: 0, stdout, stderr: '' });
const missing: Result = { code: 127, stdout: '', stderr: 'not found' };

function deps(over: Partial<FactDeps> & { cmds?: Record<string, Result>; files?: Record<string, string>; dirs?: Record<string, string[]>; calls?: string[] } = {}): FactDeps {
  const cmds: Record<string, Result> = {
    'which codex': ok('/x/codex\n'),
    'codex --version': ok('codex-cli 0.167.0\n'),
    'which ollama': ok('/x/ollama\n'),
    'ollama --version': ok('Warning: could not connect to a running Ollama instance\nWarning: client version is 0.40.5\n'),
    ...over.cmds,
  };
  const files = over.files ?? {};
  const dirs = over.dirs ?? {};
  const exec: Exec = async (cmd, args) => {
    const key = [cmd, ...args].join(' ');
    over.calls?.push(key);
    return cmds[key] ?? cmds[`${cmd} ${args[0] ?? ''}`.trim()] ?? missing;
  };
  return {
    exec,
    platform: 'darwin',
    arch: 'arm64',
    totalmemBytes: 128 * GIB,
    env: {},
    home: '/Users/me',
    exists: (p) => p in dirs || p in files || p === '/Users/me',
    listDir: (p) => dirs[p] ?? [],
    readText: (p) => files[p] ?? null,
    freeBytes: () => 500e9,
    fetchJson: async () => null,
    ...over,
  };
}

describe('modelDir', () => {
  it('prefers OLLAMA_MODELS', () => {
    expect(modelDir({ env: { OLLAMA_MODELS: '/data/m' }, home: '/Users/me', exists: () => true })).toBe('/data/m');
  });
  it('uses the system service store when it exists', () => {
    expect(modelDir({ env: {}, home: '/home/me', exists: (p) => p === '/usr/share/ollama/.ollama/models' })).toBe('/usr/share/ollama/.ollama/models');
  });
  it('falls back to the home store', () => {
    expect(modelDir({ env: {}, home: '/Users/me', exists: () => false })).toBe('/Users/me/.ollama/models');
  });
});

describe('parseNvidiaSmi', () => {
  it('reads one MiB figure per GPU', () => {
    expect(parseNvidiaSmi('24564\n8192\n')).toEqual([24564, 8192]);
  });
  it('ignores output that is not a number', () => {
    expect(parseNvidiaSmi('NVIDIA-SMI has failed because it could not communicate with the driver\n')).toEqual([]);
  });
});

describe('gatherFacts', () => {
  it('reports total memory in GiB', async () => {
    expect((await gatherFacts(deps({ totalmemBytes: 17179869184 }))).totalMemGb).toBe(16);
  });
  it('reads free disk from the nearest existing parent of the model directory', async () => {
    const asked: string[] = [];
    const f = await gatherFacts(deps({ freeBytes: (p) => (asked.push(p), 212e9) }));
    expect(asked).toEqual(['/Users/me']);
    expect(f.freeDiskGb).toBe(212);
    expect(f.modelDir).toBe('/Users/me/.ollama/models');
  });
  it('reports unknown free disk as null', async () => {
    expect((await gatherFacts(deps({ freeBytes: () => null }))).freeDiskGb).toBeNull();
  });
  it('finds Codex and Ollama versions, even behind warning lines', async () => {
    const f = await gatherFacts(deps());
    expect(f.codex).toEqual({ installed: true, version: '0.167.0' });
    expect(f.ollama).toEqual({ installed: true, version: '0.40.5', serverUp: false });
  });
  it('reports a missing Codex', async () => {
    expect((await gatherFacts(deps({ cmds: { 'which codex': missing } }))).codex).toEqual({ installed: false });
  });
  it('never probes for GPUs on macOS', async () => {
    const calls: string[] = [];
    const f = await gatherFacts(deps({ calls }));
    expect(f.gpus).toEqual([]);
    expect(calls.some((c) => c.startsWith('nvidia-smi'))).toBe(false);
  });
  it('rounds NVIDIA VRAM to whole GB so a 24 GB card counts as 24', async () => {
    const f = await gatherFacts(deps({ platform: 'linux', arch: 'x64', cmds: { 'nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits': ok('24564\n8192\n') } }));
    expect(f.gpus).toEqual([{ vendor: 'nvidia', vramGb: 24 }, { vendor: 'nvidia', vramGb: 8 }]);
  });
  it('finds an AMD GPU through sysfs when nvidia-smi is missing', async () => {
    const f = await gatherFacts(
      deps({
        platform: 'linux',
        arch: 'x64',
        dirs: { '/sys/class/drm': ['card0', 'card0-DP-1', 'renderD128'] },
        files: { '/sys/class/drm/card0/device/mem_info_vram_total': '17163091968\n' },
      }),
    );
    expect(f.gpus).toEqual([{ vendor: 'amd', vramGb: 16 }]);
  });
  it('survives a broken nvidia-smi with no AMD card', async () => {
    const f = await gatherFacts(deps({ platform: 'linux', arch: 'x64', cmds: { 'nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits': { code: 9, stdout: 'garbage', stderr: '' } } }));
    expect(f.gpus).toEqual([]);
  });
  it('lists downloaded tags from a running server', async () => {
    const f = await gatherFacts(deps({ fetchJson: async () => ({ models: [{ name: 'gpt-oss:20b' }, { name: 'supercoder-gpt-oss-20b:latest' }] }) }));
    expect(f.ollama.serverUp).toBe(true);
    expect(f.downloadedTags).toContain('gpt-oss:20b');
    expect(f.downloadedTags).toContain('supercoder-gpt-oss-20b');
  });
  it('lists downloaded tags from the manifest directory when the server is down', async () => {
    const lib = '/Users/me/.ollama/models/manifests/registry.ollama.ai/library';
    const f = await gatherFacts(deps({ dirs: { '/Users/me/.ollama/models': [], [lib]: ['gpt-oss'], [`${lib}/gpt-oss`]: ['20b'] } }));
    expect(f.ollama.serverUp).toBe(false);
    expect(f.downloadedTags).toEqual(['gpt-oss:20b']);
  });
  it('reports no downloaded tags when neither source exists', async () => {
    expect((await gatherFacts(deps())).downloadedTags).toEqual([]);
  });
  it('lets a test override replace gathered facts', async () => {
    const f = await gatherFacts(deps({ env: { SUPERCODER_FAKE_HOST_FACTS: '/tmp/facts.json' }, files: { '/tmp/facts.json': '{"totalMemGb": 8}' } }));
    expect(f.totalMemGb).toBe(8);
    expect(f.platform).toBe('darwin');
  });
});
