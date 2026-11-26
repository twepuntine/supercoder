import chalk from 'chalk';
import { DISK_HEADROOM_GB, type LocalModel } from './catalog.js';

/** What the hub measured about this machine. Gathered in facts.ts; judged here. */
export interface HostFacts {
  platform: string;
  arch: string;
  /** Total RAM in GiB. */
  totalMemGb: number;
  /** Linux only; VRAM in whole GB. */
  gpus: { vendor: 'nvidia' | 'amd'; vramGb: number }[];
  /** Free decimal GB on the volume holding Ollama's models; null when it could not be read. */
  freeDiskGb: number | null;
  modelDir: string;
  codex: { installed: boolean; version?: string };
  ollama: { installed: boolean; version?: string; serverUp: boolean };
  downloadedTags: string[];
}

export type CheckId = 'platform' | 'accelerator' | 'memory' | 'disk' | 'codex' | 'ollama';

export interface Check {
  id: CheckId;
  label: string;
  value: string;
  need: string;
  pass: boolean;
  /** A failed hard check blocks setup. */
  hard: boolean;
}

export interface EligibleModel {
  model: LocalModel;
  downloaded: boolean;
}

export interface HostCheckResult {
  checks: Check[];
  eligible: EligibleModel[];
  ok: boolean;
  usableMemGb: number;
}

const gb = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} GB`;

/** Pure: does this machine meet the minimum requirements, and which models can it run? */
export function checkHost(f: HostFacts, catalog: LocalModel[]): HostCheckResult {
  const mac = f.platform === 'darwin';
  const linux = f.platform === 'linux';
  const platformOk = (mac && f.arch === 'arm64') || (linux && (f.arch === 'x64' || f.arch === 'arm64'));
  const platformName = mac ? (f.arch === 'arm64' ? 'macOS on Apple Silicon' : 'macOS on Intel') : linux ? `Linux ${f.arch}` : f.platform;

  const bestGpu = f.gpus.reduce<{ vendor: string; vramGb: number } | null>((a, g) => (a === null || g.vramGb > a.vramGb ? g : a), null);
  const usableMemGb = mac ? f.totalMemGb : (bestGpu?.vramGb ?? 0);
  const minMem = (m: LocalModel) => (mac ? m.minMemoryGb.mac : m.minMemoryGb.linux);
  const smallest = [...catalog].sort((a, b) => minMem(a) - minMem(b) || a.downloadGb - b.downloadGb)[0];

  const downloaded = (m: LocalModel) => f.downloadedTags.includes(m.tag);
  const fitsDisk = (m: LocalModel) => downloaded(m) || (f.freeDiskGb !== null && f.freeDiskGb >= m.downloadGb + DISK_HEADROOM_GB);
  const memEligible = catalog.filter((m) => usableMemGb >= minMem(m));
  const eligible = platformOk ? memEligible.filter(fitsDisk).map((model) => ({ model, downloaded: downloaded(model) })) : [];

  const checks: Check[] = [];
  checks.push({ id: 'platform', label: 'Platform', value: platformName, need: 'Apple Silicon Mac or Linux', pass: platformOk, hard: true });
  if (linux) {
    checks.push({
      id: 'accelerator',
      label: 'GPU',
      value: bestGpu ? `${bestGpu.vendor === 'nvidia' ? 'NVIDIA' : 'AMD'}, ${gb(bestGpu.vramGb)}` : 'none found',
      need: 'NVIDIA or AMD GPU',
      pass: bestGpu !== null,
      hard: true,
    });
  }
  if (smallest) {
    checks.push({ id: 'memory', label: mac || !linux ? 'Memory' : 'GPU memory', value: gb(usableMemGb), need: `need ${gb(minMem(smallest))}`, pass: usableMemGb >= minMem(smallest), hard: true });
    // Judge disk against what this machine could actually run; with nothing runnable, against the smallest model.
    const diskFor = memEligible.length ? memEligible : [smallest];
    const cheapest = [...diskFor].sort((a, b) => a.downloadGb - b.downloadGb)[0]!;
    checks.push({
      id: 'disk',
      label: 'Free disk',
      value: f.freeDiskGb === null ? 'unknown' : gb(Math.floor(f.freeDiskGb)),
      need: `need ${gb(cheapest.downloadGb + DISK_HEADROOM_GB)} for ${cheapest.tag}`,
      pass: diskFor.some(fitsDisk),
      hard: true,
    });
  }
  checks.push({ id: 'codex', label: 'Codex CLI', value: f.codex.installed ? (f.codex.version ?? 'installed') : 'not installed', need: 'install: npm i -g @openai/codex', pass: f.codex.installed, hard: true });
  checks.push({
    id: 'ollama',
    label: 'Ollama',
    value: f.ollama.installed ? (f.ollama.version ?? 'installed') : 'not installed',
    need: f.ollama.installed ? (f.ollama.serverUp ? 'running' : 'not running; supercoder starts it when needed') : 'setup installs it',
    pass: f.ollama.installed,
    hard: false,
  });

  return { checks, eligible, ok: checks.every((c) => !c.hard || c.pass), usableMemGb };
}

/** The check table: one line per requirement with the measured value and what is needed. */
export function renderChecks(r: HostCheckResult, o: { ascii: boolean }): string {
  const yes = o.ascii ? 'ok' : '✓';
  const no = o.ascii ? 'XX' : '✗';
  const info = o.ascii ? '--' : '·';
  const labelCol = Math.max(...r.checks.map((c) => c.label.length)) + 2;
  const valueCol = Math.max(...r.checks.map((c) => c.value.length)) + 2;
  return r.checks
    .map((c) => {
      const mark = c.pass ? chalk.green(yes) : c.hard ? chalk.red(no) : chalk.dim(info);
      const showNeed = !c.pass || c.id === 'memory' || c.id === 'disk' || c.id === 'ollama';
      return `  ${mark} ${c.label.padEnd(labelCol)}${c.value.padEnd(valueCol)}${showNeed ? chalk.dim(`(${c.need})`) : ''}`.trimEnd();
    })
    .join('\n');
}
