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

function toModel(x: unknown): LocalModel | null {
  if (typeof x !== 'object' || x === null) return null;
  const o = x as Record<string, unknown>;
  const mem = o.minMemoryGb as Record<string, unknown> | undefined;
  if (typeof o.tag !== 'string' || !o.tag || o.tag.includes('cloud')) return null; // cloud tags are never local
  if (!num(o.downloadGb) || !num(o.maxContext) || !num(o.runContext) || !mem || !num(mem.mac) || !num(mem.linux)) return null;
  const m: LocalModel = { tag: o.tag, downloadGb: o.downloadGb, maxContext: o.maxContext, runContext: o.runContext, minMemoryGb: { mac: mem.mac, linux: mem.linux } };
  if (typeof o.note === 'string' && o.note) m.note = o.note;
  return m;
}

/** The bundled catalog, largest download first. */
export function loadCatalog(): LocalModel[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(BUNDLED_URL, 'utf8'));
  } catch {
    return [];
  }
  const list = (raw as { models?: unknown }).models;
  if (!Array.isArray(list)) return [];
  return list.map(toModel).filter((m): m is LocalModel => m !== null).sort((a, b) => b.downloadGb - a.downloadGb);
}

export function findModel(catalog: LocalModel[], tag: string): LocalModel | null {
  return catalog.find((m) => m.tag === tag) ?? null;
}

/** The hub's own tag for a model: the base model plus a fixed context. "gpt-oss:20b" → "supercoder-gpt-oss-20b". */
export function derivedTag(tag: string): string {
  return `supercoder-${tag.replace(/[^a-zA-Z0-9.]+/g, '-')}`;
}
