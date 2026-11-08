import { afterEach, describe, expect, it } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeProjectsDir, codexSessionsDir, configDir, paths } from '../src/config.js';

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
