import chalk from 'chalk';
import type { SessionMetrics } from '../metrics/types.js';
import { fmtCost, fmtDuration, fmtLatency, fmtTokens } from '../pty/statusLine.js';
import type { AgentTotals } from '../store/index.js';

/** One-line summary of the launch that just ended. */
export function renderSessionBlock(agent: string, m: SessionMetrics, elapsedMs: number, estCostUsd: number | null): string {
  const t = m.totals;
  const parts = [
    chalk.bold(m.model ? `${agent} · ${m.model}` : agent),
    fmtDuration(elapsedMs),
    `${m.turnCount} turn${m.turnCount === 1 ? '' : 's'}`,
    `in ${fmtTokens(t.input)} / out ${fmtTokens(t.output)} / cache ${fmtTokens(t.cacheRead + t.cacheWrite)}`,
    fmtCost(estCostUsd),
    `avg ${fmtLatency(m.avgLatencyMs)}`,
  ];
  if (m.avgTokPerSec !== null) parts.push(`${Math.round(m.avgTokPerSec)} tok/s`);
  return ` ${chalk.dim('Session:')} ${parts.join(chalk.dim(' · '))}`;
}

/** Per-agent comparison table for the project (header + one row per agent), plus footnotes. */
export function renderComparison(rows: AgentTotals[], unpriced: string[]): string {
  if (!rows.length) return chalk.dim('  no sessions yet for this project');
  const header = ['agent', 'model', 'sess', 'tokens', 'est.$', 'avg lat', 'tok/s'];
  const align: ('l' | 'r')[] = ['l', 'l', 'r', 'r', 'r', 'r', 'r'];
  const body = rows.map((r) => [
    r.agent,
    r.model ?? '—',
    String(r.sessions),
    fmtTokens(r.totals.input + r.totals.cacheRead + r.totals.cacheWrite + r.totals.output),
    fmtCost(r.estCostUsd),
    fmtLatency(r.avgLatencyMs),
    r.avgTokPerSec === null ? '—' : String(Math.round(r.avgTokPerSec)),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
  const fmt = (cells: string[]) =>
    '  ' + cells.map((c, i) => (align[i] === 'l' ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('   ');
  const lines = [chalk.dim(fmt(header)), ...body.map(fmt)];
  for (const m of unpriced) lines.push(chalk.dim(`  — no price for ${m}; add one to ~/.config/supercoder/pricing.json`));
  return lines.join('\n');
}
