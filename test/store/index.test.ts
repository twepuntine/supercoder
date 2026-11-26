import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeAdapter, claudeSlug } from '../../src/agents/claude.js';
import { codexAdapter } from '../../src/agents/codex.js';
import { localAdapter } from '../../src/agents/local.js';
import type { AgentAdapter } from '../../src/agents/types.js';
import { loadPricing } from '../../src/metrics/pricing.js';
import { SessionIndex } from '../../src/store/index.js';
import { projectKey } from '../../src/store/projectKey.js';

const fixtures = new URL('../fixtures/', import.meta.url);
const saved = { ...process.env };
let root: string;
let project: string;
let claudeRoot: string;
let codexRoot: string;
let cachePath: string;

/** The Claude fixture with every cwd field pointed at the temp project (the adapter checks it). */
function claudeWithCwd(cwd: string): string {
  return readFileSync(new URL('claude.jsonl', fixtures), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      const o = JSON.parse(l) as { cwd?: string };
      if ('cwd' in o) o.cwd = cwd;
      return JSON.stringify(o);
    })
    .join('\n') + '\n';
}

function spied(adapter: AgentAdapter): AgentAdapter & { parseLine: ReturnType<typeof vi.fn> } {
  const spy = vi.fn(adapter.parseLine.bind(adapter));
  return { ...adapter, parseLine: spy } as AgentAdapter & { parseLine: ReturnType<typeof vi.fn> };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sc-index-'));
  project = join(root, 'proj');
  mkdirSync(project);
  claudeRoot = join(root, 'claude-projects');
  codexRoot = join(root, 'codex-sessions');
  cachePath = join(root, 'cfg', 'index.json');
  process.env.SUPERCODER_CLAUDE_PROJECTS_DIR = claudeRoot;
  process.env.SUPERCODER_CODEX_SESSIONS_DIR = codexRoot;

  // Claude: one session file in the project's slug directory
  const slugDir = join(claudeRoot, claudeSlug(projectKey(project)));
  mkdirSync(slugDir, { recursive: true });
  writeFileSync(join(slugDir, 's1.jsonl'), claudeWithCwd(projectKey(project)));

  // Codex: one rollout for this project, one for another cwd
  const day = join(codexRoot, '2026', '11', '07');
  mkdirSync(day, { recursive: true });
  const withCwd = (cwd: string) =>
    readFileSync(new URL('codex.jsonl', fixtures), 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => {
        const o = JSON.parse(l) as { payload?: { cwd?: string } };
        if (o.payload && 'cwd' in o.payload) o.payload.cwd = cwd;
        return JSON.stringify(o);
      })
      .join('\n') + '\n';
  writeFileSync(join(day, 'rollout-a.jsonl'), withCwd(projectKey(project)));
  writeFileSync(join(day, 'rollout-b.jsonl'), withCwd('/somewhere/else'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

function make(adapters = [spied(claudeAdapter), spied(codexAdapter)]) {
  const idx = new SessionIndex({ cachePath, adapters, pricing: loadPricing() });
  return { idx, claude: adapters[0], codex: adapters[1] };
}

describe('SessionIndex', () => {
  it('first refresh parses every file; the second parses none', async () => {
    const { idx, claude, codex } = make();
    await idx.load();
    await idx.refresh(project);
    expect(claude.parseLine.mock.calls.length).toBeGreaterThan(0);
    expect(codex.parseLine.mock.calls.length).toBeGreaterThan(0);
    claude.parseLine.mockClear();
    codex.parseLine.mockClear();
    await idx.refresh(project);
    expect(claude.parseLine).not.toHaveBeenCalled();
    expect(codex.parseLine).not.toHaveBeenCalled();
  });

  it('a local-model session is its own agent, priced at zero, and never counted as Codex', async () => {
    const localHome = join(root, 'codex-local');
    process.env.SUPERCODER_LOCAL_CODEX_HOME = localHome;
    const day = join(localHome, 'sessions', '2026', '11', '26');
    mkdirSync(day, { recursive: true });
    const text = readFileSync(new URL('codex-local.jsonl', fixtures), 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => {
        const o = JSON.parse(l) as { payload?: { cwd?: string } };
        if (o.payload && 'cwd' in o.payload) o.payload.cwd = projectKey(project);
        return JSON.stringify(o);
      })
      .join('\n') + '\n';
    writeFileSync(join(day, 'rollout-local.jsonl'), text);
    const idx = new SessionIndex({ cachePath, adapters: [claudeAdapter, codexAdapter, localAdapter], pricing: loadPricing() });
    await idx.refresh(project);
    await idx.refresh(project);
    const recs = idx.forProject(project);
    expect(recs.map((r) => r.agent).sort()).toEqual(['claude', 'codex', 'local']);
    const l = recs.find((r) => r.agent === 'local')!;
    expect(l.model).toBe('supercoder-gpt-oss-20b:latest');
    expect(l.totals.input).toBeGreaterThan(0);
    expect(idx.unpricedModels(project)).not.toContain('supercoder-gpt-oss-20b:latest');
    const row = idx.totalsByAgent(project).find((r) => r.agent === 'local')!;
    expect(row.sessions).toBe(1);
  });

  it('overview spans every project the hub has indexed: the latest session, today and the week', async () => {
    const { idx } = make();
    expect(idx.overview(new Date('2026-11-07T20:00:00Z')).last).toBeNull();
    await idx.refresh(project);
    const o = idx.overview(new Date('2026-11-07T20:00:00Z'));
    const newest = idx.recentSessions(project, 1)[0]!;
    expect(o.last?.file).toBe(newest.file);
    expect(o.todaySessions).toBe(2);
    expect(o.week.usd).not.toBeNull();
    const later = idx.overview(new Date('2026-12-25T20:00:00Z'));
    expect(later.todaySessions).toBe(0);
    expect(later.last?.file).toBe(newest.file);
  });

  it('records per session with the right agent, project, turns and model', async () => {
    const { idx } = make();
    await idx.refresh(project);
    const recs = idx.forProject(project);
    expect(recs.map((r) => r.agent).sort()).toEqual(['claude', 'codex']);
    const c = recs.find((r) => r.agent === 'claude')!;
    expect(c.projectDir).toBe(projectKey(project));
    expect(c.turnCount).toBe(2);
    expect(c.model).toBe('claude-fable-5-1');
    expect(c.startedAt).toBe('2026-11-07T15:25:32.938Z');
    expect(c.viaHub).toBe(false);
    const x = recs.find((r) => r.agent === 'codex')!;
    expect(x.turnCount).toBe(2);
    expect(x.model).toBe('gpt-6-astra');
    expect(x.totals.input).toBe(1200);
    expect(x.file.endsWith('rollout-a.jsonl')).toBe(true);
  });

  it('a grown file is re-parsed and its record updated', async () => {
    const { idx, claude } = make();
    await idx.refresh(project);
    claude.parseLine.mockClear();
    const file = join(claudeRoot, claudeSlug(projectKey(project)), 's1.jsonl');
    appendFileSync(file, JSON.stringify({ type: 'user', uuid: 'u9', promptId: 'p9', timestamp: '2026-11-09T00:00:00.000Z', cwd: project, message: { role: 'user', content: 'x' } }) + '\n');
    await idx.refresh(project);
    expect(claude.parseLine.mock.calls.length).toBeGreaterThan(0);
    expect(idx.forProject(project).find((r) => r.agent === 'claude')!.turnCount).toBe(3);
  });

  it('a codex file for another cwd is not parsed for this project, even when it grows', async () => {
    const { idx, codex } = make();
    await idx.refresh(project);
    codex.parseLine.mockClear();
    const other = join(codexRoot, '2026', '11', '07', 'rollout-b.jsonl');
    appendFileSync(other, JSON.stringify({ timestamp: '2026-11-07T11:00:00.000Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'zz' } }) + '\n');
    await idx.refresh(project);
    const touchedOther = codex.parseLine.mock.calls.some((c) => (c[1] as { file: string }).file.endsWith('rollout-b.jsonl'));
    expect(touchedOther).toBe(false);
    expect(idx.forProject(project).filter((r) => r.agent === 'codex').length).toBe(1);
  });

  it('indexing one project never hides another project\'s sessions (either order, and after save/load)', async () => {
    const other = '/somewhere/else';
    const { idx } = make();
    await idx.refresh(project);
    await idx.refresh(other);
    expect(idx.forProject(project).filter((r) => r.agent === 'codex').length).toBe(1);
    expect(idx.forProject(other).filter((r) => r.agent === 'codex').length).toBe(1);
    await idx.save();

    const again = make().idx;
    await again.load();
    await again.refresh(other);
    expect(again.forProject(other).filter((r) => r.agent === 'codex').length).toBe(1);

    const reversed = new SessionIndex({ cachePath: join(root, 'cfg2', 'index.json'), adapters: [claudeAdapter, codexAdapter], pricing: loadPricing() });
    await reversed.refresh(other);
    await reversed.refresh(project);
    expect(reversed.forProject(project).filter((r) => r.agent === 'codex').length).toBe(1);
    expect(reversed.forProject(other).filter((r) => r.agent === 'codex').length).toBe(1);
  });

  it('a subagent transcript folds into its parent session: counted in tokens, not as a session', async () => {
    const slugDir = join(claudeRoot, claudeSlug(projectKey(project)));
    mkdirSync(join(slugDir, 's1', 'subagents'), { recursive: true });
    writeFileSync(join(slugDir, 's1', 'subagents', 'agent-x.jsonl'), claudeWithCwd(projectKey(project)));
    const { idx } = make();
    await idx.refresh(project);
    const row = idx.totalsByAgent(project).find((r) => r.agent === 'claude')!;
    expect(row.sessions).toBe(1);
    expect(row.totals.output).toBe((457 + 1041) * 2);
    expect(row.estCostUsd).not.toBeNull();
  });

  it('an empty transcript (no assistant lines) does not count as a session or null the cost', async () => {
    const slugDir = join(claudeRoot, claudeSlug(projectKey(project)));
    writeFileSync(join(slugDir, 'empty.jsonl'), JSON.stringify({ type: 'ai-title', title: 'x' }) + '\n');
    const { idx } = make();
    await idx.refresh(project);
    const row = idx.totalsByAgent(project).find((r) => r.agent === 'claude')!;
    expect(row.sessions).toBe(1);
    expect(row.estCostUsd).not.toBeNull();
    // only the Codex fixture's model is unpriced; the empty Claude file adds nothing
    expect(idx.unpricedModels(project)).toEqual(['gpt-6-astra']);
  });

  it('totalsByAgent groups, sums and prices', async () => {
    const { idx } = make();
    await idx.refresh(project);
    const rows = idx.totalsByAgent(project);
    expect(rows.map((r) => r.agent)).toEqual(['claude', 'codex']);
    const c = rows[0];
    expect(c.sessions).toBe(1);
    expect(c.model).toBe('claude-fable-5-1');
    expect(c.totals.output).toBe(457 + 1041);
    expect(c.estCostUsd).not.toBeNull();
    expect(c.avgLatencyMs).toBeGreaterThan(0);
    const x = rows[1];
    expect(x.estCostUsd).toBeNull();
    expect(x.avgLatencyMs).toBe(4900); // only T1 has both timestamps: 10:00:01.100 → 10:00:06.000
  });

  it('markViaHub flips the flag and survives save/load', async () => {
    const { idx } = make();
    await idx.refresh(project);
    const file = idx.forProject(project).find((r) => r.agent === 'codex')!.file;
    idx.markViaHub([file]);
    await idx.save();
    const again = make().idx;
    await again.load();
    expect(again.forProject(project).find((r) => r.agent === 'codex')!.viaHub).toBe(true);
    // and the flag is kept when the file is re-parsed later
    appendFileSync(file, JSON.stringify({ timestamp: '2026-11-07T12:00:00.000Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'q1' } }) + '\n');
    await again.refresh(project);
    expect(again.forProject(project).find((r) => r.agent === 'codex')!.viaHub).toBe(true);
  });

  it('forProject normalizes trailing slashes and tolerates missing roots', async () => {
    rmSync(codexRoot, { recursive: true, force: true });
    const { idx } = make();
    await idx.refresh(project + '/');
    expect(idx.forProject(project + '/').map((r) => r.agent)).toEqual(['claude']);
  });
});

describe('SessionIndex v2', () => {
  const DAY = 24 * 3600 * 1000;
  const rec = (file: string, agent: 'claude' | 'codex', model: string, startedAt: string, output: number, extra: Record<string, unknown> = {}) =>
    ({ file, agent, model, startedAt, output, ...extra });

  it('one row per (agent, model), with partial cost and turn-weighted averages', async () => {
    const slugDir = join(claudeRoot, claudeSlug(projectKey(project)));
    // a second Claude session on a different, unpriced model with a slow single turn
    writeFileSync(join(slugDir, 's2.jsonl'), [
      JSON.stringify({ type: 'user', uuid: 'u1', promptId: 'q1', timestamp: '2026-11-09T10:00:00.000Z', cwd: projectKey(project), message: { role: 'user', content: 'slow one' } }),
      JSON.stringify({ type: 'assistant', requestId: 'rq1', timestamp: '2026-11-09T10:01:00.000Z', cwd: projectKey(project), message: { model: 'claude-mystery-1', usage: { input_tokens: 10, output_tokens: 600 } } }),
    ].join('\n') + '\n');
    const { idx } = make();
    await idx.refresh(project);
    const rows = idx.totalsByAgent(project);
    const claudeRows = rows.filter((r) => r.agent === 'claude');
    expect(claudeRows.map((r) => r.model)).toEqual(['claude-fable-5-1', 'claude-mystery-1']);
    expect(claudeRows[0].sessions).toBe(1);
    expect(claudeRows[0].costPartial).toBe(false);
    expect(claudeRows[0].estCostUsd).toBeGreaterThan(0);
    expect(claudeRows[1].estCostUsd).toBeNull(); // nothing priced on that row
    expect(claudeRows[1].avgTurnMs).toBe(60_000);
    expect(claudeRows[1].avgTokPerSec).toBe(10); // 600 tokens / 60 s
    // the s1 fixture: 2 turns, both timed → avgTurnMs = Σ ms ÷ 2, not a mean of session means
    const s1 = idx.forProject(project).find((r) => r.file.endsWith('s1.jsonl'))!;
    expect(claudeRows[0].avgTurnMs).toBe(s1.sumTurnMs / s1.turnsWithTime);
    expect(s1.firstPrompt).toBe('x');
    expect(s1.sessionId).toBe('s1');
    expect(s1.estCostUsd).toBeGreaterThan(0);
  });

  it('a session mixing a priced and an unpriced model is partial, and the row shows it', async () => {
    const slugDir = join(claudeRoot, claudeSlug(projectKey(project)));
    writeFileSync(join(slugDir, 's3.jsonl'), [
      JSON.stringify({ type: 'user', uuid: 'u1', promptId: 'q1', timestamp: '2026-11-09T10:00:00.000Z', cwd: projectKey(project), message: { role: 'user', content: 'a' } }),
      JSON.stringify({ type: 'assistant', requestId: 'r1', timestamp: '2026-11-09T10:00:05.000Z', cwd: projectKey(project), message: { model: 'claude-opus-5-5', usage: { input_tokens: 1000000, output_tokens: 0 } } }),
      JSON.stringify({ type: 'user', uuid: 'u2', promptId: 'q2', timestamp: '2026-11-09T10:01:00.000Z', cwd: projectKey(project), message: { role: 'user', content: 'b' } }),
      JSON.stringify({ type: 'assistant', requestId: 'r2', timestamp: '2026-11-09T10:01:05.000Z', cwd: projectKey(project), message: { model: 'claude-mystery-1', usage: { input_tokens: 5, output_tokens: 5 } } }),
    ].join('\n') + '\n');
    const { idx } = make();
    await idx.refresh(project);
    const s3 = idx.forProject(project).find((r) => r.file.endsWith('s3.jsonl'))!;
    expect(s3.costPartial).toBe(true);
    expect(s3.estCostUsd).toBeCloseTo(4, 6);
    expect(s3.model).toBe('claude-mystery-1'); // last model, as before
    const row = idx.totalsByAgent(project).find((r) => r.agent === 'claude' && r.model === 'claude-mystery-1')!;
    expect(row.costPartial).toBe(true);
    expect(idx.unpricedModels(project)).toContain('claude-mystery-1');
  });

  it('windows: today / 7 days / all, by startedAt', async () => {
    const slugDir = join(claudeRoot, claudeSlug(projectKey(project)));
    const now = new Date('2026-11-09T12:00:00.000Z');
    const mk = (name: string, when: Date) => writeFileSync(join(slugDir, name), [
      JSON.stringify({ type: 'user', uuid: 'u', promptId: 'q', timestamp: when.toISOString(), cwd: projectKey(project), message: { role: 'user', content: 'x' } }),
      JSON.stringify({ type: 'assistant', requestId: 'r', timestamp: new Date(when.getTime() + 1000).toISOString(), cwd: projectKey(project), message: { model: 'claude-opus-5-5', usage: { input_tokens: 1000000, output_tokens: 0 } } }),
    ].join('\n') + '\n');
    mk('today.jsonl', new Date(now.getTime() - 3600 * 1000));
    mk('threedays.jsonl', new Date(now.getTime() - 3 * DAY));
    mk('month.jsonl', new Date(now.getTime() - 30 * DAY));
    rmSync(join(slugDir, 's1.jsonl'));
    rmSync(codexRoot, { recursive: true, force: true });
    const { idx } = make();
    await idx.refresh(project);
    const w = idx.windows(project, now);
    expect(w.today.usd).toBeCloseTo(4, 6);
    expect(w.week.usd).toBeCloseTo(8, 6);
    expect(w.all.usd).toBeCloseTo(12, 6);
    expect(w.all.partial).toBe(false);
  });

  it('recentSessions lists primary, non-empty files newest first; lastSessionFile picks the newest per agent', async () => {
    const slugDir = join(claudeRoot, claudeSlug(projectKey(project)));
    mkdirSync(join(slugDir, 's1', 'subagents'), { recursive: true });
    writeFileSync(join(slugDir, 's1', 'subagents', 'agent-x.jsonl'), claudeWithCwd(projectKey(project)));
    writeFileSync(join(slugDir, 'empty.jsonl'), JSON.stringify({ type: 'ai-title', title: 'x' }) + '\n');
    writeFileSync(join(slugDir, 'newer.jsonl'), [
      JSON.stringify({ type: 'user', uuid: 'u', promptId: 'q', timestamp: '2026-12-01T00:00:00.000Z', cwd: projectKey(project), message: { role: 'user', content: 'newest prompt' } }),
      JSON.stringify({ type: 'assistant', requestId: 'r', timestamp: '2026-12-01T00:00:01.000Z', cwd: projectKey(project), message: { model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 } } }),
    ].join('\n') + '\n');
    const { idx } = make();
    await idx.refresh(project);
    const recent = idx.recentSessions(project, 10);
    expect(recent.map((r) => r.file.split('/').pop())).toEqual(['newer.jsonl', 's1.jsonl', 'rollout-a.jsonl']);
    expect(recent[0].firstPrompt).toBe('newest prompt');
    expect(idx.recentSessions(project, 1).length).toBe(1);
    expect(idx.lastSessionFile(project, 'claude')!.endsWith('newer.jsonl')).toBe(true);
    expect(idx.lastSessionFile(project, 'codex')!.endsWith('rollout-a.jsonl')).toBe(true);
  });

  it('a v2 cache is discarded on load', async () => {
    mkdirSync(join(root, 'cfg'), { recursive: true });
    writeFileSync(cachePath, JSON.stringify({ version: 2, files: { '/nope.jsonl': { size: 1, mtimeMs: 1, project: projectKey(project), record: { agent: 'claude', projectDir: projectKey(project), file: '/nope.jsonl', turnCount: 1 } } }, viaHub: [] }));
    const { idx } = make();
    await idx.load();
    expect(idx.forProject(project)).toEqual([]);
  });
});

describe('SessionIndex cache vs pricing', () => {
  it('a cache built with a different pricing table is discarded on load', async () => {
    const { idx } = make();
    await idx.refresh(project);
    await idx.save();
    const changed = new SessionIndex({ cachePath, adapters: [claudeAdapter, codexAdapter], pricing: { ...loadPricing(), 'gpt-6-astra': { input: 1, output: 1, cacheRead: null, cacheWrite: null, contextWindow: null } } });
    await changed.load();
    expect(changed.forProject(project)).toEqual([]);
    const same = make().idx;
    await same.load();
    expect(same.forProject(project).length).toBeGreaterThan(0);
  });
});

describe('SessionIndex: sessions without tokens', () => {
  it('a transcript with a prompt but no reply is not a session and makes no row of its own', async () => {
    const slugDir = join(claudeRoot, claudeSlug(projectKey(project)));
    writeFileSync(join(slugDir, 'abandoned.jsonl'), JSON.stringify({ type: 'user', uuid: 'u', promptId: 'q', timestamp: '2026-11-09T10:00:00.000Z', cwd: projectKey(project), message: { role: 'user', content: 'never answered' } }) + '\n');
    const { idx } = make();
    await idx.refresh(project);
    const rows = idx.totalsByAgent(project).filter((r) => r.agent === 'claude');
    expect(rows.length).toBe(1);
    expect(rows[0].model).toBe('claude-fable-5-1');
    expect(rows[0].sessions).toBe(1);
    expect(idx.recentSessions(project, 10).some((r) => r.file.endsWith('abandoned.jsonl'))).toBe(false);
  });
});

describe('hubFiles', () => {
  it('returns every file ever marked as launched by the hub, surviving save and load', async () => {
    const { SessionIndex } = await import('../../src/store/index.js');
    const { claudeAdapter } = await import('../../src/agents/claude.js');
    const { codexAdapter } = await import('../../src/agents/codex.js');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const d = mkdtempSync(join(tmpdir(), 'sc-hubfiles-'));
    try {
      const cache = join(d, 'index.json');
      const a = new SessionIndex({ cachePath: cache, adapters: [claudeAdapter, codexAdapter], pricing: {} });
      await a.load();
      a.markViaHub(['/logs/one.jsonl', '/logs/two.jsonl']);
      expect([...a.hubFiles()].sort()).toEqual(['/logs/one.jsonl', '/logs/two.jsonl']);
      await a.save();
      const b = new SessionIndex({ cachePath: cache, adapters: [claudeAdapter, codexAdapter], pricing: {} });
      await b.load();
      expect(b.hubFiles().has('/logs/two.jsonl')).toBe(true);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
