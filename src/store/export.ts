import type { SessionRecord } from './index.js';

export const CSV_HEADER = [
  'agent', 'model', 'startedAt', 'endedAt', 'turns', 'input', 'cacheRead', 'cacheWrite', 'output', 'reasoning',
  'estCostUsd', 'avgTurnMs', 'file', 'firstPrompt',
] as const;

function cell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC-4180 CSV of session records, one row per file. */
export function toCsv(records: SessionRecord[]): string {
  const rows = records.map((r) => [
    r.agent,
    r.model,
    r.startedAt,
    r.endedAt,
    r.turnCount,
    r.totals.input,
    r.totals.cacheRead,
    r.totals.cacheWrite,
    r.totals.output,
    r.totals.reasoning,
    r.estCostUsd,
    r.turnsWithTime ? Math.round(r.sumTurnMs / r.turnsWithTime) : null,
    r.file,
    r.firstPrompt,
  ].map(cell).join(','));
  return [CSV_HEADER.join(','), ...rows].join('\n') + '\n';
}
