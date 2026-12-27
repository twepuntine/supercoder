import chalk from 'chalk';
import { parseCatalog, type Catalog, type LocalModel } from './catalog.js';

/** The model list on the project's main branch: a new model can be offered without a new release. */
export const CATALOG_URL = 'https://raw.githubusercontent.com/twepuntine/supercoder/main/local-models.json';

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 64 * 1024;

export type UpdateResult =
  | { status: 'updated'; asOf: string; added: string[]; removed: string[] }
  | { status: 'current'; asOf: string }
  | { status: 'failed'; error: string };

export interface UpdateDeps {
  fetch: typeof fetch;
  /** The catalog in use now. */
  current: Catalog;
  /** Keep the downloaded list; called only when it differs from the one in use. */
  save(text: string): void;
  url?: string;
}

const same = (a: Catalog, b: Catalog): boolean => JSON.stringify(a.models) === JSON.stringify(b.models);

/** Download the published model list and keep it when it is a valid catalog that differs from, and is not older than, the one in use. */
export async function checkForModels(d: UpdateDeps): Promise<UpdateResult> {
  let text: string;
  try {
    const res = await d.fetch(d.url ?? CATALOG_URL, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    if (!res.ok) return { status: 'failed', error: `the list could not be downloaded (HTTP ${res.status})` };
    text = await res.text();
  } catch (err) {
    const e = err as Error;
    return { status: 'failed', error: e.name === 'TimeoutError' ? 'the download timed out' : 'the list could not be downloaded; is this machine online?' };
  }
  if (text.length > MAX_BYTES) return { status: 'failed', error: 'the downloaded list is larger than expected, so it was not used' };
  let remote: Catalog | null;
  try {
    remote = parseCatalog(JSON.parse(text));
  } catch {
    remote = null;
  }
  if (!remote) return { status: 'failed', error: 'the downloaded list could not be read, so it was not used' };
  if (remote.asOf < d.current.asOf || same(remote, d.current)) return { status: 'current', asOf: d.current.asOf };
  try {
    d.save(text);
  } catch (err) {
    return { status: 'failed', error: `the list could not be saved (${(err as Error).message})` };
  }
  const now = new Set(d.current.models.map((m) => m.tag));
  const next = new Set(remote.models.map((m) => m.tag));
  return { status: 'updated', asOf: remote.asOf, added: [...next].filter((t) => !now.has(t)), removed: [...now].filter((t) => !next.has(t)) };
}

/** What the agent page says after a check. `setUp` is the model set up now, if any. */
export function updateResultLine(r: UpdateResult, setUp: string | null): string {
  if (r.status === 'failed') return chalk.red(` Check for new local models failed: ${r.error}`);
  const date = r.asOf ? ` (as of ${r.asOf})` : '';
  if (r.status === 'current') return chalk.dim(` The local model list is up to date${date}.`);
  const lines: string[] = [];
  if (r.added.length) lines.push(chalk.green(` New local model${r.added.length > 1 ? 's' : ''}${date}: ${r.added.join(', ')}`));
  else lines.push(chalk.green(` The local model list was updated${date}.`));
  if (r.removed.length) lines.push(chalk.dim(` No longer offered: ${r.removed.join(', ')}`));
  if (setUp && r.removed.includes(setUp)) lines.push(chalk.yellow(` ${setUp} is the model set up now; choose "Change local model…" to pick another.`));
  return lines.join('\n');
}

export const UPDATE_HEADING = ' Local models — checking for new ones';
export const UPDATE_SOURCE = ' source: local-models.json on github.com/twepuntine/supercoder';

/** The page shown after a check: where it looked, what it found, and every model offered now with the new ones marked. */
export function updateReport(r: UpdateResult, o: { models: LocalModel[]; setUp: string | null; platform: string }): string {
  const added = r.status === 'updated' ? new Set(r.added) : new Set<string>();
  const tagCol = Math.max(0, ...o.models.map((m) => m.tag.length)) + 3;
  const rows = o.models.map((m) => {
    const mem = o.platform === 'darwin' ? `${m.minMemoryGb.mac} GB memory` : `${m.minMemoryGb.linux} GB GPU memory`;
    const marks = [added.has(m.tag) ? chalk.green('new') : '', m.tag === o.setUp ? chalk.dim('set up now') : '', m.note ? chalk.dim(m.note) : ''].filter(Boolean).join('   ');
    return `   ${chalk.bold(m.tag.padEnd(tagCol))}${`${m.downloadGb} GB download`.padEnd(19)}${`needs ${mem}`.padEnd(24)}${marks}`.trimEnd();
  });
  const list = o.models.length
    ? [chalk.bold(r.status === 'failed' ? ' Models offered (the list was not changed)' : ' Models offered now'), ...rows].join('\n')
    : '';
  return [chalk.bold(UPDATE_HEADING) + '\n' + chalk.dim(UPDATE_SOURCE), updateResultLine(r, o.setUp), list].filter(Boolean).join('\n\n');
}
