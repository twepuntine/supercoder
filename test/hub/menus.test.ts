import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toAgentChoice, type AgentState } from '../../src/hub/agentPicker.js';
import { agentMenuChoices, nextMenuChoices, projectMenuChoices, pruneRecent, type MenuItem } from '../../src/hub/menus.js';

// eslint-disable-next-line no-control-regex
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
const items = (xs: MenuItem[]) => xs.filter((x): x is Extract<MenuItem, { kind: 'item' }> => x.kind === 'item');
const names = (xs: MenuItem[]) => xs.map((x) => (x.kind === 'sep' ? `--${x.label ?? ''}` : strip(x.name)));

const claude: AgentState = { id: 'claude', displayName: 'Claude Code', detect: { installed: true, version: '2.1.319', path: '/x/claude' }, login: 'logged-in' };
const codex: AgentState = { id: 'codex', displayName: 'Codex CLI', detect: { installed: true, version: '0.166.0', path: '/x/codex' }, login: 'logged-out' };
const missing: AgentState = { id: 'codex', displayName: 'Codex CLI', detect: { installed: false }, login: 'unknown' };

describe('projectMenuChoices', () => {
  it('puts This folder first when cwd is a project, then recents, then existing/new/quit', () => {
    const xs = projectMenuChoices({
      cwd: '/Users/me/Projects/app',
      cwdIsProject: true,
      recent: [{ dir: '/Users/me/Projects/sc-e2e', exists: true }, { dir: '/Users/me/old/biller', exists: false }],
      ascii: false,
      home: '/Users/me',
    });
    expect(names(xs)).toEqual([
      'app      ~/Projects/app   this folder',
      '--recent',
      'sc-e2e   ~/Projects/sc-e2e',
      'biller   ~/old/biller  (missing)',
      '--',
      'Existing project',
      'New project',
      'Quit',
    ]);
    const it = items(xs);
    expect(it[0].value).toBe('dir:/Users/me/Projects/app');
    expect(it[1].value).toBe('dir:/Users/me/Projects/sc-e2e');
    expect(it[2].disabled).toBe(true);
    expect(it[2].value).toBe('missing:/Users/me/old/biller');
  });

  it('without a project cwd or recents it is just the three actions', () => {
    expect(names(projectMenuChoices({ cwd: '/tmp', cwdIsProject: false, recent: [], ascii: false }))).toEqual(['Existing project', 'New project', 'Quit']);
  });

  it('does not list the cwd twice when it is also a recent', () => {
    const xs = projectMenuChoices({ cwd: '/p/a', cwdIsProject: true, recent: [{ dir: '/p/a', exists: true }, { dir: '/p/b', exists: true }], ascii: false });
    expect(names(xs).filter((n) => n.includes('/p/a')).length).toBe(1);
  });
});

describe('agentMenuChoices', () => {
  it('lists agents with state, then history/add-price/change/quit', () => {
    const { items: xs, banner } = agentMenuChoices({ states: [claude, codex], unpriced: ['gpt-6-astra'], hasHistory: true, ascii: false });
    expect(banner).toBeNull();
    expect(names(xs)).toEqual([
      expect.stringMatching(/^Claude Code\s+2\.1\.319\s+● logged in$/),
      expect.stringMatching(/^Codex CLI\s+0\.166\.0\s+○ not logged in$/),
      '--',
      'Show history (last 10 sessions)',
      'Add a price for gpt-6-astra',
      'Change project',
      'Quit',
    ]);
    const it = items(xs);
    expect(it[0].value).toBe('agent:claude');
    expect(it[1].value).toBe('agent:codex');
    expect(it[1].description).toContain('log in');
    expect(it[2].value).toBe('history');
    expect(it[3].value).toBe('price:gpt-6-astra');
  });

  it('a missing agent is disabled with an install hint, and ascii swaps the glyphs', () => {
    const { items: xs } = agentMenuChoices({ states: [claude, missing], unpriced: [], hasHistory: false, ascii: true });
    const it = items(xs);
    expect(strip(it[1].name)).toMatch(/^Codex CLI\s+x not installed$/);
    expect(it[1].disabled).toBe(true);
    expect(it[1].description).toBe('npm i -g @openai/codex');
    expect(strip(it[0].name)).toContain('* logged in');
    expect(names(xs)).not.toContain('Show history (last 10 sessions)');
  });

  it('says so when neither agent is installed', () => {
    const { banner } = agentMenuChoices({ states: [{ ...claude, detect: { installed: false }, login: 'unknown' }, missing], unpriced: [], hasHistory: false, ascii: false });
    expect(strip(banner ?? '')).toContain('neither agent is installed');
  });
});

