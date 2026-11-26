import { afterEach, describe, expect, it } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeProjectsDir, codexSessionsDir, configDir, defaultConfig, loadConfig, paths } from '../src/config.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

describe('config paths', () => {
  it('honours SUPERCODER_CONFIG_DIR', () => {
    process.env.SUPERCODER_CONFIG_DIR = '/tmp/sc-test-cfg';
    expect(configDir()).toBe('/tmp/sc-test-cfg');
    expect(paths().index).toBe('/tmp/sc-test-cfg/index.json');
    expect(paths().projects).toBe('/tmp/sc-test-cfg/projects.json');
    expect(paths().pricing).toBe('/tmp/sc-test-cfg/pricing.json');
  });

  it('defaults under the home directory', () => {
    delete process.env.SUPERCODER_CONFIG_DIR;
    delete process.env.SUPERCODER_CLAUDE_PROJECTS_DIR;
    delete process.env.SUPERCODER_CODEX_SESSIONS_DIR;
    expect(configDir()).toBe(join(homedir(), '.config', 'supercoder'));
    expect(claudeProjectsDir()).toBe(join(homedir(), '.claude', 'projects'));
    expect(codexSessionsDir()).toBe(join(homedir(), '.codex', 'sessions'));
  });

  it('honours the agent log root overrides', () => {
    process.env.SUPERCODER_CLAUDE_PROJECTS_DIR = '/tmp/cp';
    process.env.SUPERCODER_CODEX_SESSIONS_DIR = '/tmp/cs';
    expect(claudeProjectsDir()).toBe('/tmp/cp');
    expect(codexSessionsDir()).toBe('/tmp/cs');
  });
});

describe('loadConfig', () => {
  const tmpDirs: string[] = [];
  afterEach(() => { for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const tmpFile = (content?: string) => {
    const d = mkdtempSync(join(tmpdir(), 'sc-cfg-'));
    tmpDirs.push(d);
    const p = join(d, 'config.json');
    if (content !== undefined) writeFileSync(p, content);
    return p;
  };

  it('paths() includes the config file', () => {
    process.env.SUPERCODER_CONFIG_DIR = '/tmp/sc-test-cfg';
    expect(paths().config).toBe('/tmp/sc-test-cfg/config.json');
  });

  it('missing file → defaults, no warning', () => {
    const { config, warning } = loadConfig(tmpFile());
    expect(warning).toBeNull();
    expect(config).toEqual({ ...defaultConfig(), defaultParent: join(homedir(), 'Projects') });
    expect(defaultConfig()).toEqual({
      defaultParent: '~/Projects', extraArgs: { claude: [], codex: [], local: [] }, budgetUsd: null, bell: true,
      longTurnSeconds: 30, barStyle: 'inverse', ascii: false, detectTimeoutMs: 5000,
    });
  });

  it('a partial file merges over the defaults and ~ is expanded', () => {
    const { config, warning } = loadConfig(tmpFile(JSON.stringify({ defaultParent: '~/Code', budgetUsd: 5, extraArgs: { claude: ['--model', 'opus'] }, barStyle: 'dim' })));
    expect(warning).toBeNull();
    expect(config.defaultParent).toBe(join(homedir(), 'Code'));
    expect(config.budgetUsd).toBe(5);
    expect(config.extraArgs).toEqual({ claude: ['--model', 'opus'], codex: [], local: [] });
    expect(config.barStyle).toBe('dim');
    expect(config.bell).toBe(true);
  });

  it('wrong types fall back per key and unknown keys are ignored', () => {
    const { config, warning } = loadConfig(tmpFile(JSON.stringify({ budgetUsd: 'five', bell: 'yes', barStyle: 'neon', longTurnSeconds: -3, extraArgs: { codex: 'nope' }, mystery: 1 })));
    expect(warning).toBeNull();
    expect(config.budgetUsd).toBeNull();
    expect(config.bell).toBe(true);
    expect(config.barStyle).toBe('inverse');
    expect(config.longTurnSeconds).toBe(30);
    expect(config.extraArgs.codex).toEqual([]);
    expect(loadConfig(tmpFile(JSON.stringify({ extraArgs: { local: ['--sandbox', 'read-only'] } }))).config.extraArgs.local).toEqual(['--sandbox', 'read-only']);
    expect('mystery' in config).toBe(false);
  });

  it('malformed JSON → defaults plus a warning naming the file', () => {
    const p = tmpFile('{not json');
    const { config, warning } = loadConfig(p);
    expect(config.bell).toBe(true);
    expect(warning).toContain(p);
  });
});

describe('busy-check paths', () => {
  it('paths() has a locks dir under the config dir and claudeSessionsDir() honours its override', async () => {
    const { claudeSessionsDir } = await import('../src/config.js');
    process.env.SUPERCODER_CONFIG_DIR = '/tmp/sc-test-cfg';
    expect(paths().locks).toBe('/tmp/sc-test-cfg/locks');
    process.env.SUPERCODER_CLAUDE_SESSIONS_DIR = '/tmp/cs';
    expect(claudeSessionsDir()).toBe('/tmp/cs');
    delete process.env.SUPERCODER_CLAUDE_SESSIONS_DIR;
    expect(claudeSessionsDir().endsWith('/.claude/sessions')).toBe(true);
    delete process.env.SUPERCODER_CONFIG_DIR;
  });
});
