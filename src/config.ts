import { homedir } from 'node:os';
import { join } from 'node:path';

/** Directory holding all hub state. Overridable for tests. */
export function configDir(): string {
  return process.env.SUPERCODER_CONFIG_DIR || join(homedir(), '.config', 'supercoder');
}

export function paths(): { index: string; projects: string; pricing: string } {
  const dir = configDir();
  return {
    index: join(dir, 'index.json'),
    projects: join(dir, 'projects.json'),
    pricing: join(dir, 'pricing.json'),
  };
}

/** Root of Claude Code's per-project transcript directories. Read-only. */
export function claudeProjectsDir(): string {
  return process.env.SUPERCODER_CLAUDE_PROJECTS_DIR || join(homedir(), '.claude', 'projects');
}

/** Root of Codex CLI's session rollouts. Read-only. */
export function codexSessionsDir(): string {
  return process.env.SUPERCODER_CODEX_SESSIONS_DIR || join(homedir(), '.codex', 'sessions');
}
