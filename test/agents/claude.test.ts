import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { claudeAdapter, claudeSlug } from '../../src/agents/claude.js';
import { Aggregator } from '../../src/metrics/aggregate.js';
import type { SessionMetrics } from '../../src/metrics/types.js';

const fixtureLines = readFileSync(new URL('../fixtures/claude.jsonl', import.meta.url), 'utf8')
  .split('\n')
  .filter((l) => l.trim().length > 0);

function run(lines: string[]): SessionMetrics {
  const agg = new Aggregator();
  const ctx = claudeAdapter.newContext('f.jsonl', '/p');
  for (const line of lines) for (const ev of claudeAdapter.parseLine(line, ctx)) agg.apply(ev);
  return agg.metrics();
}

describe('claudeSlug', () => {
  it('matches what Claude Code writes for a path with spaces', () => {
    expect(claudeSlug('/Users/augustineboateng/Projects/Claude Projects/supercoder'))
      .toBe('-Users-augustineboateng-Projects-Claude-Projects-supercoder');
  });
  it('replaces every non-alphanumeric character', () => {
    expect(claudeSlug('/a.b/c_d/e-f')).toBe('-a-b-c-d-e-f');
  });
});

describe('claudeAdapter.parseLine', () => {
  it('one human prompt with tool calls is one turn', () => {
    const m = run(fixtureLines);
    expect(m.turnCount).toBe(2);
    const [t1, t2] = m.turns;
    expect(t1.turnId).toBe('11795e49-66b0-441a-90bb-a460e8b61795');
    expect(t1.startedAt).toBe('2026-11-07T15:25:32.938Z');
    expect(t1.completedAt).toBe('2026-11-07T15:25:43.129Z');
    expect(t1.usage).toEqual({ input: 4, cacheRead: 88685, cacheWrite: 33232, output: 457, reasoning: 257 });
    expect(t2.turnId).toBe('84af807c-8e29-424b-85d3-fe8ab2d52589');
    expect(t2.startedAt).toBe('2026-11-08T00:03:10.574Z');
    expect(t2.completedAt).toBe('2026-11-08T00:03:19.209Z');
    expect(t2.usage.output).toBe(1041);
    expect(m.model).toBe('claude-fable-5-1');
  });

  it('duplicate requestId lines do not double count', () => {
    // lines 2 and 3 of the fixture share requestId R1 (output 200)
    const m = run(fixtureLines.slice(0, 3));
    expect(m.turnCount).toBe(1);
    expect(m.turns[0].usage.output).toBe(200);
  });

  it('a tool_result user line does not open a new turn', () => {
    const m = run(fixtureLines.slice(0, 5));
    expect(m.turnCount).toBe(1);
  });

  it('ignores non-message line types and malformed JSON', () => {
    const ctx = claudeAdapter.newContext('f.jsonl', '/p');
    expect(claudeAdapter.parseLine('{"type":"attachment"}', ctx)).toEqual([]);
    expect(claudeAdapter.parseLine('{"type":"system","timestamp":"x"}', ctx)).toEqual([]);
    expect(claudeAdapter.parseLine('{"type":"assistant","mess', ctx)).toEqual([]);
    expect(claudeAdapter.parseLine('', ctx)).toEqual([]);
    expect(claudeAdapter.parseLine('null', ctx)).toEqual([]);
  });

  it('an assistant line before any user line is attributed to its own requestId', () => {
    const m = run([fixtureLines[1]]);
    expect(m.turnCount).toBe(1);
    expect(m.turns[0].turnId).toBe('req_011CgooPbKjajLuTujeL6V93');
    expect(m.turns[0].usage.output).toBe(200);
  });

  const userLine = (over: Record<string, unknown>) =>
    JSON.stringify({ type: 'user', uuid: 'u-' + Math.random().toString(36).slice(2), promptId: 'p-' + Math.random().toString(36).slice(2), timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'user', content: 'hi' }, ...over });
  const assistantLine = (requestId: string, output: number) =>
    JSON.stringify({ type: 'assistant', requestId, timestamp: '2026-01-01T00:00:05.000Z', message: { model: 'm', usage: { input_tokens: 1, output_tokens: output } } });

  it('meta lines and slash-command records are not human prompts', () => {
    const m = run([
      userLine({ isMeta: true }),
      userLine({ message: { role: 'user', content: '<command-name>/plan</command-name>\n<command-message>plan</command-message>' } }),
      userLine({ message: { role: 'user', content: '<local-command-stdout>ok</local-command-stdout>' } }),
      userLine({ message: { role: 'user', content: '<local-command-caveat>x</local-command-caveat>\n<command-name>/plan</command-name>' } }),
    ]);
    expect(m.turnCount).toBe(0);
  });

  it('a task notification does not open a turn; the reply it provokes folds into the current one', () => {
    const m = run([
      userLine({ promptId: 'p-human' }),
      assistantLine('r1', 10),
      userLine({ promptId: 'p-notif', message: { role: 'user', content: '<task-notification>\n<task-id>abc</task-id>\n</task-notification>' } }),
      assistantLine('r2', 5),
    ]);
    expect(m.turnCount).toBe(1);
    expect(m.turns[0].turnId).toBe('p-human');
    expect(m.turns[0].usage.output).toBe(15);
  });

  it('a sidechain (subagent) user line does not open a turn', () => {
    const m = run([userLine({ promptId: 'p-human' }), userLine({ isSidechain: true, promptId: 'p-side' }), assistantLine('r1', 3)]);
    expect(m.turnCount).toBe(1);
    expect(m.turns[0].usage.output).toBe(3);
  });

  it('falls back to the user uuid when promptId is missing', () => {
    const line = JSON.stringify({ type: 'user', uuid: 'u-1', timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'user', content: 'hi' } });
    const m = run([line]);
    expect(m.turns[0].turnId).toBe('u-1');
    expect(m.turns[0].startedAt).toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('claudeAdapter.sessionCwd', () => {
  it('reads cwd from a user or assistant line', () => {
    expect(claudeAdapter.sessionCwd(fixtureLines[0])).toBe('/Users/augustineboateng/Projects/Claude Projects/supercoder');
    expect(claudeAdapter.sessionCwd(fixtureLines[1])).toBe('/Users/augustineboateng/Projects/Claude Projects/supercoder');
  });
  it('returns null for other lines', () => {
    expect(claudeAdapter.sessionCwd('{"type":"summary"}')).toBeNull();
    expect(claudeAdapter.sessionCwd('garbage')).toBeNull();
  });
});
