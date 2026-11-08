import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeAdapter, claudeSlug } from '../../src/agents/claude.js';
import { codexAdapter } from '../../src/agents/codex.js';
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