const localOff: AgentState = { id: 'local', displayName: 'Local model', detect: { installed: false }, login: 'unknown' };
const localOn: AgentState = { id: 'local', displayName: 'Local model', detect: { installed: true, version: 'gpt-oss:20b' }, login: 'logged-in' };

describe('agentMenuChoices with the local model', () => {
  const row = (xs: MenuItem[]) => items(xs).find((x) => x.value === 'agent:local')!;
  const action = (xs: MenuItem[]) => items(xs).find((x) => x.value === 'setup-local')!;

  it('shows the local model as not set up, unselectable, with the setup action next', () => {
    const { items: xs } = agentMenuChoices({ states: [claude, codex, localOff], unpriced: [], hasHistory: true, ascii: false });
    expect(strip(row(xs).name)).toMatch(/^Local model\s+not set up$/);
    expect(row(xs).disabled).toBe(true);
    expect(row(xs).description).toBe('choose "Set up local model…"');
    expect(strip(action(xs).name)).toBe('Set up local model…');
    expect(action(xs).description).toBe('checks this machine first');
    const n = names(xs);
    expect(n.indexOf('Set up local model…')).toBe(n.indexOf('--') + 1);
    expect(n.indexOf('Set up local model…')).toBeLessThan(n.indexOf('Show history (last 10 sessions)'));
  });

  it('shows a set-up local model as ready and offline, with the model name', () => {
    const { items: xs } = agentMenuChoices({ states: [claude, codex, localOn], unpriced: [], hasHistory: false, ascii: false });
    expect(strip(row(xs).name)).toMatch(/^Local model\s+gpt-oss:20b\s+● ready \(offline\)$/);
    expect(strip(row(xs).name)).not.toContain('logged in');
    expect(row(xs).disabled).toBeUndefined();
    expect(strip(action(xs).name)).toBe('Change local model…');
  });

  it('offers a check for new local models right after the setup action', () => {
    const { items: xs } = agentMenuChoices({ states: [claude, codex, localOff], unpriced: [], hasHistory: false, ascii: false });
    const n = names(xs);
    expect(n.indexOf('Check for new local models…')).toBe(n.indexOf('Set up local model…') + 1);
    expect(items(xs).find((x) => x.value === 'update-local')!.description).toContain('github.com/twepuntine/supercoder');
  });

  it('disables the local model with the reason when Ollama points at another machine', () => {
    const { items: xs } = agentMenuChoices({ states: [claude, codex, localOn], unpriced: [], hasHistory: false, ascii: false, localNotice: 'Ollama is set to a remote host (192.168.1.5:11434)' });
    expect(row(xs).disabled).toBe(true);
    expect(row(xs).description).toBe('Ollama is set to a remote host (192.168.1.5:11434)');
  });

  it('offers no setup action when the hub has no local agent', () => {
    const { items: xs } = agentMenuChoices({ states: [claude, codex], unpriced: [], hasHistory: false, ascii: false });
    expect(action(xs)).toBeUndefined();
  });

  it('the nothing-installed banner is about Claude Code and Codex only', () => {
    const noClaude: AgentState = { id: 'claude', displayName: 'Claude Code', detect: { installed: false }, login: 'unknown' };
    const { banner } = agentMenuChoices({ states: [noClaude, missing, localOff], unpriced: [], hasHistory: false, ascii: false });
    expect(strip(banner!)).toContain('npm i -g @anthropic-ai/claude-code');
    expect(strip(banner!)).toContain('npm i -g @openai/codex');
    expect(strip(banner!)).not.toContain('Set up local model');
    expect(agentMenuChoices({ states: [claude, missing, localOff], unpriced: [], hasHistory: false, ascii: false }).banner).toBeNull();
  });

  it('offers to resume the last local session', () => {
    const { items: xs } = agentMenuChoices({ states: [claude, codex, localOn], unpriced: [], hasHistory: true, ascii: false, resumable: ['local'] });
    expect(names(xs)).toContain('Resume last Local model session');
  });
});

describe('toAgentChoice', () => {
  const states = [claude, codex, localOn];
  it('maps the setup action', () => expect(toAgentChoice('setup-local', states)).toEqual({ setupLocal: true }));
  it('maps the check for new local models', () => expect(toAgentChoice('update-local', states)).toEqual({ updateLocal: true }));
  it('maps an agent pick, sending a logged-out agent to login', () => {
    expect(toAgentChoice('agent:claude', states)).toEqual({ agent: 'claude' });
    expect(toAgentChoice('agent:codex', states)).toEqual({ login: 'codex' });
    expect(toAgentChoice('agent:local', states)).toEqual({ agent: 'local' });
  });
  it('maps the navigation actions', () => {
    expect(toAgentChoice('quit', states)).toEqual({ quit: true });
    expect(toAgentChoice('project', states)).toEqual({ changeProject: true });
    expect(toAgentChoice('history', states)).toEqual({ history: true });
    expect(toAgentChoice('resume:local', states)).toEqual({ resumeLast: 'local' });
    expect(toAgentChoice('price:gpt-6', states)).toEqual({ price: 'gpt-6' });
  });
});

