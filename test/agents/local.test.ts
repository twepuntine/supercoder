import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOCAL_LAUNCH_FLAGS, localAdapter, validateLocalArgs } from '../../src/agents/local.js';
import type { Exec } from '../../src/agents/types.js';
import { localCodexHome } from '../../src/config.js';

const saved = { ...process.env };
let cfg: string;
beforeEach(() => {
  cfg = mkdtempSync(join(tmpdir(), 'sc-localagent-'));
  process.env.SUPERCODER_CONFIG_DIR = cfg;
  delete process.env.SUPERCODER_LOCAL_CODEX_HOME;
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(cfg, { recursive: true, force: true });
});

const setUp = (model: string) => writeFileSync(join(cfg, 'local.json'), JSON.stringify({ model, setUpAt: '2026-11-26T00:00:00.000Z' }));
const execWith = (codex: boolean): Exec => async (cmd, args) => {
  if (cmd === 'which') return codex && args[0] === 'codex' ? { code: 0, stdout: '/x/codex\n', stderr: '' } : { code: 1, stdout: '', stderr: '' };
  if (cmd === 'codex') return { code: 0, stdout: 'codex-cli 0.167.0\n', stderr: '' };
  return { code: 127, stdout: '', stderr: '' };
};
const fixtureLines = readFileSync('test/fixtures/codex-local.jsonl', 'utf8').split('\n').filter(Boolean);
const withCwd = (line: string, cwd: string) => {
  const o = JSON.parse(line) as { payload: { cwd: string } };
  o.payload.cwd = cwd;
  return JSON.stringify(o);
};

describe('localAdapter', () => {
  it('is the third agent', () => {
    expect(localAdapter.id).toBe('local');
    expect(localAdapter.displayName).toBe('Local model');
  });

  it('launches Codex against the derived tag, on Ollama, in its own Codex home', () => {
    setUp('gpt-oss:20b');
    const spec = localAdapter.launch('/p', ['resume', 'abc']);
    expect(spec.cmd).toBe('codex');
    expect(spec.args).toEqual(['--oss', '--local-provider', 'ollama', '-m', 'supercoder-gpt-oss-20b:latest', '-c', 'model_provider=ollama', '-c', 'model_context_window=65536', ...LOCAL_LAUNCH_FLAGS, 'resume', 'abc']);
    expect(spec.env).toEqual({ CODEX_HOME: join(cfg, 'codex-local'), CODEX_OSS_BASE_URL: 'http://127.0.0.1:11434/v1', CODEX_OSS_PORT: '11434' });
    expect(spec.logDir).toBe(join(cfg, 'codex-local', 'sessions'));
    expect(spec.recursive).toBe(true);
  });

  it('tells Codex the context the model was set up with', () => {
    writeFileSync(join(cfg, 'local.json'), JSON.stringify({ model: 'gpt-oss:20b', setUpAt: '', context: 32768 }));
    expect(localAdapter.launch('/p').args).toContain('model_context_window=32768');
  });

  it('switches off analytics, feedback uploads and the update check', () => {
    expect(LOCAL_LAUNCH_FLAGS).toEqual(['-c', 'analytics.enabled=false', '-c', 'feedback.enabled=false', '-c', 'check_for_update_on_startup=false']);
  });

  it('keeps its Codex home apart from the user\'s', () => {
    expect(localCodexHome()).toBe(join(cfg, 'codex-local'));
    process.env.SUPERCODER_LOCAL_CODEX_HOME = '/elsewhere';
    expect(localCodexHome()).toBe('/elsewhere');
  });

  it('is ready once setup recorded a catalog model and Codex exists', async () => {
    setUp('gpt-oss:20b');
    expect(await localAdapter.detect(execWith(true))).toEqual({ installed: true, version: 'gpt-oss:20b' });
  });
  it('is not set up without the state file', async () => {
    expect(await localAdapter.detect(execWith(true))).toEqual({ installed: false });
  });
  it('is not set up when the state file is corrupt', async () => {
    writeFileSync(join(cfg, 'local.json'), '{');
    expect(await localAdapter.detect(execWith(true))).toEqual({ installed: false });
  });
  it('is not set up when the recorded model left the catalog', async () => {
    setUp('not-in-catalog');
    expect(await localAdapter.detect(execWith(true))).toEqual({ installed: false });
  });
  it('is not set up when Codex is missing', async () => {
    setUp('gpt-oss:20b');
    expect(await localAdapter.detect(execWith(false))).toEqual({ installed: false });
  });
  it('never needs a login', async () => {
    expect(await localAdapter.loginStatus(execWith(true))).toBe('logged-in');
  });

  it('accepts rollouts for its project only', () => {
    setUp('gpt-oss:20b');
    const accept = localAdapter.launch('/Users/me/Projects/app').accept;
    expect(accept('f', withCwd(fixtureLines[0]!, '/Users/me/Projects/app'))).toBe(true);
    expect(accept('f', withCwd(fixtureLines[0]!, '/Users/me/Projects/other'))).toBe(false);
    expect(accept('f', 'not json')).toBe(false);
  });

  it('parses a real local rollout: model, usage and context window', () => {
    const ctx = localAdapter.newContext('f', '/Users/me/Projects/app');
    const events = fixtureLines.flatMap((l) => localAdapter.parseLine(l, ctx));
    expect(events.some((e) => e.model === 'supercoder-gpt-oss-20b:latest')).toBe(true);
    expect(events.some((e) => e.usage && e.usage.input + e.usage.output > 0)).toBe(true);
    expect(events.some((e) => (e.contextWindow ?? 0) > 0)).toBe(true);
  });

  it('resumes by session id', () => {
    expect(localAdapter.resumeArgs('f', fixtureLines[0]!)).toEqual(['resume', '01a21699-7c9c-78b1-936d-3da25a5c2f6b']);
  });
});

describe('validateLocalArgs', () => {
  it('lets ordinary arguments through', () => {
    expect(validateLocalArgs([])).toBeNull();
    expect(validateLocalArgs(['--sandbox', 'read-only'])).toBeNull();
    expect(validateLocalArgs(['-c', 'analytics.enabled=true'])).toBeNull();
    expect(validateLocalArgs(['resume', 'abc'])).toBeNull();
  });
  it.each([
    [['-m', 'gpt-5'], '-m'],
    [['--model', 'gpt-5'], '--model'],
    [['--model=gpt-5'], '--model'],
    [['--oss'], '--oss'],
    [['--local-provider', 'lmstudio'], '--local-provider'],
    [['-p', 'work'], '-p'],
    [['--profile', 'work'], '--profile'],
    [['-c', 'model="gpt-5"'], 'model'],
    [['-c', 'model_provider=openai'], 'model_provider'],
    [['-c', 'oss_provider=lmstudio'], 'oss_provider'],
    [['--config', 'model_providers.x.base_url="https://example.com"'], 'model_providers'],
    [['--config=model_provider=openai'], 'model_provider'],
    [['--sandbox', 'read-only', '-m', 'gpt-oss:120b-cloud'], '-m'],
    [['-mgpt-5'], '-m'],
    [['-m=gpt-5'], '-m'],
    [['-pwork'], '-p'],
    [['-cmodel_provider=openai'], 'model_provider'],
    [['-c=model="gpt-5"'], 'model'],
    [['-c', 'profile=work'], 'profile'],
    [['--config', ' model_provider = "openai"'], 'model_provider'],
  ])('refuses %j', (args, named) => {
    const msg = validateLocalArgs(args as string[]);
    expect(msg).not.toBeNull();
    expect(msg).toContain(named as string);
  });
});
