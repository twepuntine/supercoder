import { existsSync, readdirSync, readFileSync, statfsSync } from 'node:fs';
import { homedir, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { detectBinary } from '../agents/exec.js';
import type { Exec } from '../agents/types.js';
import type { HostFacts } from './hostCheck.js';

/** Every way facts.ts touches the machine, so the gathering logic can be tested without one. */
export interface FactDeps {
  exec: Exec;
  platform: string;
  arch: string;
  totalmemBytes: number;
  env: Record<string, string | undefined>;
  home: string;
  exists(path: string): boolean;
  /** Entry names; [] when unreadable. */
  listDir(path: string): string[];
  readText(path: string): string | null;
  /** Bytes available to this user on the volume holding `path`; null when it cannot be read. */
  freeBytes(path: string): number | null;
  /** Parsed JSON, or null on any failure (refused, timeout, bad JSON). */
  fetchJson(url: string, timeoutMs: number): Promise<unknown | null>;
}

const GIB = 2 ** 30;
const TAGS_URL = 'http://127.0.0.1:11434/api/tags';
const NVIDIA_ARGS = ['--query-gpu=memory.total', '--format=csv,noheader,nounits'];

export function realFactDeps(exec: Exec): FactDeps {
  return {
    exec,
    platform: process.platform,
    arch: process.arch,
    totalmemBytes: totalmem(),
    env: process.env,
    home: homedir(),
    exists: existsSync,
    listDir: (p) => {
      try {
        return readdirSync(p);
      } catch {
        return [];
      }
    },
    readText: (p) => {
      try {
        return readFileSync(p, 'utf8');
      } catch {
        return null;
      }
    },
    freeBytes: (p) => {
      try {
        const s = statfsSync(p);
        return s.bavail * s.bsize;
      } catch {
        return null;
      }
    },
    fetchJson: async (url, timeoutMs) => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
        return res.ok ? ((await res.json()) as unknown) : null;
      } catch {
        return null;
      }
    },
  };
}

/** Where Ollama keeps its models: the override, the Linux system service's store, or the user's own. */
export function modelDir(d: Pick<FactDeps, 'env' | 'home' | 'exists'>): string {
  const override = d.env.OLLAMA_MODELS?.trim();
  if (override) return override;
  const system = '/usr/share/ollama/.ollama/models';
  if (d.exists(system)) return system;
  return join(d.home, '.ollama', 'models');
}

/** `nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits` → MiB per GPU. */
export function parseNvidiaSmi(stdout: string): number[] {
  return stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\d+$/.test(l))
    .map(Number);
}

async function linuxGpus(d: FactDeps): Promise<HostFacts['gpus']> {
  const gpus: HostFacts['gpus'] = [];
  const smi = await d.exec('nvidia-smi', NVIDIA_ARGS);
  // A 24 GB card reports 24564 MiB; whole-GB rounding keeps it at 24.
  if (smi.code === 0) for (const mib of parseNvidiaSmi(smi.stdout)) gpus.push({ vendor: 'nvidia', vramGb: Math.round(mib / 1024) });
  for (const card of d.listDir('/sys/class/drm')) {
    if (!/^card\d+$/.test(card)) continue;
    const bytes = Number((d.readText(`/sys/class/drm/${card}/device/mem_info_vram_total`) ?? '').trim());
    if (Number.isFinite(bytes) && bytes > 0) gpus.push({ vendor: 'amd', vramGb: Math.round(bytes / GIB) });
  }
  return gpus;
}

function existingParent(d: Pick<FactDeps, 'exists'>, path: string): string {
  let p = path;
  while (!d.exists(p)) {
    const up = dirname(p);
    if (up === p) break;
    p = up;
  }
  return p;
}

function tagsFromServer(json: unknown): string[] | null {
  const models = (json as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return null;
  return models
    .map((m) => (m as { name?: unknown }).name)
    .filter((n): n is string => typeof n === 'string')
    .map((n) => n.replace(/:latest$/, ''));
}

function tagsFromManifests(d: FactDeps, dir: string): string[] {
  const lib = join(dir, 'manifests', 'registry.ollama.ai', 'library');
  const out: string[] = [];
  for (const name of d.listDir(lib)) for (const tag of d.listDir(join(lib, name))) out.push(tag === 'latest' ? name : `${name}:${tag}`);
  return out;
}

const version = (out: string) => /(\d+\.\d+\.\d+[^\s]*)/.exec(out)?.[1];

/** Measure the machine. Never starts or installs anything. */
export async function gatherFacts(d: FactDeps): Promise<HostFacts> {
  const dir = modelDir(d);
  const free = d.freeBytes(existingParent(d, dir));
  const [codex, ollamaBin, tagsJson, gpus] = await Promise.all([
    detectBinary(d.exec, 'codex', version),
    detectBinary(d.exec, 'ollama', version),
    d.fetchJson(TAGS_URL, 1000),
    d.platform === 'linux' ? linuxGpus(d) : Promise.resolve([]),
  ]);
  // `ollama --version` exits 0 with the version behind warning lines when the server is down; some builds put it on stderr.
  let ollamaVersion = ollamaBin.version;
  if (ollamaBin.installed && !ollamaVersion) {
    const r = await d.exec('ollama', ['--version']);
    ollamaVersion = version(`${r.stdout}\n${r.stderr}`);
  }
  const serverTags = tagsFromServer(tagsJson);
  const facts: HostFacts = {
    platform: d.platform,
    arch: d.arch,
    totalMemGb: Math.round((d.totalmemBytes / GIB) * 10) / 10,
    gpus,
    freeDiskGb: free === null ? null : free / 1e9,
    modelDir: dir,
    codex: codex.installed ? { installed: true, ...(codex.version ? { version: codex.version } : {}) } : { installed: false },
    ollama: { installed: ollamaBin.installed, ...(ollamaVersion ? { version: ollamaVersion } : {}), serverUp: serverTags !== null },
    downloadedTags: serverTags ?? tagsFromManifests(d, dir),
  };
  // Test hook: a JSON file whose keys replace gathered facts, so the blocked path can be shown on a capable machine.
  const fake = d.env.SUPERCODER_FAKE_HOST_FACTS;
  if (fake) {
    try {
      const over: unknown = JSON.parse(d.readText(fake) ?? '');
      if (typeof over === 'object' && over !== null && !Array.isArray(over)) Object.assign(facts, over);
    } catch {
      // ignore a bad override
    }
  }
  return facts;
}
