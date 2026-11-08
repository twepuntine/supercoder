import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRecent, pushRecent } from '../../src/store/projects.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sc-proj-')); dirs.push(d); return d; };

describe('recent projects', () => {
  it('missing or invalid file → []', () => {
    const d = tmp();
    expect(loadRecent(join(d, 'nope.json'))).toEqual([]);
    writeFileSync(join(d, 'bad.json'), '{oops');
    expect(loadRecent(join(d, 'bad.json'))).toEqual([]);
  });

  it('pushRecent puts the newest first, dedupes by canonical path, caps at 10 and writes the file', () => {
    const d = tmp();
    const file = join(d, 'sub', 'projects.json'); // parent dir does not exist yet
    for (let i = 0; i < 12; i++) pushRecent(file, `/p/${i}`);
    expect(pushRecent(file, '/p/3/')).toEqual(['/p/3', '/p/11', '/p/10', '/p/9', '/p/8', '/p/7', '/p/6', '/p/5', '/p/4', '/p/2']);
    expect(loadRecent(file)).toEqual(JSON.parse(readFileSync(file, 'utf8')));
    expect(loadRecent(file).length).toBe(10);
  });
});
