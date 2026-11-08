import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { claudeAdapter } from '../../src/agents/claude.js';
import { codexAdapter } from '../../src/agents/codex.js';
import type { Exec } from '../../src/agents/types.js';

type Reply = { code?: number; stdout?: string; stderr?: string };
function stubExec(table: Record<string, Reply>): Exec {
  return async (cmd, args) => {
    const key = [cmd, ...args].join(' ');
    const r = table[key];
    if (!r) return { code: 127, stdout: '', stderr: `stub: no entry for ${key}` };
    return { code: r.code ?? 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

const saved = { ...process.env };
beforeEach(() => {
  process.env.SUPERCODER_CLAUDE_PROJECTS_DIR = '/tmp/cp';
  process.env.SUPERCODER_CODEX_SESSIONS_DIR = '/tmp/cs';
});
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

describe('claude adapter lifecycle', () => {
  it('detect parses the version and path', async () => {
    const exec = stubExec({
      'which claude': { stdout: '/Users/me/.local/bin/claude\n' },
      'claude --version': { stdout: '2.1.319 (Claude Code)\n' },
    });
    expect(await claudeAdapter.detect(exec)).toEqual({ installed: true, version: '2.1.319', path: '/Users/me/.local/bin/claude' });
  });
  it('missing binary → installed false, login unknown', async () => {
    const exec = stubExec({ 'which claude': { code: 1 } });
    expect(await claudeAdapter.detect(exec)).toEqual({ installed: false });
    expect(await claudeAdapter.loginStatus(exec)).toBe('unknown');
  });
  it('loginStatus reads the auth status JSON', async () => {
    expect(await claudeAdapter.loginStatus(stubExec({ 'claude auth status': { stdout: '{"loggedIn":true,"authMethod":"claude.ai"}\n' } }))).toBe('logged-in');
    expect(await claudeAdapter.loginStatus(stubExec({ 'claude auth status': { stdout: '{"loggedIn":false}\n' } }))).toBe('logged-out');
    expect(await claudeAdapter.loginStatus(stubExec({ 'claude auth status': { stdout: 'not json' } }))).toBe('unknown');
  });
  it('loginCommand and launch spec', () => {
    expect(claudeAdapter.loginCommand()).toEqual({ cmd: 'claude', args: ['auth', 'login'] });
    const spec = claudeAdapter.launch('/Users/me/Projects/My App');
    expect(spec.cmd).toBe('claude');
    expect(spec.args).toEqual([]);
    expect(spec.logDir).toBe(join('/tmp/cp', '-Users-me-Projects-My-App'));
    expect(spec.recursive).toBe(true);
    expect(spec.accept('any.jsonl', 'anything')).toBe(true);
  });
});

describe('codex adapter lifecycle', () => {
  it('detect parses "codex-cli 0.166.0"', async () => {
    const exec = stubExec({ 'which codex': { stdout: '/Users/me/.local/bin/codex\n' }, 'codex --version': { stdout: 'codex-cli 0.166.0\n' } });
    expect(await codexAdapter.detect(exec)).toEqual({ installed: true, version: '0.166.0', path: '/Users/me/.local/bin/codex' });
  });
  it('loginStatus reads the status text', async () => {
    expect(await codexAdapter.loginStatus(stubExec({ 'codex login status': { stdout: 'Logged in using ChatGPT\n' } }))).toBe('logged-in');
    expect(await codexAdapter.loginStatus(stubExec({ 'codex login status': { stdout: 'Not logged in\n', code: 1 } }))).toBe('logged-out');
    expect(await codexAdapter.loginStatus(stubExec({ 'codex login status': { stdout: '???' } }))).toBe('unknown');
    expect(await codexAdapter.loginStatus(stubExec({}))).toBe('unknown');
  });
  it('loginCommand and launch spec accept only this project\'s sessions', () => {
    expect(codexAdapter.loginCommand()).toEqual({ cmd: 'codex', args: ['login'] });
    const spec = codexAdapter.launch('/tmp/');
    expect(spec.cmd).toBe('codex');
    expect(spec.logDir).toBe('/tmp/cs');
    expect(spec.recursive).toBe(true);
    const meta = (cwd: string) => JSON.stringify({ type: 'session_meta', payload: { id: 'x', cwd } });
    expect(spec.accept('r.jsonl', meta('/tmp'))).toBe(true);
    expect(spec.accept('r.jsonl', meta('/tmp/'))).toBe(true);
    expect(spec.accept('r.jsonl', meta('/other'))).toBe(false);
    expect(spec.accept('r.jsonl', '{"type":"turn_context"}')).toBe(false);
  });
});
