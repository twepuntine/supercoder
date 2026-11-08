import { closeSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentAdapter, AgentId } from '../agents/types.js';
import { Aggregator, latencyMs } from '../metrics/aggregate.js';
import { costUsd, type PricingTable } from '../metrics/pricing.js';
import { addUsage, emptyUsage, type TokenUsage } from '../metrics/types.js';
import { projectKey } from './projectKey.js';

export interface SessionRecord {
  agent: AgentId;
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
}

export interface AgentTotals {
  agent: AgentId;
  /** Most frequent model across the sessions. */
  model: string | null;
  sessions: number;
  totals: TokenUsage;
  /** null when any session's model has no price. */
  estCostUsd: number | null;
  avgLatencyMs: number | null;
  avgTokPerSec: number | null;
}

interface CacheEntry {
  size: number;
  mtimeMs: number;
  /** false = looked at once, not a session of this project; never read again. */
  accepted: boolean;
  record: SessionRecord | null;
}

interface CacheFile {
  version: 1;
  files: Record<string, CacheEntry>;
  viaHub: string[];
}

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

function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

/** Index over the agents' own log trees, cached by file size + mtime. Read-only toward the logs. */
export class SessionIndex {
  private readonly cachePath: string;
  private readonly adapters: AgentAdapter[];
  private readonly pricing: PricingTable;
  private files = new Map<string, CacheEntry>();
  private viaHub = new Set<string>();

  constructor(opts: { cachePath: string; adapters: AgentAdapter[]; pricing: PricingTable }) {
    this.cachePath = opts.cachePath;
    this.adapters = opts.adapters;
    this.pricing = opts.pricing;
  }

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(readFileSync(this.cachePath, 'utf8')) as Partial<CacheFile>;
      if (raw.version !== 1 || typeof raw.files !== 'object' || raw.files === null) return;
      this.files = new Map(Object.entries(raw.files));
      this.viaHub = new Set(Array.isArray(raw.viaHub) ? raw.viaHub : []);
      for (const e of this.files.values()) if (e.record) e.record.viaHub = this.viaHub.has(e.record.file);
    } catch {
      // no cache yet
    }
  }

  async save(): Promise<void> {
    const data: CacheFile = { version: 1, files: Object.fromEntries(this.files), viaHub: [...this.viaHub] };
    mkdirSync(dirname(this.cachePath), { recursive: true });
    writeFileSync(this.cachePath, JSON.stringify(data));
  }

  /** Scan both log roots for sessions of this project, re-parsing only files that changed. */
  async refresh(projectDir: string): Promise<void> {
    const key = projectKey(projectDir);
    for (const adapter of this.adapters) {
      const spec = adapter.launch(key);
      for (const file of listJsonl(spec.logDir)) {
        let st;
        try {
          st = statSync(file);
        } catch {
          continue;
        }
        const prev = this.files.get(file);
        if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs) continue;
        if (prev && !prev.accepted) continue; // another project's session: never read again
        const first = readFirstLine(file);
        if (first === null) continue; // nothing complete written yet; look again next time
        const accepted = spec.accept(file, first);
        if (!accepted) {
          this.files.set(file, { size: st.size, mtimeMs: st.mtimeMs, accepted: false, record: null });
          continue;
        }
        let text: string;
        try {
          text = readFileSync(file, 'utf8');
        } catch {
          continue;
        }
        const record = this.parse(adapter, key, file, text);
        this.files.set(file, { size: st.size, mtimeMs: st.mtimeMs, accepted: true, record });
      }
    }
  }

  private parse(adapter: AgentAdapter, key: string, file: string, text: string): SessionRecord {
    const ctx = adapter.newContext(file, key);
    const agg = new Aggregator();
    for (const line of text.split('\n')) {
      if (!line) continue;
      for (const ev of adapter.parseLine(line, ctx)) agg.apply(ev);
    }
    const m = agg.metrics();
    const starts = m.turns.map((t) => t.startedAt).filter((x): x is string => !!x).sort();
    const ends = m.turns.map((t) => t.completedAt).filter((x): x is string => !!x).sort();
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
    };
  }

  forProject(projectDir: string): SessionRecord[] {
    const key = projectKey(projectDir);
    const out: SessionRecord[] = [];
    for (const e of this.files.values()) if (e.record && e.record.projectDir === key) out.push(e.record);
    return out.sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
  }

  totalsByAgent(projectDir: string): AgentTotals[] {
    const records = this.forProject(projectDir);
    const rows: AgentTotals[] = [];
    for (const adapter of this.adapters) {
      const rs = records.filter((r) => r.agent === adapter.id);
      if (!rs.length) continue;
      let cost: number | null = 0;
      for (const r of rs) {
        const c = costUsd(this.pricing, r.model, r.totals);
        if (c === null) { cost = null; break; }
        cost += c;
      }
      rows.push({
        agent: adapter.id,
        model: mostFrequent(rs.map((r) => r.model)),
        sessions: rs.length,
        totals: rs.reduce((acc, r) => addUsage(acc, r.totals), emptyUsage()),
        estCostUsd: cost,
        avgLatencyMs: mean(rs.map((r) => r.avgLatencyMs).filter((x): x is number => x !== null)),
        avgTokPerSec: mean(rs.map((r) => r.avgTokPerSec).filter((x): x is number => x !== null)),
      });
    }
    return rows;
  }

  /** Models seen in this project's sessions that have no usable price. */
  unpricedModels(projectDir: string): string[] {
    const seen = new Set<string>();
    for (const r of this.forProject(projectDir)) {
      if (r.model && costUsd(this.pricing, r.model, r.totals) === null) seen.add(r.model);
    }
    return [...seen].sort();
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
