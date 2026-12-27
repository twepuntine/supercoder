import { describe, expect, it } from 'vitest';
import { loadCatalog } from '../../src/local/catalog.js';
import type { HostFacts } from '../../src/local/hostCheck.js';
import type { ServerHandle } from '../../src/local/ollama.js';
import { preflightLocal, runSetup, type SetupDeps } from '../../src/local/setup.js';

const catalog = loadCatalog();
const baseFacts = (over: Partial<HostFacts> = {}): HostFacts => ({
  platform: 'darwin',
  arch: 'arm64',
  totalMemGb: 16,
  gpus: [],
  freeDiskGb: 200,
  modelDir: '/Users/me/.ollama/models',
  codex: { installed: true, version: '0.167.0' },
  ollama: { installed: true, version: '0.40.5', serverUp: false },
  downloadedTags: [],
  ...over,
});

interface Script {
  facts?: HostFacts[]; // successive gather() results; the last repeats
  pick?: string | null; // tag to choose; null = Back
  confirm?: boolean;
  hasBrew?: boolean;
  exit?: Record<string, number>; // exit code per "cmd arg0"
  server?: ServerHandle;
  smoke?: { ok: true } | { ok: false; error: string };
  platform?: string;
}

function harness(s: Script = {}) {
  const calls: string[] = [];
  const shown: string[] = [];
  const confirms: string[] = [];
  let stops = 0;
  let gathers = 0;
  const facts = s.facts ?? [baseFacts()];
  const server: ServerHandle = s.server ?? { ok: true, startedByHub: true, stop: () => void stops++ };
  const deps: SetupDeps = {
    gather: async () => {
      calls.push('gather');
      return facts[Math.min(gathers++, facts.length - 1)]!;
    },
    catalog,
    show: (t) => void shown.push(t),
    choose: async (models) => {
      calls.push(`choose(${models.map((m) => m.model.tag).join(',')})`);
      if (s.pick === null) return null;
      return models.find((m) => m.model.tag === (s.pick ?? 'gpt-oss:20b'))?.model ?? null;
    },
    back: async () => void calls.push('back'),
    confirm: async (m) => {
      calls.push('confirm');
      confirms.push(m);
      return s.confirm ?? true;
    },
    run: async (cmd, args) => {
      const key = `${cmd} ${args[0] ?? ''}`.trim();
      calls.push(`run(${[cmd, ...args].join(' ')})`);
      return s.exit?.[key] ?? 0;
    },
    hasBrew: async () => s.hasBrew ?? true,
    ensureServer: async () => {
      calls.push('ensureServer');
      return server;
    },
    writeModelfile: (text) => {
      calls.push(`writeModelfile(${JSON.stringify(text)})`);
      return '/cfg/Modelfile';
    },
    smokeTest: async (tag) => {
      calls.push(`smokeTest(${tag})`);
      return s.smoke ?? { ok: true };
    },
    save: (model, context) => void calls.push(`save(${model}, ${context})`),
    platform: s.platform ?? 'darwin',
    ascii: false,
  };
  return { deps, calls, shown, confirms, stops: () => stops };
}

