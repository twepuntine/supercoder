import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { paths } from '../../src/config.js';
import { readLocalState, writeLocalState } from '../../src/local/state.js';

const dirs: string[] = [];
const file = () => {
  const d = mkdtempSync(join(tmpdir(), 'sc-local-'));
  dirs.push(d);
  return join(d, 'local.json');
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('local state', () => {
  it('round-trips the chosen model', () => {
    const p = file();
    writeLocalState(p, 'gpt-oss:20b', new Date('2026-11-26T10:00:00Z'));
    expect(readLocalState(p)).toEqual({ model: 'gpt-oss:20b', setUpAt: '2026-11-26T10:00:00.000Z' });
    writeLocalState(p, 'gpt-oss:20b', new Date('2026-11-26T10:00:00Z'), 32768);
    expect(readLocalState(p)).toEqual({ model: 'gpt-oss:20b', setUpAt: '2026-11-26T10:00:00.000Z', context: 32768 });
  });
  it('reads a missing file as not set up', () => {
    expect(readLocalState(file())).toBeNull();
  });
  it.each(['{', '[]', '{"model": ""}', '{"model": 5}', '', 'null'])('reads %j as not set up', (text) => {
    const p = file();
    writeFileSync(p, text);
    expect(readLocalState(p)).toBeNull();
  });
  it('lives in the config directory', () => {
    expect(paths().local.endsWith('local.json')).toBe(true);
  });
});
