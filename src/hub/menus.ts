import chalk from 'chalk';
import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { AgentId } from '../agents/types.js';
import { glyphs } from '../pty/statusLine.js';
import type { AgentState } from './agentPicker.js';

export type MenuItem =
  | { kind: 'item'; name: string; value: string; description?: string; disabled?: boolean }
  | { kind: 'sep'; label?: string };

const item = (name: string, value: string, extra: { description?: string; disabled?: boolean } = {}): MenuItem => ({ kind: 'item', name, value, ...extra });
const sep = (label?: string): MenuItem => (label === undefined ? { kind: 'sep' } : { kind: 'sep', label });

export const INSTALL_HINTS: Record<AgentId, string> = {
  claude: 'npm i -g @anthropic-ai/claude-code',
  codex: 'npm i -g @openai/codex',
};

/** Project menu: the current folder first when it looks like a project, then recents, then the actions. */
export function projectMenuChoices(i: { cwd: string; cwdIsProject: boolean; recent: { dir: string; exists: boolean }[]; ascii: boolean }): MenuItem[] {
  const out: MenuItem[] = [];
  if (i.cwdIsProject) out.push(item(`This folder  ${chalk.bold(basename(i.cwd))}  ${chalk.dim(i.cwd)}`, `dir:${i.cwd}`, { description: 'Enter to pick an agent here' }));
  const recents = i.recent.filter((r) => r.dir !== i.cwd);
  if (recents.length) {
    out.push(sep('recent'));
    for (const r of recents) {
      if (r.exists) out.push(item(`${basename(r.dir)}  ${chalk.dim(r.dir)}`, `dir:${r.dir}`));
      else out.push(item(chalk.dim(`${basename(r.dir)}  ${r.dir}  (missing)`), `missing:${r.dir}`, { disabled: true }));
    }
  }
  if (out.length) out.push(sep());
  out.push(item('Existing project', 'existing', { description: 'Point me at a folder (Tab completes paths)' }));
  out.push(item('New project', 'new', { description: 'Create a folder and git init it' }));
  out.push(item('Quit', 'quit'));
  return out;
}

function loginLabel(s: AgentState, ascii: boolean): string {
  const g = glyphs(ascii);
  switch (s.login) {
    case 'logged-in':
      return chalk.green(`${g.on} logged in`);
    case 'logged-out':
      return chalk.yellow(`${g.off} not logged in`);
    default:
      return chalk.dim('? login unknown');
  }
}

/** Agent menu: installed/login state per agent, then history, price and navigation actions. */
export function agentMenuChoices(i: { states: AgentState[]; unpriced: string[]; hasHistory: boolean; ascii: boolean; resumable?: AgentId[] }): { items: MenuItem[]; banner: string | null } {
  const g = glyphs(i.ascii);
  const out: MenuItem[] = [];
  const nameCol = Math.max(12, ...i.states.map((s) => s.displayName.length + 1));
  for (const s of i.states) {
    const name = s.displayName.padEnd(nameCol);
    if (!s.detect.installed) {
      out.push(item(`${name}${chalk.red(`${g.bad} not installed`)}`, `agent:${s.id}`, { disabled: true, description: INSTALL_HINTS[s.id] }));
      continue;
    }
    const version = (s.detect.version ?? '').padEnd(10);
    const description = s.login === 'logged-out' ? 'select to log in, then launch' : s.login === 'unknown' ? 'login state unknown — will launch anyway' : undefined;
    out.push(item(`${name}${chalk.dim(version)}${loginLabel(s, i.ascii)}`, `agent:${s.id}`, description ? { description } : {}));
  }
  out.push(sep());
  for (const id of i.resumable ?? []) {
    const s = i.states.find((x) => x.id === id);
    if (s?.detect.installed) out.push(item(`Resume last ${s.displayName} session`, `resume:${id}`));
  }
  if (i.hasHistory) out.push(item('Show history (last 10 sessions)', 'history'));
  for (const m of i.unpriced) out.push(item(`Add a price for ${m}`, `price:${m}`, { description: 'writes ~/.config/supercoder/pricing.json' }));
  out.push(item('Change project', 'project'));
  out.push(item('Quit', 'quit'));
  const none = i.states.every((s) => !s.detect.installed);
  const banner = none
    ? chalk.yellow(` neither agent is installed — ${i.states.map((s) => INSTALL_HINTS[s.id]).join('  or  ')}`)
    : null;
  return { items: out, banner };
}

/** Menu after a session ends. */
export function nextMenuChoices(i: { agent: AgentState; other: AgentState | null; canResume: boolean; hasHistory: boolean }): MenuItem[] {
  const out: MenuItem[] = [];
  if (i.canResume) out.push(item(`Resume this ${i.agent.displayName} session`, 'resume'));
  out.push(item(`Run ${i.agent.displayName} again`, 'again'));
  if (i.other && i.other.detect.installed) out.push(item(`Run this project in ${i.other.displayName} now`, `other:${i.other.id}`));
  out.push(item('Switch agent', 'switch'));
  if (i.hasHistory) out.push(item('Show history (last 10 sessions)', 'history'));
  out.push(item('Change project', 'project'));
  out.push(item('Quit', 'quit'));
  return out;
}

/** Drop recents whose folder is gone and persist the list. */
export function pruneRecent(path: string, recent: string[], exists: (dir: string) => boolean): string[] {
  const kept = recent.filter(exists);
  if (kept.length !== recent.length) {
    try {
      writeFileSync(path, JSON.stringify(kept, null, 2) + '\n');
    } catch {
      // best effort
    }
  }
  return kept;
}