describe('runSetup', () => {
  it('stops on an unsuitable host: shows why, offers only the way back, runs nothing', async () => {
    const h = harness({ facts: [baseFacts({ totalMemGb: 8 })] });
    expect(await runSetup(h.deps)).toEqual({ status: 'blocked' });
    expect(h.calls).toEqual(['gather', 'back']);
    const text = h.shown.join('\n');
    expect(text).toContain('✗');
    expect(text).toContain('8 GB');
    expect(text).toContain('This machine does not meet the minimum requirements, so nothing was installed.');
  });

  it('sets up a model end to end and stops the server it started', async () => {
    const h = harness();
    expect(await runSetup(h.deps)).toEqual({ status: 'done', model: 'gpt-oss:20b' });
    expect(h.calls).toEqual([
      'gather',
      'choose(gpt-oss:20b,gemma4:12b)',
      'ensureServer',
      'gather',
      'run(ollama pull gpt-oss:20b)',
      'writeModelfile("FROM gpt-oss:20b\\nPARAMETER num_ctx 32768\\n")',
      'run(ollama create supercoder-gpt-oss-20b -f /cfg/Modelfile)',
      'smokeTest(supercoder-gpt-oss-20b)',
      'save(gpt-oss:20b, 32768)',
    ]);
    expect(h.stops()).toBe(1);
    expect(h.shown.join('\n')).toContain('your Codex plugins, MCP servers and global instructions are not available in them');
  });

  it('offers every model the host can run, largest first', async () => {
    const h = harness({ facts: [baseFacts({ totalMemGb: 128 })], pick: 'qwen3-coder:30b' });
    expect((await runSetup(h.deps)).status).toBe('done');
    expect(h.calls[1]).toBe('choose(gpt-oss:120b,qwen4:35b-a3b,gemma4:31b,qwen3-coder:30b,gpt-oss:20b,gemma4:12b)');
    expect(h.calls).toContain('run(ollama pull qwen3-coder:30b)');
    expect(h.calls).toContain('save(qwen3-coder:30b, 65536)');
  });

  it('skips the download for a model that is already on disk', async () => {
    const h = harness({ facts: [baseFacts({ downloadedTags: ['gpt-oss:20b'], freeDiskGb: 5 })] });
    expect((await runSetup(h.deps)).status).toBe('done');
    expect(h.calls.some((c) => c.startsWith('run(ollama pull'))).toBe(false);
    expect(h.calls).toContain('run(ollama create supercoder-gpt-oss-20b -f /cfg/Modelfile)');
  });

  it('asks before installing Ollama, showing the exact command', async () => {
    const h = harness({ facts: [baseFacts({ ollama: { installed: false, serverUp: false } })] });
    expect((await runSetup(h.deps)).status).toBe('done');
    expect(h.confirms[0]).toContain('brew install ollama');
    expect(h.confirms[0]).not.toContain('background');
    expect(h.calls.indexOf('confirm')).toBeLessThan(h.calls.indexOf('run(brew install ollama)'));
    expect(h.calls.indexOf('run(brew install ollama)')).toBeLessThan(h.calls.indexOf('ensureServer'));
  });

  it('says the official installer leaves Ollama running in the background', async () => {
    const h = harness({ facts: [baseFacts({ ollama: { installed: false, serverUp: false } })], hasBrew: false });
    await runSetup(h.deps);
    expect(h.confirms[0]).toContain('curl -fsSL https://ollama.com/install.sh | sh');
    expect(h.confirms[0]).toContain('runs in the background');
  });

  it('installs nothing when the user declines', async () => {
    const h = harness({ facts: [baseFacts({ ollama: { installed: false, serverUp: false } })], confirm: false });
    expect(await runSetup(h.deps)).toEqual({ status: 'cancelled' });
    expect(h.calls.some((c) => c.startsWith('run('))).toBe(false);
    expect(h.calls).not.toContain('ensureServer');
  });

  it('reports a failed install and goes no further', async () => {
    const h = harness({ facts: [baseFacts({ ollama: { installed: false, serverUp: false } })], exit: { 'brew install': 1 } });
    expect(await runSetup(h.deps)).toMatchObject({ status: 'failed', step: 'install' });
    expect(h.calls).not.toContain('ensureServer');
  });

  it('does not mark setup done when the download is interrupted', async () => {
    const h = harness({ exit: { 'ollama pull': 130 } });
    expect(await runSetup(h.deps)).toMatchObject({ status: 'failed', step: 'download' });
    expect(h.calls.some((c) => c.startsWith('save('))).toBe(false);
    expect(h.calls.some((c) => c.startsWith('smokeTest('))).toBe(false);
    expect(h.stops()).toBe(1);
  });

  it('re-checks free disk right before downloading', async () => {
    const h = harness({ facts: [baseFacts(), baseFacts({ freeDiskGb: 12 })] });
    expect(await runSetup(h.deps)).toMatchObject({ status: 'failed', step: 'disk' });
    expect(h.calls.some((c) => c.startsWith('run(ollama pull'))).toBe(false);
    expect(h.stops()).toBe(1);
  });

  it('does not mark setup done when the model fails its test', async () => {
    const h = harness({ smoke: { ok: false, error: 'empty answer' } });
    expect(await runSetup(h.deps)).toEqual({ status: 'failed', step: 'test', error: 'empty answer' });
    expect(h.calls.some((c) => c.startsWith('save('))).toBe(false);
    expect(h.stops()).toBe(1);
  });

  it('reports a failed model build', async () => {
    const h = harness({ exit: { 'ollama create': 1 } });
    expect(await runSetup(h.deps)).toMatchObject({ status: 'failed', step: 'create' });
    expect(h.calls.some((c) => c.startsWith('save('))).toBe(false);
  });

  it('reports a server that will not start', async () => {
    const h = harness({ server: { ok: false, error: 'Ollama did not answer' } });
    expect(await runSetup(h.deps)).toEqual({ status: 'failed', step: 'server', error: 'Ollama did not answer' });
    expect(h.calls.some((c) => c.startsWith('run('))).toBe(false);
  });

  it('goes back when the user picks nothing', async () => {
    const h = harness({ pick: null });
    expect(await runSetup(h.deps)).toEqual({ status: 'cancelled' });
    expect(h.calls).toEqual(['gather', 'choose(gpt-oss:20b,gemma4:12b)']);
  });
});

