import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { followDir, readFirstLine, type FollowEvent, type Follower } from '../../src/metrics/tailer.js';

const dirs: string[] = [];
const followers: Follower[] = [];
afterEach(() => {
  for (const f of followers.splice(0)) f.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sc-tail-'));
  dirs.push(d);
  return d;
}

function start(dir: string, opts: Partial<Parameters<typeof followDir>[1]> = {}) {
  const events: FollowEvent[] = [];
  const f = followDir(dir, { recursive: true, accept: () => true, pollMs: 50, ...opts }, (ev) => events.push(ev));
  followers.push(f);
  return { events, follower: f };
}

const until = (fn: () => boolean) => vi.waitFor(() => expect(fn()).toBe(true), { timeout: 3000, interval: 25 });

describe('followDir', () => {
  it('reports lines appended to a file that existed before start, not its earlier content', async () => {
    const dir = tmp();
    const file = join(dir, 'a.jsonl');
    writeFileSync(file, '{"n":0}\n');
    const { events } = start(dir);
    await new Promise((r) => setTimeout(r, 120));
    appendFileSync(file, '{"n":1}\n{"n":2}\n');
    await until(() => events.length === 2);
    expect(events.map((e) => e.line)).toEqual(['{"n":1}', '{"n":2}']);
    expect(events[0].file).toBe(file);
  });

  it('reports a file created after start, from its first line', async () => {
    const dir = tmp();
    const { events } = start(dir);
    await new Promise((r) => setTimeout(r, 120));
    writeFileSync(join(dir, 'new.jsonl'), '{"n":1}\n{"n":2}\n');
    await until(() => events.length === 2);
    expect(events.map((e) => e.line)).toEqual(['{"n":1}', '{"n":2}']);
  });

  it('buffers a partial trailing line until the newline arrives', async () => {
    const dir = tmp();
    const file = join(dir, 'p.jsonl');
    const { events } = start(dir);
    await new Promise((r) => setTimeout(r, 120));
    writeFileSync(file, '{"n":1}\n{"n":');
    await until(() => events.length === 1);
    await new Promise((r) => setTimeout(r, 150));
    expect(events.length).toBe(1);
    appendFileSync(file, '2}\n');
    await until(() => events.length === 2);
    expect(events[1].line).toBe('{"n":2}');
  });

  it('never reads a file accept() rejected, and calls accept once per file', async () => {
    const dir = tmp();
    const accept = vi.fn((_file: string, first: string) => first.includes('"keep"'));
    const { events } = start(dir, { accept });
    await new Promise((r) => setTimeout(r, 120));
    writeFileSync(join(dir, 'keep.jsonl'), '{"keep":1}\n{"n":2}\n');
    writeFileSync(join(dir, 'drop.jsonl'), '{"drop":1}\n{"n":2}\n');
    await until(() => events.length === 2);
    appendFileSync(join(dir, 'drop.jsonl'), '{"n":3}\n');
    appendFileSync(join(dir, 'keep.jsonl'), '{"n":3}\n');
    await until(() => events.length === 3);
    expect(events.every((e) => e.file.endsWith('keep.jsonl'))).toBe(true);
    expect(accept).toHaveBeenCalledTimes(2);
  });

  it('ignores files that are not .jsonl', async () => {
    const dir = tmp();
    const { events } = start(dir);
    await new Promise((r) => setTimeout(r, 120));
    writeFileSync(join(dir, 'notes.txt'), 'hello\n');
    writeFileSync(join(dir, 'a.jsonl'), '{"n":1}\n');
    await until(() => events.length === 1);
    expect(events[0].file.endsWith('a.jsonl')).toBe(true);
  });

  it('notices a file inside a directory created after start when recursive', async () => {
    const dir = tmp();
    const { events } = start(dir);
    await new Promise((r) => setTimeout(r, 120));
    const sub = join(dir, '2026', '11', '08');
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, 'rollout.jsonl'), '{"n":1}\n');
    await until(() => events.length === 1);
    expect(events[0].file).toBe(join(sub, 'rollout.jsonl'));
  });

  it('waits for a directory that does not exist yet', async () => {
    const dir = join(tmp(), 'later');
    const { events } = start(dir);
    await new Promise((r) => setTimeout(r, 120));
    mkdirSync(dir);
    writeFileSync(join(dir, 'a.jsonl'), '{"n":1}\n');
    await until(() => events.length === 1);
  });

  it('close() stops delivery', async () => {
    const dir = tmp();
    const { events, follower } = start(dir);
    await new Promise((r) => setTimeout(r, 120));
    follower.close();
    writeFileSync(join(dir, 'a.jsonl'), '{"n":1}\n');
    await new Promise((r) => setTimeout(r, 200));
    expect(events.length).toBe(0);
  });
});

describe('readFirstLine', () => {
  it('returns the first complete line from disk, or null when there is no newline yet', () => {
    const dir = tmp();
    const f = join(dir, 'a.jsonl');
    writeFileSync(f, '{"first":1}\n{"second":2}\n');
    expect(readFirstLine(f)).toBe('{"first":1}');
    writeFileSync(join(dir, 'partial.jsonl'), '{"no newline"');
    expect(readFirstLine(join(dir, 'partial.jsonl'))).toBeNull();
    expect(readFirstLine(join(dir, 'missing.jsonl'))).toBeNull();
  });
});
