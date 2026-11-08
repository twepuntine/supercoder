import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomic } from '../../src/store/atomicWrite.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sc-atomic-')); dirs.push(d); return d; };

describe('writeFileAtomic', () => {
  it('creates the parent directory, writes the content, and leaves no temp file behind', () => {
    const d = tmp();
    const file = join(d, 'a', 'b', 'state.json');
    writeFileAtomic(file, '{"x":1}');
    expect(readFileSync(file, 'utf8')).toBe('{"x":1}');
    expect(readdirSync(join(d, 'a', 'b'))).toEqual(['state.json']);
  });
  it('replaces an existing file in one step', () => {
    const d = tmp();
    const file = join(d, 'state.json');
    writeFileSync(file, 'old');
    writeFileAtomic(file, 'new');
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(readdirSync(d)).toEqual(['state.json']);
  });
});