describe('preflightLocal', () => {
  const state = { model: 'gpt-oss:20b', setUpAt: '' };
  function pre(over: Partial<Parameters<typeof preflightLocal>[0]> = {}) {
    let stops = 0;
    let ensured = 0;
    let homes = 0;
    const d: Parameters<typeof preflightLocal>[0] = {
      prepareHome: () => void homes++,
      remoteHost: null,
      state,
      catalog,
      ensureServer: async () => {
        ensured++;
        return { ok: true, startedByHub: true, stop: () => void stops++ };
      },
      listTags: async () => ['gpt-oss:20b', 'supercoder-gpt-oss-20b'],
      extraArgs: [],
      ...over,
    };
    return { d, stops: () => stops, ensured: () => ensured, homes: () => homes };
  }

  it('passes when the model is there, handing back the server to stop later', async () => {
    const p = pre();
    const r = await preflightLocal(p.d);
    expect(r.ok).toBe(true);
    expect(p.stops()).toBe(0);
    if (r.ok) r.server.stop();
    expect(p.stops()).toBe(1);
  });
  it('creates the local Codex home before a launch, because Codex refuses a home that does not exist', async () => {
    const p = pre();
    expect((await preflightLocal(p.d)).ok).toBe(true);
    expect(p.homes()).toBe(1);
  });
  it('refuses a remote Ollama host before touching anything', async () => {
    const p = pre({ remoteHost: '192.168.1.5:11434' });
    const r = await preflightLocal(p.d);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.notice).toContain('192.168.1.5:11434');
    expect(p.ensured()).toBe(0);
    expect(p.homes()).toBe(0);
  });
  it('points at setup when nothing was set up', async () => {
    const r = await preflightLocal(pre({ state: null }).d);
    if (!r.ok) expect(r.notice).toContain('Set up local model…');
    expect(r.ok).toBe(false);
  });
  it('treats a model that left the catalog as not set up', async () => {
    const r = await preflightLocal(pre({ state: { model: 'gone:1b', setUpAt: '' } }).d);
    expect(r.ok).toBe(false);
  });
  it('refuses arguments that change the model, without starting the server', async () => {
    const p = pre({ extraArgs: ['-m', 'gpt-5'] });
    const r = await preflightLocal(p.d);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.notice).toContain('-m');
    expect(p.ensured()).toBe(0);
  });
  it('says the model is missing and stops the server it started', async () => {
    const p = pre({ listTags: async () => ['gpt-oss:20b'] });
    const r = await preflightLocal(p.d);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.notice).toContain('Change local model…');
    expect(p.stops()).toBe(1);
  });
  it('reports a server that will not start', async () => {
    const r = await preflightLocal(pre({ ensureServer: async () => ({ ok: false, error: 'Ollama did not answer' }) }).d);
    expect(r).toEqual({ ok: false, notice: 'Ollama did not answer' });
  });
});
