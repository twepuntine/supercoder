import { describe, expect, it } from 'vitest';
import { toCsv } from '../../src/store/export.js';
import type { SessionRecord } from '../../src/store/index.js';

const rec = (over: Partial<SessionRecord>): SessionRecord => ({
  agent: 'claude',
  model: 'claude-fable-5-1',
  projectDir: '/p',
  file: '/x/s1.jsonl',
  startedAt: '2026-11-07T19:34:00.000Z',
  endedAt: '2026-11-07T19:34:30.000Z',
  turnCount: 1,
  totals: { input: 34, cacheRead: 86977, cacheWrite: 28221, output: 110, reasoning: 45 },
  avgLatencyMs: 6700,
  avgTokPerSec: 17,
  viaHub: true,
  isSubagent: false,
  sessionId: 's1',
  firstPrompt: 'Run the shell command, then say "done"',
  estCostUsd: 0.3312,
  costPartial: false,
  turnsWithTime: 1,
  sumTurnMs: 6700,
  ...over,
});

describe('toCsv', () => {
  it('writes the spec header and one row per record with RFC-4180 quoting', () => {
    const csv = toCsv([rec({}), rec({ agent: 'codex', model: 'gpt-6-astra', estCostUsd: null, firstPrompt: null, sessionId: null })]);
    const lines = csv.trimEnd().split('\n');
    expect(lines[0]).toBe('agent,model,startedAt,endedAt,turns,input,cacheRead,cacheWrite,output,reasoning,estCostUsd,avgTurnMs,file,firstPrompt');
    expect(lines[1]).toBe('claude,claude-fable-5-1,2026-11-07T19:34:00.000Z,2026-11-07T19:34:30.000Z,1,34,86977,28221,110,45,0.3312,6700,/x/s1.jsonl,"Run the shell command, then say ""done"""');
    expect(lines[2]).toBe('codex,gpt-6-astra,2026-11-07T19:34:00.000Z,2026-11-07T19:34:30.000Z,1,34,86977,28221,110,45,,6700,/x/s1.jsonl,');
    expect(lines.length).toBe(3);
  });
  it('an empty list is just the header', () => {
    expect(toCsv([]).trimEnd().split('\n').length).toBe(1);
  });
});
