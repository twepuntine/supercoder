import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { writeFileAtomic } from './atomicWrite.js';
import { dirname, join, sep } from 'node:path';
import type { AgentAdapter, AgentId } from '../agents/types.js';
import { Aggregator, latencyMs } from '../metrics/aggregate.js';
import { sessionCost, sumCosts, turnCost, type CostResult } from '../metrics/cost.js';
import type { PricingTable } from '../metrics/pricing.js';
import { addUsage, emptyUsage, hasUsage, type TokenUsage } from '../metrics/types.js';
import { projectKey } from './projectKey.js';

export interface SessionRecord {
  agent: AgentId;
  /** Most recent model seen in the file. */
  model: string | null;
  projectDir: string;
  file: string;
  startedAt: string | null;
  endedAt: string | null;
  turnCount: number;
  totals: TokenUsage;
  avgLatencyMs: number | null;
  avgTokPerSec: number | null;
  viaHub: boolean;
  /** A Claude subagent transcript (…/<sessionId>/subagents/*.jsonl): part of a session, not one itself. */
  isSubagent: boolean;
  sessionId: string | null;
  firstPrompt: string | null;
  /** Σ per turn at each turn's model; null when nothing could be priced. */
  estCostUsd: number | null;
  costPartial: boolean;
  turnsWithTime: number;
  sumTurnMs: number;
  /** Models of turns in this file that have no usable price. */
  unpricedModels?: string[];
}

export interface AgentTotals {
  agent: AgentId;
  model: string | null;
  /** Primary transcripts with at least one turn. */
  sessions: number;
  /** Every token the agent logged for this (agent, model), subagents included. */
  totals: TokenUsage;
  estCostUsd: number | null;
  costPartial: boolean;
  /** Σ turn time ÷ Σ timed turns, across primary sessions. */
  avgTurnMs: number | null;
  /** Σ output ÷ Σ turn seconds. */
  avgTokPerSec: number | null;
  /** kept for older callers; equal to avgTurnMs */
  avgLatencyMs: number | null;
}

export interface Windows {
  today: CostResult;
  week: CostResult;
  all: CostResult;
}

interface CacheEntry {
  size: number;
  mtimeMs: number;
  /** The project this file belongs to (canonical path); null = could not tell from its first line. */
  project: string | null;
  /** Parsed only for the project it belongs to. */
  record: SessionRecord | null;
}

interface CacheFile {
  version: 3;
  /** Hash of the pricing table the cached costs were computed with. */
  pricingHash: string;
  files: Record<string, CacheEntry>;
  viaHub: string[];
}

function hashOf(s: string): string {
  return createHash('sha1').update(s).digest('hex').slice(0, 16);
}

const CACHE_VERSION = 3;
const SUBAGENT_SEGMENT = `${sep}subagents${sep}`;

