import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadCatalog, loadCatalogInfo, parseCatalog } from '../../src/local/catalog.js';
import { CATALOG_URL, checkForModels, updateReport, updateResultLine } from '../../src/local/update.js';

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
const model = (tag: string, downloadGb = 10) => ({ tag, downloadGb, maxContext: 131072, runContext: 65536, minMemoryGb: { mac: 16, linux: 16 } });
const file = (asOf: string, tags: string[]) => JSON.stringify({ _asOf: asOf, models: tags.map((t, i) => model(t, 10 + i)) });
const current = parseCatalog(JSON.parse(file('2026-11-26', ['a:1', 'b:2'])))!;
const respond = (body: string, status = 200) => vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;

describe('parseCatalog', () => {
  it('rejects what is not a catalog or has no usable model', () => {
    expect(parseCatalog(null)).toBeNull();
    expect(parseCatalog({ models: [] })).toBeNull();
    expect(parseCatalog({ models: [{ tag: 'x' }] })).toBeNull();
  });
  it('drops tags that are not plain Ollama tags, cloud tags and repeats', () => {
    const c = parseCatalog({ models: [model('ok:1'), model('bad:1\nPARAMETER x'), model('--flag'), model('x:cloud'), model('ok:1')] })!;
    expect(c.models.map((m) => m.tag)).toEqual(['ok:1']);
    expect(c.asOf).toBe('');
  });
});

describe('loadCatalog with a downloaded list', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sc-cat-'));
  const write = (name: string, text: string) => {
    const p = join(dir, name);
    writeFileSync(p, text);
    return p;
  };
  it('uses the shipped list when nothing was downloaded or the download is unreadable', () => {
    expect(loadCatalogInfo(join(dir, 'missing.json')).source).toBe('bundled');
    expect(loadCatalog(write('bad.json', '{nope')).map((m) => m.tag)).toEqual(loadCatalog().map((m) => m.tag));
  });
  it('uses a downloaded list that is at least as recent as the shipped one', () => {
    const info = loadCatalogInfo(write('new.json', file('2099-01-01', ['new:1'])));
    expect(info).toMatchObject({ source: 'downloaded', asOf: '2099-01-01' });
    expect(info.models.map((m) => m.tag)).toEqual(['new:1']);
  });
  it('ignores a downloaded list older than the shipped one', () => {
    expect(loadCatalogInfo(write('old.json', file('2020-01-01', ['old:1']))).source).toBe('bundled');
  });
});

describe('checkForModels', () => {
  it('saves a newer list and reports what changed', async () => {
    const save = vi.fn();
    const body = file('2026-12-20', ['b:2', 'c:3']);
    const f = respond(body);
    expect(await checkForModels({ fetch: f, current, save })).toEqual({ status: 'updated', asOf: '2026-12-20', added: ['c:3'], removed: ['a:1'] });
    expect(save).toHaveBeenCalledWith(body);
    expect((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toBe(CATALOG_URL);
  });
  it('saves nothing when the list is the same or older', async () => {
    const save = vi.fn();
    expect(await checkForModels({ fetch: respond(file('2026-11-26', ['a:1', 'b:2'])), current, save })).toEqual({ status: 'current', asOf: '2026-11-26' });
    expect(await checkForModels({ fetch: respond(file('2026-01-01', ['z:9'])), current, save })).toEqual({ status: 'current', asOf: '2026-11-26' });
    expect(save).not.toHaveBeenCalled();
  });
  it('fails without saving on a bad status, a network error, junk or an oversized body', async () => {
    const save = vi.fn();
    const failed = async (f: typeof fetch) => (await checkForModels({ fetch: f, current, save })).status;
    expect(await failed(respond('', 404))).toBe('failed');
    expect(await failed(vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toBe('failed');
    expect(await failed(respond('<html>'))).toBe('failed');
    expect(await failed(respond(JSON.stringify({ models: [] })))).toBe('failed');
    expect(await failed(respond(file('2026-12-20', ['c:3']) + ' '.repeat(70_000)))).toBe('failed');
    expect(save).not.toHaveBeenCalled();
  });
  it('reports a list that could not be saved', async () => {
    const r = await checkForModels({ fetch: respond(file('2026-12-20', ['c:3'])), current, save: () => { throw new Error('disk full'); } });
    expect(r).toEqual({ status: 'failed', error: 'the list could not be saved (disk full)' });
  });
});

describe('updateResultLine', () => {
  it('names new models and where to pick them', () => {
    const s = strip(updateResultLine({ status: 'updated', asOf: '2026-12-20', added: ['c:3'], removed: [] }, null));
    expect(s).toContain('New local model (as of 2026-12-20): c:3');
  });
  it('warns when the model set up now was dropped', () => {
    const s = strip(updateResultLine({ status: 'updated', asOf: '2026-12-20', added: [], removed: ['a:1'] }, 'a:1'));
    expect(s).toContain('No longer offered: a:1');
    expect(s).toContain('a:1 is the model set up now');
  });
  it('says so when nothing changed or the check failed', () => {
    expect(strip(updateResultLine({ status: 'current', asOf: '2026-11-26' }, null))).toBe(' The local model list is up to date (as of 2026-11-26).');
    expect(strip(updateResultLine({ status: 'failed', error: 'the download timed out' }, null))).toBe(' Check for new local models failed: the download timed out');
  });
});

describe('updateReport', () => {
  const models = parseCatalog(JSON.parse(file('2026-12-20', ['b:2', 'c:3'])))!.models;
  it('says where it looked, what it found, and lists every model with the new and set-up ones marked', () => {
    const s = strip(updateReport({ status: 'updated', asOf: '2026-12-20', added: ['c:3'], removed: [] }, { models, setUp: 'b:2', platform: 'darwin' }));
    expect(s).toContain('Local models — checking for new ones');
    expect(s).toContain('github.com/twepuntine/supercoder');
    expect(s).toContain('New local model (as of 2026-12-20): c:3');
    expect(s).toContain('Models offered now');
    expect(s).toMatch(/c:3\s+11 GB download\s+needs 16 GB memory\s+new$/m);
    expect(s).toMatch(/b:2\s+10 GB download\s+needs 16 GB memory\s+set up now$/m);
  });
  it('keeps the list on screen when nothing changed, and says it was not changed on a failure', () => {
    const same = strip(updateReport({ status: 'current', asOf: '2026-12-20' }, { models, setUp: null, platform: 'linux' }));
    expect(same).toContain('up to date (as of 2026-12-20)');
    expect(same).toMatch(/b:2\s+10 GB download\s+needs 16 GB GPU memory$/m);
    const failed = strip(updateReport({ status: 'failed', error: 'the download timed out' }, { models, setUp: null, platform: 'linux' }));
    expect(failed).toContain('failed: the download timed out');
    expect(failed).toContain('Models offered (the list was not changed)');
  });
});