describe('nextMenuChoices with three agents', () => {
  it('offers every other installed agent', () => {
    const xs = items(nextMenuChoices({ agent: claude, others: [codex, localOn], canResume: false, hasHistory: false }));
    expect(xs.filter((x) => x.value.startsWith('other:')).map((x) => [strip(x.name), x.value])).toEqual([
      ['Run this project in Codex CLI now', 'other:codex'],
      ['Run this project in Local model now', 'other:local'],
    ]);
  });
  it('leaves out an agent that is not installed or not set up', () => {
    const xs = items(nextMenuChoices({ agent: claude, others: [missing, localOff], canResume: false, hasHistory: false }));
    expect(xs.some((x) => x.value.startsWith('other:'))).toBe(false);
  });
});

describe('nextMenuChoices', () => {
  it('offers resume, again, the other agent, switch, history, project, quit', () => {
    expect(names(nextMenuChoices({ agent: claude, others: [codex], canResume: true, hasHistory: true }))).toEqual([
      'Resume this Claude Code session',
      'Run Claude Code again',
      'Run this project in Codex CLI now',
      'Switch agent',
      'Show history (last 10 sessions)',
      'Change project',
      'Quit',
    ]);
    const it = items(nextMenuChoices({ agent: claude, others: [codex], canResume: true, hasHistory: true }));
    expect(it.map((x) => x.value)).toEqual(['resume', 'again', 'other:codex', 'switch', 'history', 'project', 'quit']);
  });
  it('drops resume and the other agent when unavailable', () => {
    const xs = nextMenuChoices({ agent: codex, others: [missing], canResume: false, hasHistory: false });
    expect(names(xs)).toEqual(['Run Codex CLI again', 'Switch agent', 'Change project', 'Quit']);
  });
});

describe('pruneRecent', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  it('removes entries that no longer exist and writes the file', () => {
    const d = mkdtempSync(join(tmpdir(), 'sc-prune-'));
    dirs.push(d);
    const file = join(d, 'projects.json');
    writeFileSync(file, JSON.stringify(['/a', '/gone', '/b']));
    expect(pruneRecent(file, ['/a', '/gone', '/b'], (p) => p !== '/gone')).toEqual(['/a', '/b']);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(['/a', '/b']);
  });
});

describe('agentMenuChoices resume rows (review fix)', () => {
  it('offers "Resume last <agent> session" for agents with a resumable last session', () => {
    const { items: xs } = agentMenuChoices({ states: [claude, codex], unpriced: [], hasHistory: true, ascii: false, resumable: ['claude'] });
    const n = names(xs);
    expect(n.indexOf('Resume last Claude Code session')).toBe(3); // after the two agents and the separator
    expect(items(xs).find((x) => x.value === 'resume:claude')).toBeTruthy();
    expect(n).not.toContain('Resume last Codex CLI session');
  });
});

describe('busy warning', () => {
  const T0 = Date.parse('2026-11-08T10:00:00Z');
  it('names each running agent, how it was seen, and how long ago; then the one-line reason', async () => {
    const { busyWarning, busyMenuChoices } = await import('../../src/hub/menus.js');
    const text = strip(busyWarning([
      { agent: 'claude', pid: 1489, sinceMs: T0 - 2 * 3_600_000 - 10 * 60_000, source: 'claude' },
      { agent: 'codex', pid: 500, sinceMs: T0 - 90_000, source: 'hub' },
      { agent: 'codex', pid: null, sinceMs: T0 - 40_000, source: 'codex' },
    ], { nowMs: T0, ascii: true }));
    const lines = text.split('\n');
    expect(lines[0]).toBe(' ! Claude Code is already running in this folder (pid 1489, started 2h 10m ago)');
    expect(lines[1]).toBe(' ! Codex CLI is running here from another supercoder (pid 500, started 1m 30s ago)');
    expect(lines[2]).toBe(' ! Codex CLI wrote to its log for this folder 40s ago, so it is probably still running');
    expect(lines[3]).toBe(' Two agents editing the same files at once can corrupt each other\'s work.');
    expect(names(busyMenuChoices())).toEqual(['Back to the menu', 'Launch anyway']);
    expect(items(busyMenuChoices()).map((x) => x.value)).toEqual(['back', 'launch']);
  });
});
