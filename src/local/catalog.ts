import { readFileSync } from 'node:fs';

/** One model the hub knows how to set up through Ollama. */
export interface LocalModel {
  /** Ollama tag, e.g. "gpt-oss:20b". */
  tag: string;
  /** Download size in decimal GB. */
  downloadGb: number;
  maxContext: number;
  /** Context the hub runs the model at (smaller than the maximum so the memory minimum holds). */
  runContext: number;
  /** Unified memory on macOS, single-GPU VRAM on Linux. */
  minMemoryGb: { mac: number; linux: number };
  note?: string;
}

/** Free space kept beyond the download itself. */
export const DISK_HEADROOM_GB = 10;

/** Below this much usable memory a model runs at SMALL_CONTEXT, so the host that just meets the minimum is not pushed into swap. */
export const SMALL_CONTEXT_BELOW_GB = 24;
export const SMALL_CONTEXT = 32768;

/** The context a model is set up with on a machine with `usableMemGb` of memory. */
export function contextFor(m: LocalModel, usableMemGb: number): number {
  return usableMemGb < SMALL_CONTEXT_BELOW_GB ? Math.min(SMALL_CONTEXT, m.runContext) : m.runContext;
}

// Works both from src/ (tsx) and dist/ (tsc): the file sits two levels up either way.
const BUNDLED_URL = new URL('../../local-models.json', import.meta.url);

const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0;

/** An Ollama tag and nothing else: the tag is passed to `ollama pull` and written into a Modelfile. */
const TAG = /^[a-z0-9][a-z0-9._/-]*(:[a-z0-9][a-z0-9._-]*)?$/i;

function toModel(x: unknown): LocalModel | null {
  if (typeof x !== 'object' || x === null) return null;
  const o = x as Record<string, unknown>;
  const mem = o.minMemoryGb as Record<string, unknown> | undefined;
  if (typeof o.tag !== 'string' || !TAG.test(o.tag) || o.tag.includes('cloud')) return null; // cloud tags are never local
  if (!num(o.downloadGb) || !num(o.maxContext) || !num(o.runContext) || !mem || !num(mem.mac) || !num(mem.linux)) return null;
  const m: LocalModel = { tag: o.tag, downloadGb: o.downloadGb, maxContext: o.maxContext, runContext: o.runContext, minMemoryGb: { mac: mem.mac, linux: mem.linux } };
  if (typeof o.note === 'string' && o.note) m.note = o.note.replace(/[^\x20-\x7e]/g, '').slice(0, 40);
  return m;
}

export interface Catalog {
  /** ISO date the list was last checked ("2026-11-26"); '' when the file does not say. */
  asOf: string;
  /** Largest download first. */
  models: LocalModel[];
}

/** A parsed local-models.json; null when it is not a catalog or holds no usable model. */
export function parseCatalog(raw: unknown): Catalog | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as { models?: unknown; _asOf?: unknown };
  if (!Array.isArray(o.models)) return null;
  const seen = new Set<string>();
  const models = o.models
    .map(toModel)
    .filter((m): m is LocalModel => m !== null && !seen.has(m.tag) && Boolean(seen.add(m.tag)))
    .sort((a, b) => b.downloadGb - a.downloadGb);
  if (!models.length) return null;
  return { asOf: typeof o._asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o._asOf) ? o._asOf : '', models };
}

function readCatalog(path: string | URL): Catalog | null {
  try {
    return parseCatalog(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return null;
  }
}

/**
 * The catalog in use: the list downloaded by "Check for new local models…" when there is one and it
 * is at least as recent as the list this version shipped with, otherwise the shipped list.
 */
export function loadCatalogInfo(downloadedPath?: string): Catalog & { source: 'bundled' | 'downloaded' } {
  const bundled = readCatalog(BUNDLED_URL) ?? { asOf: '', models: [] };
  const downloaded = downloadedPath ? readCatalog(downloadedPath) : null;
  if (downloaded && downloaded.asOf >= bundled.asOf) return { ...downloaded, source: 'downloaded' };
  return { ...bundled, source: 'bundled' };
}

/** The models of the catalog in use, largest download first. */
export function loadCatalog(downloadedPath?: string): LocalModel[] {
  return loadCatalogInfo(downloadedPath).models;
}

export function findModel(catalog: LocalModel[], tag: string): LocalModel | null {
  return catalog.find((m) => m.tag === tag) ?? null;
}

/** The hub's own tag for a model: the base model plus a fixed context. "gpt-oss:20b" → "supercoder-gpt-oss-20b". */
export function derivedTag(tag: string): string {
  return `supercoder-${tag.replace(/[^a-zA-Z0-9.]+/g, '-')}`;
}
