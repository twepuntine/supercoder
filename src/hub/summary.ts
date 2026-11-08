import chalk from 'chalk';
import type { CostResult } from '../metrics/cost.js';
import { displayName, isStale, type PricingTable } from '../metrics/pricing.js';
import type { SessionMetrics } from '../metrics/types.js';
import { fmtCost, fmtDuration, fmtTokens, fmtTurn, glyphs } from '../pty/statusLine.js';
import type { AgentTotals, SessionRecord, Windows } from '../store/index.js';

export interface RenderOpts {
  ascii: boolean;
  cols: number;
  pricing: PricingTable;
  asOf: string | null;
  now: Date;
}

const EMPTY = '  no sessions yet for this project';

/** Greedy word-wrap of ` · `-joined parts into rows no wider than `width`, each prefixed by `indent`. */
function packParts(parts: string[], indent: string, width: number, dot: string): string[] {
  const rows: string[] = [];
  let cur = '';
  for (const p of parts) {
    const next = cur ? `${cur} ${dot} ${p}` : p;
    if (cur && (indent + next).length > width) {
      rows.push(indent + cur);
      cur = p;
    } else {
      cur = next;
    }
  }
  if (cur) rows.push(indent + cur);
  return rows;
}

/** Two rows (more when narrow): who/how long/how many turns, then the numbers. */
export function renderSessionBlock(
  agent: string,
  m: SessionMetrics,
  elapsedMs: number,
  cost: CostResult,
  sessionId: string | null,
  o: RenderOpts,
): string {
  const g = glyphs(o.ascii);
  const name = displayName(o.pricing, m.model);
  const turns = `${m.turnCount} turn${m.turnCount === 1 ? '' : 's'}`;
  const thinking = m.reasoningShare !== null && m.reasoningShare >= 0.01 ? ` (${Math.round(m.reasoningShare * 100)}% thinking)` : '';
  const head = [name ? `${agent} ${g.dot} ${name}` : agent, fmtDuration(elapsedMs), turns + thinking];
  const avgTurn = m.turnsWithTime ? m.sumTurnMs / m.turnsWithTime : null;
  const parts = [
    `in ${fmtTokens(m.totals.input)}`,
    `out ${fmtTokens(m.totals.output)}`,
    `cache ${fmtTokens(m.totals.cacheRead + m.totals.cacheWrite)}`,
    fmtCost(cost.usd, { partial: cost.partial }),
    `avg turn ${fmtTurn(avgTurn)}`,
  ];
  if (m.avgTokPerSec !== null) parts.push(`${Math.round(m.avgTokPerSec)} tok/s`);
  if (sessionId) parts.push(`id ${sessionId.slice(0, 8)}`);
  const label = ' Session  ';
  const indent = ' '.repeat(label.length);
  const row1 = chalk.dim(label) + chalk.bold(head.join(` ${g.dot} `));
  return [row1, ...packParts(parts, indent, o.cols, g.dot).map((r) => r)].join('\n');
}

function table(header: string[], align: ('l' | 'r')[], body: string[][]): string[] {
  const widths = header.map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
  const fmt = (cells: string[]) =>
    '  ' + cells.map((c, i) => (align[i] === 'l' ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('   ');
  return [chalk.dim(fmt(header)), ...body.map(fmt)];
}

/** Per (agent, model) comparison with split token columns, footnotes and the estimate caption. */
export function renderComparison(rows: AgentTotals[], unpriced: string[], o: RenderOpts): string {
  if (!rows.length) return chalk.dim(EMPTY);
  const header = ['agent', 'model', 'sess', 'in', 'out', 'cache', 'est.$', 'avg turn', 'tok/s'];
  const align: ('l' | 'r')[] = ['l', 'l', 'r', 'r', 'r', 'r', 'r', 'r', 'r'];
  const body = rows.map((r) => [
    r.agent,
    displayName(o.pricing, r.model) ?? '—',
    String(r.sessions),
    fmtTokens(r.totals.input),
    fmtTokens(r.totals.output),
    fmtTokens(r.totals.cacheRead + r.totals.cacheWrite),
    fmtCost(r.estCostUsd, { partial: r.costPartial }),
    fmtTurn(r.avgTurnMs),
    r.avgTokPerSec === null ? '—' : String(Math.round(r.avgTokPerSec)),
  ]);
  const lines = table(header, align, body);
  const g = glyphs(o.ascii);
  for (const m of unpriced) {
    lines.push(chalk.dim(`  — no price for ${m} ${g.dot} "Add a price" in the menu writes ~/.config/supercoder/pricing.json`));
  }
  const stale = isStale(o.asOf, o.now) ? ' (check prices)' : '';
  lines.push(chalk.dim(`  est.$ = API-equivalent at list price (as of ${o.asOf ?? 'unknown'}); on a subscription it is a comparison figure, not a bill${stale}`));
  return lines.join('\n');
}

/** " today ~$0.71 · 7 days ~$9.10+ · all no price" */
export function renderWindows(w: Windows, o: RenderOpts): string {
  const g = glyphs(o.ascii);
  const c = (r: CostResult) => fmtCost(r.usd, { partial: r.partial });
  return ` today ${c(w.today)} ${g.dot} 7 days ${c(w.week)} ${g.dot} all ${c(w.all)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function fmtWhen(iso: string | null, now: Date): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const dayOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((dayOf(now) - dayOf(d)) / 86_400_000);
  if (diffDays === 0) return `today ${hm}`;
  if (diffDays === 1) return `yesterday ${hm}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${hm}`;
}

/** The last N sessions, newest first, with the first prompt cut to fit the width. */
export function renderSessions(records: SessionRecord[], o: RenderOpts): string {
  if (!records.length) return chalk.dim(EMPTY);
  const header = ['when', 'agent', 'model', 'turns', 'tokens', 'est.$', 'first prompt'];
  const align: ('l' | 'r')[] = ['l', 'l', 'l', 'r', 'r', 'r', 'l'];
  const body = records.map((r) => [
    fmtWhen(r.startedAt, o.now),
    r.agent,
    displayName(o.pricing, r.model) ?? '—',
    String(r.turnCount),
    fmtTokens(r.totals.input + r.totals.cacheRead + r.totals.cacheWrite + r.totals.output),
    fmtCost(r.estCostUsd, { partial: r.costPartial }),
    r.firstPrompt ?? '',
  ]);
  // fixed columns first, then give the prompt whatever width is left
  const fixed = header.slice(0, -1).map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
  const prefixWidth = 2 + fixed.reduce((a, b) => a + b, 0) + 3 * fixed.length;
  const promptWidth = Math.max(header[6].length, o.cols - prefixWidth);
  for (const row of body) {
    if (row[6].length > promptWidth) row[6] = row[6].slice(0, Math.max(0, promptWidth - 1)) + '…';
  }
  return table(header, align, body).map((l) => l.trimEnd()).join('\n');
}
