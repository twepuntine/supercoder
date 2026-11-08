import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { codexAdapter } from '../../src/agents/codex.js';
import { Aggregator } from '../../src/metrics/aggregate.js';
import type { SessionMetrics } from '../../src/metrics/types.js';

const load = (name: string) =>
  readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8').split('\n').filter((l) => l.trim().length > 0);
const lines = load('codex.jsonl');
const legacy = load('codex-legacy.jsonl');

function run(ls: string[]): SessionMetrics {
  const agg = new Aggregator();
  const ctx = codexAdapter.newContext('rollout.jsonl', '/p');
  for (const line of ls) for (const ev of codexAdapter.parseLine(line, ctx)) agg.apply(ev);
  return agg.metrics();
}

const T1 = '01a1b897-1111-7111-8111-111111111111';
const T2 = '01a1b897-2222-7222-8222-222222222222';

describe('codexAdapter.parseLine', () => {
  it('sums per-response usage and subtracts cached input', () => {
    const m = run(lines);
    expect(m.turnCount).toBe(2);
    const t1 = m.turns[0];
    expect(t1.turnId).toBe(T1);
    // (1000−200)+(500−100) = 1200 uncached input; cacheRead 300; output 90
    expect(t1.usage).toEqual({ input: 1200, cacheRead: 300, cacheWrite: 0, output: 90, reasoning: 0 });
    expect(t1.startedAt).toBe('2026-11-07T10:00:01.100Z');
    expect(t1.completedAt).toBe('2026-11-07T10:00:06.000Z');
    expect(m.turns[1].turnId).toBe(T2);
    expect(m.turns[1].startedAt).toBe('2026-11-07T10:01:00.100Z');
    expect(m.turns[1].completedAt).toBeUndefined();
    expect(m.model).toBe('gpt-6-astra');
  });

  it('token_count is ignored when token_usage_record is present', () => {
    const m = run(lines);
    expect(m.totals.output).toBe(90);
  });

  it('legacy file falls back to token_count.last_token_usage', () => {
    const m = run(legacy);
    expect(m.turnCount).toBe(1);
    expect(m.turns[0].turnId).toBe('L1');
    expect(m.turns[0].usage).toEqual({ input: 700, cacheRead: 100, cacheWrite: 0, output: 30, reasoning: 5 });
    expect(m.lastLatencyMs).toBe(3000);
  });

  it('ignores response_item, world_state, compacted and malformed lines', () => {
    const ctx = codexAdapter.newContext('rollout.jsonl', '/p');
    expect(codexAdapter.parseLine(lines[3], ctx)).toEqual([]); // response_item
    expect(codexAdapter.parseLine(lines[6], ctx)).toEqual([]); // world_state
    expect(codexAdapter.parseLine(lines[10], ctx)).toEqual([]); // compacted
    expect(codexAdapter.parseLine('{"type":"event_msg","payl', ctx)).toEqual([]);
    expect(codexAdapter.parseLine('', ctx)).toEqual([]);
  });

  it('session_meta yields no turn events', () => {
    const ctx = codexAdapter.newContext('rollout.jsonl', '/p');
    expect(codexAdapter.parseLine(lines[0], ctx)).toEqual([]);
  });
});

describe('codexAdapter.sessionCwd', () => {
  it('reads cwd from session_meta', () => {
    expect(codexAdapter.sessionCwd(lines[0])).toBe('/p');
  });
  it('returns null for any other line', () => {
    expect(codexAdapter.sessionCwd(lines[1])).toBeNull(); // turn_context also has cwd, but only session_meta identifies the file
    expect(codexAdapter.sessionCwd('garbage')).toBeNull();
  });
});

describe('codex adapter v2', () => {
  const L = (type: string, payload: Record<string, unknown>, ts = '2026-11-07T10:00:00.000Z') => JSON.stringify({ timestamp: ts, type, payload });
  const userMsg = (text: string) => L('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  const started = (turnId: string) => L('event_msg', { type: 'task_started', turn_id: turnId });

  it('the first non-tag user message after task_started becomes the turn prompt', () => {
    const m = run([started('T1'), userMsg('<environment_context>\n<cwd>/p</cwd>'), userMsg('Run the shell command'), userMsg('later text')]);
    expect(m.turns[0].prompt).toBe('Run the shell command');
  });

  it('a user message that arrives before task_started is kept and attached to the next turn', () => {
    const m = run([userMsg('<environment_context>'), userMsg('hello there'), started('T1')]);
    expect(m.turnCount).toBe(1);
    expect(m.turns[0].prompt).toBe('hello there');
  });

  it('the fixture\'s user message becomes T1\'s prompt and token_count supplies the context window', () => {
    const m = run(lines);
    expect(m.turns[0].prompt).toBe('x');
    expect(m.lastContextWindow).toBe(258_400);
  });

  it('sessionId and resumeArgs come from session_meta', () => {
    expect(codexAdapter.sessionId('r.jsonl', lines[0])).toBe('01a1b897-0357-73d0-8314-fe0f5890b20e');
    expect(codexAdapter.resumeArgs('r.jsonl', lines[0])).toEqual(['resume', '01a1b897-0357-73d0-8314-fe0f5890b20e']);
    expect(codexAdapter.sessionId('r.jsonl', lines[1])).toBeNull();
    expect(codexAdapter.resumeArgs('r.jsonl', 'garbage')).toBeNull();
  });

  it('launch appends extra args and exposes an install hint', () => {
    expect(codexAdapter.launch('/p', ['--full-auto']).args).toEqual(['--full-auto']);
    expect(codexAdapter.installHint).toBe('npm i -g @openai/codex');
  });
});