function listJsonl(dir: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) listJsonl(p, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

/** First complete line of a file without reading the whole thing; null if no newline yet. */
function readFirstLine(file: string): string | null {
  const CHUNK = 64 * 1024;
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    let acc = Buffer.alloc(0);
    for (let pos = 0; pos < 64 * CHUNK; pos += CHUNK) {
      const buf = Buffer.alloc(CHUNK);
      const n = readSync(fd, buf, 0, CHUNK, pos);
      if (n <= 0) return null;
      acc = Buffer.concat([acc, buf.subarray(0, n)]);
      const i = acc.indexOf(0x0a);
      if (i >= 0) return acc.subarray(0, i).toString('utf8');
      if (n < CHUNK) return null;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function mostFrequent(xs: (string | null)[]): string | null {
  const counts = new Map<string, number>();
  for (const x of xs) if (x) counts.set(x, (counts.get(x) ?? 0) + 1);
  let best: string | null = null;
  let n = 0;
  for (const [k, v] of counts) if (v > n) { best = k; n = v; }
  return best;
}

function totalTokens(u: TokenUsage): number {
  return u.input + u.cacheRead + u.cacheWrite + u.output;
}

function costOf(r: SessionRecord): CostResult {
  return { usd: r.estCostUsd, partial: r.costPartial };
}

/** A session is a primary transcript that produced at least one turn with tokens. */
function isPrimary(r: SessionRecord): boolean {
  return !r.isSubagent && r.turnCount > 0 && totalTokens(r.totals) > 0;
}

/** Index over the agents' own log trees, cached by file size + mtime. Read-only toward the logs. */
export class SessionIndex {
  private readonly cachePath: string;
  private readonly adapters: AgentAdapter[];
  private readonly pricing: PricingTable;
  private readonly pricingHash: string;
  private files = new Map<string, CacheEntry>();
  private viaHub = new Set<string>();
  /** Called once per file parsed during refresh (progress reporting). */
  onProgress: ((done: number, total: number) => void) | null = null;

  constructor(opts: { cachePath: string; adapters: AgentAdapter[]; pricing: PricingTable }) {
    this.cachePath = opts.cachePath;
    this.adapters = opts.adapters;
    this.pricing = opts.pricing;
    this.pricingHash = hashOf(JSON.stringify(opts.pricing));
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(readFileSync(this.cachePath, 'utf8')) as Partial<CacheFile>;
      // Older cache layouts are dropped rather than migrated; the index is only a cache.
      if (raw.version !== CACHE_VERSION || raw.pricingHash !== this.pricingHash || typeof raw.files !== 'object' || raw.files === null) return;
      this.files = new Map(Object.entries(raw.files));
      this.viaHub = new Set(Array.isArray(raw.viaHub) ? raw.viaHub : []);
      for (const e of this.files.values()) if (e.record) e.record.viaHub = this.viaHub.has(e.record.file);
    } catch {
      // no cache yet
    }
  }

  async save(): Promise<void> {
    const data: CacheFile = { version: CACHE_VERSION, pricingHash: this.pricingHash, files: Object.fromEntries(this.files), viaHub: [...this.viaHub] };
    try {
      writeFileAtomic(this.cachePath, JSON.stringify(data));
    } catch {
      // the index is a cache; a failed save only costs a re-parse next time
    }
  }

  /** Scan both log roots for sessions of this project, re-parsing only files that changed. */
  async refresh(projectDir: string): Promise<void> {
    const key = projectKey(projectDir);
    const work: { adapter: AgentAdapter; file: string; accept: (file: string, first: string) => boolean }[] = [];
    for (const adapter of this.adapters) {
      const spec = adapter.launch(key);
      for (const file of listJsonl(spec.logDir)) work.push({ adapter, file, accept: spec.accept });
    }
    let done = 0;
    for (const { adapter, file, accept } of work) {
      done++;
      let st;
      try {
        st = statSync(file);
      } catch {
        continue;
      }
      const prev = this.files.get(file);
      if (prev && prev.project !== null && prev.project !== key) {
        if (prev.size !== st.size || prev.mtimeMs !== st.mtimeMs) this.files.set(file, { ...prev, size: st.size, mtimeMs: st.mtimeMs });
        continue;
      }
      if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs && (prev.record !== null || prev.project === null)) continue;
      const first = readFirstLine(file);
      if (first === null) continue;
      if (!accept(file, first)) {
        const cwd = adapter.sessionCwd(first);
        this.files.set(file, { size: st.size, mtimeMs: st.mtimeMs, project: cwd ? projectKey(cwd) : null, record: null });
        continue;
      }
      let text: string;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const record = this.parse(adapter, key, file, first, text);
      this.files.set(file, { size: st.size, mtimeMs: st.mtimeMs, project: key, record });
      this.onProgress?.(done, work.length);
      // let a progress line paint between files
      await new Promise<void>((r) => setImmediate(r));
    }
  }

  private parse(adapter: AgentAdapter, key: string, file: string, firstLine: string, text: string): SessionRecord {
    const ctx = adapter.newContext(file, key);
    const agg = new Aggregator();
    for (const line of text.split('\n')) {
      if (!line) continue;
      for (const ev of adapter.parseLine(line, ctx)) agg.apply(ev);
    }
    const m = agg.metrics();
    const cost = sessionCost(this.pricing, m);
    const starts = m.turns.map((t) => t.startedAt).filter((x): x is string => !!x).sort();
    const ends = m.turns.map((t) => t.completedAt).filter((x): x is string => !!x).sort();
    const unpriced = new Set<string>();
    for (const t of m.costTurns) {
      if (!hasUsage(t.usage)) continue;
      const model = t.model ?? m.model;
      if (model && turnCost(this.pricing, t, m.model) === null) unpriced.add(model);
    }
    return {
      agent: adapter.id,
      model: m.model,
      projectDir: key,
      file,
      startedAt: starts[0] ?? null,
      endedAt: ends[ends.length - 1] ?? null,
      turnCount: m.turnCount,
      totals: m.totals,
      avgLatencyMs: m.avgLatencyMs,
      avgTokPerSec: m.avgTokPerSec,
      viaHub: this.viaHub.has(file),
      isSubagent: file.includes(SUBAGENT_SEGMENT),
      sessionId: adapter.sessionId(file, firstLine),
      firstPrompt: m.firstPrompt,
      estCostUsd: cost.usd,
      costPartial: cost.partial,
      turnsWithTime: m.turnsWithTime,
      sumTurnMs: m.sumTurnMs,
      unpricedModels: [...unpriced],
    };
  }

  /** Every parsed file for the project (subagent transcripts included), oldest first. */
  forProject(projectDir: string): SessionRecord[] {
    const key = projectKey(projectDir);
    const out: SessionRecord[] = [];
    for (const e of this.files.values()) if (e.record && e.record.projectDir === key) out.push(e.record);
    return out.sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
  }

  /** One row per (agent, model). Subagent and empty files join the row of their model, else the agent's main row. */
  totalsByAgent(projectDir: string): AgentTotals[] {
    const records = this.forProject(projectDir);
    const rows: AgentTotals[] = [];
    for (const adapter of this.adapters) {
      const rs = records.filter((r) => r.agent === adapter.id);
      if (!rs.length) continue;
      const groups = new Map<string, SessionRecord[]>();
      const keyOf = (m: string | null) => m ?? '';
      for (const r of rs.filter(isPrimary)) {
        const k = keyOf(r.model);
        groups.set(k, [...(groups.get(k) ?? []), r]);
      }
      const mainKey = groups.size
        ? [...groups.entries()].sort((a, b) => b[1].length - a[1].length)[0][0]
        : keyOf(mostFrequent(rs.map((r) => r.model)));
      for (const r of rs.filter((r) => !isPrimary(r))) {
        if (totalTokens(r.totals) === 0) continue;
        const k = groups.has(keyOf(r.model)) ? keyOf(r.model) : mainKey;
        groups.set(k, [...(groups.get(k) ?? []), r]);
      }
      const agentRows: AgentTotals[] = [];
      for (const [k, grp] of groups) {
        const primary = grp.filter(isPrimary);
        const turnsWithTime = primary.reduce((a, r) => a + r.turnsWithTime, 0);
        const sumTurnMs = primary.reduce((a, r) => a + r.sumTurnMs, 0);
        const output = primary.reduce((a, r) => a + r.totals.output, 0);
        const cost = sumCosts(grp.map(costOf));
        agentRows.push({
          agent: adapter.id,
          model: k || null,
          sessions: primary.length,
          totals: grp.reduce((acc, r) => addUsage(acc, r.totals), emptyUsage()),
          estCostUsd: cost.usd,
          costPartial: cost.partial,
          avgTurnMs: turnsWithTime ? sumTurnMs / turnsWithTime : null,
          avgTokPerSec: sumTurnMs > 0 && output > 0 ? output / (sumTurnMs / 1000) : null,
          avgLatencyMs: turnsWithTime ? sumTurnMs / turnsWithTime : null,
        });
      }
      agentRows.sort((a, b) => {
        if (a.model === null) return 1;
        if (b.model === null) return -1;
        return (b.estCostUsd ?? -1) - (a.estCostUsd ?? -1);
      });
      rows.push(...agentRows);
    }
    return rows;
  }

  /** Cost of this project's sessions today (local calendar day), in the last 7×24 h, and overall. */
  windows(projectDir: string, now: Date): Windows {
    const records = this.forProject(projectDir).filter((r) => totalTokens(r.totals) > 0);
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const weekStart = now.getTime() - 7 * 24 * 3600 * 1000;
    const since = (t: number) => records.filter((r) => r.startedAt !== null && Date.parse(r.startedAt) >= t).map(costOf);
    return { today: sumCosts(since(dayStart)), week: sumCosts(since(weekStart)), all: sumCosts(records.map(costOf)) };
  }

  /** Across every project the hub has indexed: the newest session, how many started today, and today's and the week's cost. */
  overview(now: Date): { last: SessionRecord | null; todaySessions: number; today: CostResult; week: CostResult } {
    const all = [...this.files.values()].map((e) => e.record).filter((r): r is SessionRecord => r !== null);
    const primary = all.filter(isPrimary).sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const weekStart = now.getTime() - 7 * 24 * 3600 * 1000;
    const startedIn = (r: SessionRecord, from: number) => r.startedAt !== null && Date.parse(r.startedAt) >= from && Date.parse(r.startedAt) <= now.getTime();
    const costed = all.filter((r) => totalTokens(r.totals) > 0);
    return {
      last: primary[0] ?? null,
      todaySessions: primary.filter((r) => startedIn(r, dayStart)).length,
      today: sumCosts(costed.filter((r) => startedIn(r, dayStart)).map(costOf)),
      week: sumCosts(costed.filter((r) => startedIn(r, weekStart)).map(costOf)),
    };
  }

  /** Primary sessions with at least one turn, newest first. */
  recentSessions(projectDir: string, n = 10): SessionRecord[] {
    return this.forProject(projectDir)
      .filter(isPrimary)
      .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
      .slice(0, n);
  }

  /** The newest primary session file for an agent, for "resume last". */
  lastSessionFile(projectDir: string, agent: AgentId): string | null {
    return this.recentSessions(projectDir, Infinity).find((r) => r.agent === agent)?.file ?? null;
  }

  /** Models that logged tokens for this project but have no usable price. */
  unpricedModels(projectDir: string): string[] {
    const seen = new Set<string>();
    for (const r of this.forProject(projectDir)) for (const m of r.unpricedModels ?? []) seen.add(m);
    return [...seen].sort();
  }

  /** Every log file a hub launch ever produced (persisted), so a restarted hub does not mistake its own last session for a stranger. */
  hubFiles(): Set<string> {
    return new Set(this.viaHub);
  }

  markViaHub(files: string[]): void {
    for (const f of files) {
      this.viaHub.add(f);
      const e = this.files.get(f);
      if (e?.record) e.record.viaHub = true;
    }
  }
}

export { latencyMs };
