import chalk from 'chalk';
import { describe, expect, it } from 'vitest';
import type { AgentState } from '../../src/hub/agentPicker.js';
import { agentChips, agoShort, banner, bannerFrames, homeStrip, tildePath } from '../../src/hub/theme.js';

// eslint-disable-next-line no-control-regex
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

describe('banner', () => {
  it('draws the wordmark in two rows of block letters', () => {
    const rows = strip(banner({ cols: 80, ascii: false })!).split('\n');
    expect(rows).toEqual([' █▀ █ █ █▀█ █▀▀ █▀█ █▀▀ █▀█ █▀▄ █▀▀ █▀█', ' ▄█ █▄█ █▀▀ ██▄ █▀▄ █▄▄ █▄█ █▄▀ ██▄ █▀▄']);
  });
  it.skipIf(chalk.level === 0)('is coloured', () => {
    expect(banner({ cols: 80, ascii: false })).not.toBe(strip(banner({ cols: 80, ascii: false })!));
  });
  it('steps aside on a narrow terminal or in ASCII mode', () => {
    expect(banner({ cols: 38, ascii: false })).toBeNull();
    expect(banner({ cols: 80, ascii: true })).toBeNull();
  });
  it('reveals in a few frames that end on the finished wordmark', () => {
    const frames = bannerFrames({ cols: 80, ascii: false });
    expect(frames.length).toBeGreaterThanOrEqual(3);
    expect(frames.length).toBeLessThanOrEqual(8);
    expect(frames.at(-1)).toBe(banner({ cols: 80, ascii: false }));
    for (const f of frames) expect(strip(f).split('\n').map((r) => r.length)).toEqual([39, 39]);
    expect(bannerFrames({ cols: 20, ascii: false })).toEqual([]);
  });
});

describe('tildePath', () => {
  it('shortens the home directory to ~', () => {
    expect(tildePath('/Users/me/Projects/app', '/Users/me')).toBe('~/Projects/app');
    expect(tildePath('/Users/me', '/Users/me')).toBe('~');
  });
  it('leaves other paths alone', () => {
    expect(tildePath('/Users/meow/app', '/Users/me')).toBe('/Users/meow/app');
    expect(tildePath('/opt/app', '/Users/me')).toBe('/opt/app');
  });
});

describe('agoShort', () => {
  it.each([
    [20_000, 'just now'],
    [5 * 60_000, '5m ago'],
    [2 * 3_600_000 + 10 * 60_000, '2h ago'],
    [3 * 86_400_000, '3d ago'],
    [-5000, 'just now'],
  ])('%d ms → %s', (ms, text) => expect(agoShort(ms)).toBe(text));
});

describe('homeStrip', () => {
  it('says where you left off and what today and the week cost', () => {
    const text = strip(
      homeStrip({ last: { project: 'supercoder', agent: 'claude', model: 'Fable 5.1', agoMs: 2 * 3_600_000 }, todaySessions: 3, today: '~$4.20', week: '~$78.98', ascii: false }),
    );
    expect(text.split('\n')).toEqual([' last session   supercoder · claude · Fable 5.1 · 2h ago', ' today          3 sessions · ~$4.20   7 days ~$78.98']);
  });
  it('counts one session in the singular and copes without a model name', () => {
    const text = strip(homeStrip({ last: { project: 'app', agent: 'local', model: null, agoMs: 60_000 }, todaySessions: 1, today: '~$0.00', week: '~$0.00', ascii: false }));
    expect(text).toContain(' last session   app · local · 1m ago');
    expect(text).toContain('1 session · ~$0.00');
  });
  it('invites a first session when there is no history', () => {
    expect(strip(homeStrip({ last: null, todaySessions: 0, today: '~$0.00', week: '~$0.00', ascii: false }))).toBe(' no sessions yet — pick a project to start one');
  });
  it('stays ASCII when asked', () => {
    const text = strip(homeStrip({ last: { project: 'app', agent: 'codex', model: 'GPT', agoMs: 0 }, todaySessions: 2, today: '~$1.00', week: '~$2.00', ascii: true }));
    expect(text).toMatch(/^[\x20-\x7e\n]*$/);
  });
});

describe('agentChips', () => {
  const st = (id: AgentState['id'], displayName: string, detect: AgentState['detect'], login: AgentState['login']): AgentState => ({ id, displayName, detect, login });
  it('shows each agent with its state on one line', () => {
    const line = strip(
      agentChips(
        [
          st('claude', 'Claude Code', { installed: true, version: '2.1.332' }, 'logged-in'),
          st('codex', 'Codex CLI', { installed: true, version: '0.167.0' }, 'logged-out'),
          st('local', 'Local model', { installed: false }, 'unknown'),
        ],
        false,
      ),
    );
    expect(line).toBe(' ● Claude Code 2.1.332   ○ Codex CLI not logged in   ○ Local model not set up');
  });
  it('marks a missing agent and a ready local model', () => {
    const line = strip(agentChips([st('codex', 'Codex CLI', { installed: false }, 'unknown'), st('local', 'Local model', { installed: true, version: 'gpt-oss:20b' }, 'logged-in')], false));
    expect(line).toBe(' ✗ Codex CLI not installed   ● Local model gpt-oss:20b');
  });
});
