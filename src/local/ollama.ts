import { spawn } from 'node:child_process';
import type { LocalModel } from './catalog.js';

export const OLLAMA_URL = 'http://127.0.0.1:11434';
const LOOPBACK_HOST = '127.0.0.1:11434';
const PROBE_TIMEOUT_MS = 1000;
const START_WAIT_MS = 15_000;
const START_POLL_MS = 250;
const SMOKE_TIMEOUT_MS = 180_000;

/** Every way this module touches the machine. */
export interface OllamaDeps {
  fetch: typeof fetch;
  /** Starts `ollama serve` detached from the terminal, with `env` added to the environment. */
  spawnServer(env: Record<string, string>): { kill(): void };
  sleep(ms: number): Promise<void>;
  env: Record<string, string | undefined>;
}

export function realOllamaDeps(): OllamaDeps {
  return {
    fetch,
    spawnServer: (env) => {
      const child = spawn('ollama', ['serve'], { stdio: 'ignore', env: { ...process.env, ...env } });
      child.on('error', () => undefined); // a missing binary shows up as the server never answering
      return { kill: () => void child.kill('SIGTERM') };
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    env: process.env,
  };
}

/**
 * The OLLAMA_HOST value when it points anywhere but loopback on the default port; null when local.
 * A local session must not send code to another machine, and 0.0.0.0 would expose the server to the network.
 */
export function remoteHost(env: Record<string, string | undefined>): string | null {
  const raw = env.OLLAMA_HOST?.trim();
  if (!raw) return null;
  let host = raw.replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '');
  let port = '11434';
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(host);
  if (!m) return raw;
  host = m[1]!.toLowerCase();
  if (m[2]) port = m[2];
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  // An explicit https:// is never the local server.
  if (/^https:\/\//i.test(raw)) return raw;
  return loopback && port === '11434' ? null : raw;
}

async function getJson(d: OllamaDeps, path: string, timeoutMs: number): Promise<unknown | null> {
  try {
    const res = await d.fetch(`${OLLAMA_URL}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? ((await res.json()) as unknown) : null;
  } catch {
    return null;
  }
}

export async function serverUp(d: OllamaDeps): Promise<boolean> {
  return (await getJson(d, '/api/version', PROBE_TIMEOUT_MS)) !== null;
}

export type ServerHandle = { ok: true; startedByHub: boolean; stop(): void } | { ok: false; error: string };

/** Use the running server, or start one on loopback. `stop()` ends only a server this call started. */
export async function ensureServer(d: OllamaDeps): Promise<ServerHandle> {
  const remote = remoteHost(d.env);
  if (remote) return { ok: false, error: `Ollama is set to a remote host (OLLAMA_HOST=${remote}); a local session must stay on this machine` };
  if (await serverUp(d)) return { ok: true, startedByHub: false, stop: () => undefined };
  const child = d.spawnServer({ OLLAMA_HOST: LOOPBACK_HOST });
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    child.kill();
  };
  for (let waited = 0; waited < START_WAIT_MS; waited += START_POLL_MS) {
    await d.sleep(START_POLL_MS);
    if (await serverUp(d)) return { ok: true, startedByHub: true, stop };
  }
  stop();
  return { ok: false, error: `Ollama did not answer on ${LOOPBACK_HOST} within 15 s of starting it` };
}

/** Tags the server has, without a ":latest" suffix; null when it does not answer. */
export async function listTags(d: OllamaDeps): Promise<string[] | null> {
  const models = ((await getJson(d, '/api/tags', PROBE_TIMEOUT_MS * 5)) as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return null;
  return models
    .map((m) => (m as { name?: unknown }).name)
    .filter((n): n is string => typeof n === 'string')
    .map((n) => n.replace(/:latest$/, ''));
}

/** The derived tag's definition: the base model at the context the hub runs it with. */
export function modelfile(m: LocalModel, context: number): string {
  return `FROM ${m.tag}\nPARAMETER num_ctx ${context}\n`;
}

/** Load the model and get one short answer out of it. */
export async function smokeTest(d: OllamaDeps, tag: string, timeoutMs = SMOKE_TIMEOUT_MS): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await d.fetch(`${OLLAMA_URL}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: tag, prompt: 'Reply with the single word: ready', stream: false }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, error: `Ollama answered ${res.status} for ${tag}` };
    const body = (await res.json()) as { response?: unknown; thinking?: unknown };
    const said = typeof body.response === 'string' && body.response.trim().length > 0;
    return said ? { ok: true } : { ok: false, error: `${tag} loaded but returned an empty answer` };
  } catch (err) {
    return { ok: false, error: `could not reach the model: ${(err as Error).message}` };
  }
}

/** How setup installs Ollama. The official script also sets up Ollama's own background service. */
export function installCommand(f: { platform: string; hasBrew: boolean }): { cmd: string; args: string[]; display: string; startsService: boolean } {
  if (f.platform === 'darwin' && f.hasBrew) return { cmd: 'brew', args: ['install', 'ollama'], display: 'brew install ollama', startsService: false };
  const script = 'curl -fsSL https://ollama.com/install.sh | sh';
  return { cmd: 'sh', args: ['-c', script], display: script, startsService: true };
}
