import { describe, expect, it } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { helpText, parseCli } from '../src/cliArgs.js';

const dirs = new Set(['/p', '/Users/me/app', join(homedir(), 'Projects', 'sc-e2e'), process.cwd()]);
const isDir = (p: string) => dirs.has(p);
const ok = (argv: string[]) => {
  const r = parseCli(argv, isDir);
  if (!r.ok) throw new Error(r.error);
  return r.args;
};
const bad = (argv: string[]) => {
  const r = parseCli(argv, isDir);
  if (r.ok) throw new Error('expected an error');
  return r.error;
};

describe('parseCli', () => {
  it('names all three agents when one is unknown', () => {
    const r = parseCli(['--agent', 'gemini'], () => false);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('use claude, codex or local');
  });
  it('no arguments → everything undecided', () => {
    expect(ok([])).toEqual({ dir: null, agent: null, agentArgs: [], history: false, json: false, export: null, help: false, version: false, ascii: false, checkLocal: false });
  });
  it('a directory positional, with ~ expansion', () => {
    expect(ok(['/p']).dir).toBe('/p');
    expect(ok(['~/Projects/sc-e2e']).dir).toBe(join(homedir(), 'Projects', 'sc-e2e'));
    expect(ok(['.']).dir).toBe(process.cwd());
  });
  it('agent and dir positionals in either order', () => {
    expect(ok(['codex'])).toMatchObject({ agent: 'codex', dir: null });
    expect(ok(['local'])).toMatchObject({ agent: 'local', dir: null });
    expect(ok(['--agent', 'local'])).toMatchObject({ agent: 'local' });
    expect(ok(['/p', 'codex'])).toMatchObject({ agent: 'codex', dir: '/p' });
    expect(ok(['claude', '/p'])).toMatchObject({ agent: 'claude', dir: '/p' });
    expect(ok(['--agent', 'claude', '/p'])).toMatchObject({ agent: 'claude', dir: '/p' });
  });
  it('everything after -- goes to the agent', () => {
    expect(ok(['/p', '--', '--model', 'opus', '--verbose'])).toMatchObject({ dir: '/p', agentArgs: ['--model', 'opus', '--verbose'] });
    expect(ok(['codex', '--', '-m', 'o3'])).toMatchObject({ agent: 'codex', agentArgs: ['-m', 'o3'] });
  });
  it('history, json, export, help, version, ascii', () => {
    expect(ok(['--history', '/p'])).toMatchObject({ history: true, dir: '/p' });
    expect(ok(['--history', '--json'])).toMatchObject({ history: true, json: true });
    expect(ok(['--export', 'csv', '/p'])).toMatchObject({ export: 'csv', dir: '/p' });
    expect(ok(['--export', 'json'])).toMatchObject({ export: 'json' });
    expect(ok(['--help'])).toMatchObject({ help: true });
    expect(ok(['-h'])).toMatchObject({ help: true });
    expect(ok(['--version'])).toMatchObject({ version: true });
    expect(ok(['-v'])).toMatchObject({ version: true });
    expect(ok(['--ascii'])).toMatchObject({ ascii: true });
  });
  it('errors name the problem', () => {
    expect(bad(['nonsense'])).toContain('unknown argument "nonsense"');
    expect(bad(['--agent', 'gemini'])).toContain('gemini');
    expect(bad(['--export', 'xml'])).toContain('xml');
    expect(bad(['--bogus'])).toContain('--bogus');
    expect(bad(['/p', '/Users/me/app'])).toContain('one directory');
  });
});

describe('--check-local', () => {
  it('is a flag of its own and combines with --json', () => {
    const r = parseCli(['--check-local'], () => false);
    expect(r.ok && r.args.checkLocal).toBe(true);
    const j = parseCli(['--check-local', '--json'], () => false);
    expect(j.ok && j.args.checkLocal && j.args.json).toBe(true);
  });
  it('is off by default', () => {
    const r = parseCli([], () => false);
    expect(r.ok && r.args.checkLocal).toBe(false);
  });
});

describe('help for the local model', () => {
  it('mentions the check, the third agent and the state file', () => {
    const h = helpText('0.3.0');
    expect(h).toContain('--check-local');
    expect(h).toContain('claude|codex|local');
    expect(h).toContain('local.json');
  });
});

describe('helpText', () => {
  it('names the command, the version and the main flags', () => {
    const h = helpText('0.2.0');
    expect(h).toContain('supercoder 0.2.0');
    expect(h).toContain('--history');
    expect(h).toContain('--export');
    expect(h).toContain('-- ');
  });
});
