import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentId } from './agents/types.js';

/** Directory holding all hub state. Overridable for tests. */
export function configDir(): string {
  return process.env.SUPERCODER_CONFIG_DIR || join(homedir(), '.config', 'supercoder');
}

export function paths(): { index: string; projects: string; pricing: string; config: string; locks: string; local: string; localModels: string } {
  const dir = configDir();
  return {
    index: join(dir, 'index.json'),
    projects: join(dir, 'projects.json'),
    pricing: join(dir, 'pricing.json'),
    config: join(dir, 'config.json'),
    locks: join(dir, 'locks'),
    local: join(dir, 'local.json'),
    localModels: join(dir, 'local-models.json'),
  };
}

/** Root of Claude Code's per-project transcript directories. Read-only. */
export function claudeProjectsDir(): string {
  return process.env.SUPERCODER_CLAUDE_PROJECTS_DIR || join(homedir(), '.claude', 'projects');
}

/** Claude Code's per-process session markers (<pid>.json with cwd). Read-only. */
export function claudeSessionsDir(): string {
  return process.env.SUPERCODER_CLAUDE_SESSIONS_DIR || join(homedir(), '.claude', 'sessions');
}

/** Root of Codex CLI's session rollouts. Read-only. */
export function codexSessionsDir(): string {
  return process.env.SUPERCODER_CODEX_SESSIONS_DIR || join(homedir(), '.codex', 'sessions');
}

/** Codex home used only by local-model sessions: logged out, no plugins, nothing shared with the user's ~/.codex. */
export function localCodexHome(): string {
  return process.env.SUPERCODER_LOCAL_CODEX_HOME || join(configDir(), 'codex-local');
}

/** Session rollouts written by local-model sessions. Read-only. */
export function localSessionsDir(): string {
  return join(localCodexHome(), 'sessions');
}

export interface Config {
  /** Where new projects are created; `~` allowed in the file, expanded on load. */
  defaultParent: string;
  extraArgs: Record<AgentId, string[]>;
  budgetUsd: number | null;
  bell: boolean;
  longTurnSeconds: number;
  barStyle: 'inverse' | 'dim';
  ascii: boolean;
  detectTimeoutMs: number;
}

export function defaultConfig(): Config {
  return {
    defaultParent: '~/Projects',
    extraArgs: { claude: [], codex: [], local: [] },
    budgetUsd: null,
    bell: true,
    longTurnSeconds: 30,
    barStyle: 'inverse',
    ascii: false,
    detectTimeoutMs: 5000,
  };
}

function expandTilde(p: string): string {
  if (p === '~') return homedir();
  return p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}

function strList(x: unknown): string[] | null {
  return Array.isArray(x) && x.every((s) => typeof s === 'string') ? (x as string[]) : null;
}

/** Read ~/.config/supercoder/config.json. Each key falls back independently; a corrupt file warns once. */
export function loadConfig(path: string = paths().config): { config: Config; warning: string | null } {
  const cfg = defaultConfig();
  let raw: unknown = null;
  let warning: string | null = null;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') warning = `could not read ${path} (${(err as Error).message}); using defaults`;
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>;
    if (typeof o.defaultParent === 'string' && o.defaultParent.trim()) cfg.defaultParent = o.defaultParent.trim();
    if (typeof o.extraArgs === 'object' && o.extraArgs !== null) {
      const ea = o.extraArgs as Record<string, unknown>;
      for (const id of ['claude', 'codex', 'local'] as AgentId[]) {
        const list = strList(ea[id]);
        if (list) cfg.extraArgs[id] = list;
      }
    }
    if (o.budgetUsd === null || (typeof o.budgetUsd === 'number' && o.budgetUsd > 0)) cfg.budgetUsd = o.budgetUsd as number | null;
    if (typeof o.bell === 'boolean') cfg.bell = o.bell;
    if (typeof o.longTurnSeconds === 'number' && o.longTurnSeconds > 0) cfg.longTurnSeconds = o.longTurnSeconds;
    if (o.barStyle === 'inverse' || o.barStyle === 'dim') cfg.barStyle = o.barStyle;
    if (typeof o.ascii === 'boolean') cfg.ascii = o.ascii;
    if (typeof o.detectTimeoutMs === 'number' && o.detectTimeoutMs > 0) cfg.detectTimeoutMs = o.detectTimeoutMs;
  } else if (raw !== null) {
    warning = `${path} is not a JSON object; using defaults`;
  }
  cfg.defaultParent = expandTilde(cfg.defaultParent);
  return { config: cfg, warning };
}
