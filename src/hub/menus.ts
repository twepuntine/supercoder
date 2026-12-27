import chalk from 'chalk';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import type { AgentId } from '../agents/types.js';
import { glyphs } from '../pty/statusLine.js';
import type { AgentState } from './agentPicker.js';
import type { BusyAgent } from './busy.js';
import { writeFileAtomic } from '../store/atomicWrite.js';
import { accent, agentColor, tildePath } from './theme.js';

export type MenuItem =
  | { kind: 'item'; name: string; value: string; description?: string; disabled?: boolean }
  | { kind: 'sep'; label?: string };

const item = (name: string, value: string, extra: { description?: string; disabled?: boolean } = {}): MenuItem => ({ kind: 'item', name, value, ...extra });
const sep = (label?: string): MenuItem => (label === undefined ? { kind: 'sep' } : { kind: 'sep', label });

export const INSTALL_HINTS: Record<AgentId, string> = {
  claude: 'npm i -g @anthropic-ai/claude-code',
  codex: 'npm i -g @openai/codex',
  local: 'choose "Set up local model…"',
};

/** Project menu: the current folder first when it looks like a project, then recents, then the actions. Names line up in one column, paths are shortened to ~. */
export function projectMenuChoices(i: { cwd: string; cwdIsProject: boolean; recent: { dir: string; exists: boolean }[]; ascii: boolean; home?: string }): MenuItem[] {
  const home = i.home ?? homedir();
  const out: MenuItem[] = [];
  const recents = i.recent.filter((r) => r.dir !== i.cwd);
  const shown = [...(i.cwdIsProject ? [i.cwd] : []), ...recents.map((r) => r.dir)];
  const nameCol = Math.min(28, Math.max(0, ...shown.map((d) => basename(d).length))) + 3;
  const row = (dir: string) => `${chalk.bold(basename(dir).padEnd(nameCol))}${chalk.dim(tildePath(dir, home))}`;
  if (i.cwdIsProject) out.push(item(`${row(i.cwd)}   ${accent('this folder')}`, `dir:${i.cwd}`, { description: 'Enter to pick an agent here' }));
  if (recents.length) {
    out.push(sep('recent'));
    for (const r of recents) {
      if (r.exists) out.push(item(row(r.dir), `dir:${r.dir}`));
      else out.push(item(chalk.dim(`${basename(r.dir).padEnd(nameCol)}${tildePath(r.dir, home)}  (missing)`), `missing:${r.dir}`, { disabled: true }));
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
export function agentMenuChoices(i: { states: AgentState[]; unpriced: string[]; hasHistory: boolean; ascii: boolean; resumable?: AgentId[]; localNotice?: string | null }): { items: MenuItem[]; banner: string | null } {
  const g = glyphs(i.ascii);
  const out: MenuItem[] = [];
  const nameCol = Math.max(12, ...i.states.map((s) => s.displayName.length + 1));
  for (const s of i.states) {
    const name = chalk.bold(agentColor(s.id, s.displayName.padEnd(nameCol)));
    if (s.id === 'local') {
      // The local model has no login and is "set up" rather than installed.
      if (!s.detect.installed) {
        out.push(item(`${name}${chalk.dim('not set up')}`, 'agent:local', { disabled: true, description: INSTALL_HINTS.local }));
      } else {
        const ready = `${name}${chalk.dim(`${s.detect.version ?? ''}   `)}${chalk.green(`${g.on} ready (offline)`)}`;
        out.push(i.localNotice ? item(ready, 'agent:local', { disabled: true, description: i.localNotice }) : item(ready, 'agent:local'));
      }
      continue;
    }
    if (!s.detect.installed) {
      out.push(item(`${name}${chalk.red(`${g.bad} not installed`)}`, `agent:${s.id}`, { disabled: true, description: INSTALL_HINTS[s.id] }));
      continue;
    }
    const version = (s.detect.version ?? '').padEnd(10);
    const description = s.login === 'logged-out' ? 'select to log in, then launch' : s.login === 'unknown' ? 'login state unknown — will launch anyway' : undefined;
    out.push(item(`${name}${chalk.dim(version)}${loginLabel(s, i.ascii)}`, `agent:${s.id}`, description ? { description } : {}));
  }
  out.push(sep());
  const local = i.states.find((s) => s.id === 'local');
  if (local) out.push(item(local.detect.installed ? 'Change local model…' : 'Set up local model…', 'setup-local', { description: 'checks this machine first' }));
  if (local) out.push(item('Check for new local models…', 'update-local', { description: 'downloads the current list from github.com/twepuntine/supercoder' }));
  for (const id of i.resumable ?? []) {
    const s = i.states.find((x) => x.id === id);
    if (s?.detect.installed) out.push(item(`Resume last ${s.displayName} session`, `resume:${id}`));
  }
  if (i.hasHistory) out.push(item('Show history (last 10 sessions)', 'history'));
  for (const m of i.unpriced) out.push(item(`Add a price for ${m}`, `price:${m}`, { description: 'writes ~/.config/supercoder/pricing.json' }));
  out.push(item('Change project', 'project'));
  out.push(item('Quit', 'quit'));
  // The local model is set up from this menu, so only the two installable agents count here.
  const installable = i.states.filter((s) => s.id !== 'local');
  const none = installable.every((s) => !s.detect.installed);
  const banner = none
    ? chalk.yellow(` neither agent is installed — ${installable.map((s) => INSTALL_HINTS[s.id]).join('  or  ')}`)
    : null;
  return { items: out, banner };
}

/** Menu after a session ends. */
export function nextMenuChoices(i: { agent: AgentState; others: AgentState[]; canResume: boolean; hasHistory: boolean }): MenuItem[] {
  const out: MenuItem[] = [];
  if (i.canResume) out.push(item(`Resume this ${i.agent.displayName} session`, 'resume'));
  out.push(item(`Run ${i.agent.displayName} again`, 'again'));
  for (const o of i.others) if (o.detect.installed) out.push(item(`Run this project in ${o.displayName} now`, `other:${o.id}`));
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
      writeFileAtomic(path, JSON.stringify(kept, null, 2) + '\n');
    } catch {
      // best effort
    }
  }
  return kept;
}

const DISPLAY_NAMES: Record<AgentId, string> = { claude: 'Claude Code', codex: 'Codex CLI', local: 'Local model' };

function ago(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/** The page shown before a launch when something else is already working in the folder. */
export function busyWarning(busy: BusyAgent[], o: { nowMs: number; ascii: boolean }): string {
  const g = o.ascii ? '!' : '⚠';
  const lines = busy.map((b) => {
    const name = DISPLAY_NAMES[b.agent];
    const since = b.sinceMs === null ? 'a while' : ago(Math.max(0, o.nowMs - b.sinceMs));
    if (b.source === 'hub') return ` ${g} ${name} is running here from another supercoder (pid ${b.pid}, started ${since} ago)`;
    if (b.source === 'claude') return ` ${g} ${name} is already running in this folder (pid ${b.pid}, started ${since} ago)`;
    return ` ${g} ${name} wrote to its log for this folder ${since} ago, so it is probably still running`;
  });
  return lines.map((l) => chalk.yellow(l)).join('\n') + '\n' + chalk.dim(" Two agents editing the same files at once can corrupt each other's work.");
}

export function busyMenuChoices(): MenuItem[] {
  return [item('Back to the menu', 'back'), item('Launch anyway', 'launch', { description: 'you accept that both may edit the same files' })];
}
