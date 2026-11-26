import { describe, expect, it } from 'vitest';
import { findModel, loadCatalog } from '../../src/local/catalog.js';
import { ensureServer, installCommand, listTags, modelfile, remoteHost, smokeTest, type OllamaDeps } from '../../src/local/ollama.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake machine: the server "comes up" after `upAfterPolls` version probes (Infinity = never). */
function fake(o: { upAfterPolls?: number; env?: Record<string, string>; routes?: Record<string, () => Response> } = {}) {
  const state = { spawns: [] as Record<string, string>[], kills: 0, polls: 0, slept: 0, requests: [] as { url: string; body: unknown }[] };
  const upAfter = o.upAfterPolls ?? 0;
  const deps: OllamaDeps = {
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      state.requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      const path = new URL(url).pathname;
      if (path === '/api/version') {
        state.polls++;
        if (state.polls > upAfter) return json({ version: '0.40.5' });
        throw new TypeError('fetch failed');
      }
      const route = o.routes?.[path];
      if (route) return route();
      throw new TypeError('fetch failed');
    }) as typeof fetch,
    spawnServer: (env) => {
      state.spawns.push(env);
      return { kill: () => void state.kills++ };
    },
    sleep: async (ms) => void (state.slept += ms),
    env: o.env ?? {},
  };
  return { deps, state };
}

describe('remoteHost', () => {
  it('accepts an unset host and loopback on the default port', () => {
    for (const v of [undefined, '', '127.0.0.1:11434', '127.0.0.1', 'localhost', 'http://localhost:11434', '[::1]:11434', 'http://127.0.0.1:11434/']) {
      expect(remoteHost(v === undefined ? {} : { OLLAMA_HOST: v })).toBeNull();
    }
  });
  it('names any other host or port', () => {
    for (const v of ['192.168.1.5:11434', '127.0.0.1:9999', 'https://ollama.example.com', '0.0.0.0:11434']) {
      expect(remoteHost({ OLLAMA_HOST: v })).toBe(v);
    }
  });
});

describe('ensureServer', () => {
  it('uses a server that is already running and leaves it alone', async () => {
    const { deps, state } = fake();
    const h = await ensureServer(deps);
    expect(h).toMatchObject({ ok: true, startedByHub: false });
    if (h.ok) h.stop();
    expect(state.spawns).toEqual([]);
    expect(state.kills).toBe(0);
  });
  it('starts one on loopback when none answers, and stops it exactly once', async () => {
    const { deps, state } = fake({ upAfterPolls: 3 });
    const h = await ensureServer(deps);
    expect(h).toMatchObject({ ok: true, startedByHub: true });
    expect(state.spawns).toEqual([{ OLLAMA_HOST: '127.0.0.1:11434' }]);
    if (h.ok) {
      h.stop();
      h.stop();
    }
    expect(state.kills).toBe(1);
  });
  it('gives up after 15 s and kills the server it spawned', async () => {
    const { deps, state } = fake({ upAfterPolls: Infinity });
    const h = await ensureServer(deps);
    expect(h.ok).toBe(false);
    if (!h.ok) expect(h.error).toContain('15 s');
    expect(state.spawns.length).toBe(1);
    expect(state.kills).toBe(1);
    expect(state.slept).toBeGreaterThanOrEqual(15_000);
  });
  it('refuses a remote OLLAMA_HOST without starting anything', async () => {
    const { deps, state } = fake({ upAfterPolls: Infinity, env: { OLLAMA_HOST: '192.168.1.5:11434' } });
    const h = await ensureServer(deps);
    expect(h.ok).toBe(false);
    if (!h.ok) expect(h.error).toContain('192.168.1.5:11434');
    expect(state.spawns).toEqual([]);
    expect(state.requests).toEqual([]);
  });
});

describe('listTags', () => {
  it('returns tag names without a :latest suffix', async () => {
    const { deps } = fake({ routes: { '/api/tags': () => json({ models: [{ name: 'gpt-oss:20b' }, { name: 'supercoder-gpt-oss-20b:latest' }] }) } });
    expect(await listTags(deps)).toEqual(['gpt-oss:20b', 'supercoder-gpt-oss-20b']);
  });
  it('returns null when the server does not answer', async () => {
    expect(await listTags(fake().deps)).toBeNull();
  });
});

describe('modelfile', () => {
  it('pins the base model and the run context', () => {
    expect(modelfile(findModel(loadCatalog(), 'gpt-oss:20b')!, 65536)).toBe('FROM gpt-oss:20b\nPARAMETER num_ctx 65536\n');
    expect(modelfile(findModel(loadCatalog(), 'gpt-oss:20b')!, 32768)).toBe('FROM gpt-oss:20b\nPARAMETER num_ctx 32768\n');
  });
});

describe('smokeTest', () => {
  it('passes on a non-empty answer and asks the right model without streaming', async () => {
    const { deps, state } = fake({ routes: { '/api/generate': () => json({ response: 'hi' }) } });
    expect(await smokeTest(deps, 'supercoder-gpt-oss-20b')).toEqual({ ok: true });
    const req = state.requests.find((r) => r.url.endsWith('/api/generate'))!;
    expect(req.body).toMatchObject({ model: 'supercoder-gpt-oss-20b', stream: false });
    expect((req.body as { prompt: string }).prompt.length).toBeGreaterThan(0);
  });
  it('fails on an empty answer', async () => {
    const { deps } = fake({ routes: { '/api/generate': () => json({ response: '' }) } });
    expect((await smokeTest(deps, 't')).ok).toBe(false);
  });
  it('fails with the status when the model is missing', async () => {
    const { deps } = fake({ routes: { '/api/generate': () => json({ error: 'model not found' }, 404) } });
    const r = await smokeTest(deps, 't');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('404');
  });
  it('fails when the server is unreachable', async () => {
    expect((await smokeTest(fake().deps, 't')).ok).toBe(false);
  });
});

describe('installCommand', () => {
  it('uses Homebrew on a Mac that has it', () => {
    expect(installCommand({ platform: 'darwin', hasBrew: true })).toEqual({ cmd: 'brew', args: ['install', 'ollama'], display: 'brew install ollama', startsService: false });
  });
  it('uses the official script otherwise and says it starts a service', () => {
    for (const f of [{ platform: 'darwin', hasBrew: false }, { platform: 'linux', hasBrew: true }]) {
      const c = installCommand(f);
      expect(c.cmd).toBe('sh');
      expect(c.args).toEqual(['-c', 'curl -fsSL https://ollama.com/install.sh | sh']);
      expect(c.display).toBe('curl -fsSL https://ollama.com/install.sh | sh');
      expect(c.startsService).toBe(true);
    }
  });
});
