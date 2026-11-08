import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dirCandidates, expandHome } from '../../src/hub/pathComplete.js';

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function fixture(): string {
  root = mkdtempSync(join(tmpdir(), 'sc-path-'));
  for (const d of ['Projects', 'Pictures', 'projects-old', '.hidden', 'Documents']) mkdirSync(join(root, d));
  mkdirSync(join(root, 'Projects', 'alpha'));
  mkdirSync(join(root, 'Projects', 'beta'));
  writeFileSync(join(root, 'Projects', 'notes.txt'), 'x');
  writeFileSync(join(root, 'README.md'), 'x');
  return root;
}

describe('expandHome', () => {
  it('expands ~ and ~/ against the given home', () => {
    expect(expandHome('~', '/home/me')).toBe('/home/me');
    expect(expandHome('~/Projects', '/home/me')).toBe('/home/me/Projects');
    expect(expandHome('/abs', '/home/me')).toBe('/abs');
    expect(expandHome('~other', '/home/me')).toBe('~other');
  });
});

describe('dirCandidates', () => {
  it('lists subdirectories matching the typed prefix, case-insensitively, with a trailing slash', () => {
    const r = fixture();
    expect(dirCandidates(join(r, 'p'))).toEqual([join(r, 'Pictures') + '/', join(r, 'Projects') + '/', join(r, 'projects-old') + '/']);
    expect(dirCandidates(join(r, 'Proj'))).toEqual([join(r, 'Projects') + '/', join(r, 'projects-old') + '/']);
  });

  it('a trailing slash lists the children of that directory, files excluded', () => {
    const r = fixture();
    expect(dirCandidates(join(r, 'Projects') + '/')).toEqual([join(r, 'Projects', 'alpha') + '/', join(r, 'Projects', 'beta') + '/']);
  });

  it('hides dot-directories unless the prefix starts with a dot', () => {
    const r = fixture();
    expect(dirCandidates(r + '/').some((c) => c.includes('.hidden'))).toBe(false);
    expect(dirCandidates(join(r, '.h'))).toEqual([join(r, '.hidden') + '/']);
  });

  it('expands ~ using the supplied home and returns [] for a missing parent', () => {
    const r = fixture();
    expect(dirCandidates('~/Pro', r)).toEqual([join(r, 'Projects') + '/', join(r, 'projects-old') + '/']);
    expect(dirCandidates(join(r, 'nope', 'x'))).toEqual([]);
    expect(dirCandidates('')).toEqual([]);
  });

  it('caps the list at 25 entries', () => {
    const r = fixture();
    for (let i = 0; i < 40; i++) mkdirSync(join(r, 'Documents', `d${String(i).padStart(2, '0')}`));
    expect(dirCandidates(join(r, 'Documents') + '/').length).toBe(25);
  });
});
