import { closeSync, existsSync, openSync, readSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';

export interface FollowOptions {
  recursive: boolean;
  /** Called once per file with its first complete line; false means never read this file again. */
  accept: (file: string, firstLine: string) => boolean;
  /** Safety-net poll interval in ms (fs.watch is the fast path). Default 1000. */
  pollMs?: number;
}

export interface FollowEvent {
  file: string;
  line: string;
}

export interface Follower {
  close(): void;
}

interface FileState {
  offset: number;
  carry: Buffer;
  /** null = not decided yet, true = following, false = rejected for good */
  accepted: boolean | null;
  /** true when the file existed before we started (its first line must be read separately). */
  preexisting: boolean;
}

const NL = 0x0a;

function listJsonl(dir: string, recursive: boolean, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (recursive) listJsonl(p, true, out);
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      out.push(p);
    }
  }
  return out;
}

function readRange(path: string, start: number, end: number): Buffer | null {
  if (end <= start) return Buffer.alloc(0);
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(end - start);
    let got = 0;
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, start + got);
      if (n <= 0) break;
      got += n;
    }
    return got === buf.length ? buf : buf.subarray(0, got);
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** First complete line of a file, or null if no newline has been written yet. */
export function readFirstLine(path: string): string | null {
  const CHUNK = 64 * 1024;
  let pos = 0;
  let acc = Buffer.alloc(0);
  for (let i = 0; i < 64; i++) {
    const chunk = readRange(path, pos, pos + CHUNK);
    if (!chunk || chunk.length === 0) return null;
    acc = Buffer.concat([acc, chunk]);
    const idx = acc.indexOf(NL);
    if (idx >= 0) return acc.subarray(0, idx).toString('utf8');
    pos += chunk.length;
    if (chunk.length < CHUNK) return null;
  }
  return null;
}

/**
 * Follow every accepted *.jsonl file under `dir`: files that exist at start are
 * tailed from their current end; files created later are read from the start.
 */
export function followDir(dir: string, opts: FollowOptions, onLine: (ev: FollowEvent) => void): Follower {
  const files = new Map<string, FileState>();
  let closed = false;
  let initialized = false;
  let watcher: FSWatcher | null = null;
  let checking = false;
  let pending = false;
  // Only files that exist when we start are tailed from their end; if the directory itself
  // appears later, everything in it is new to us.
  const startedWithDir = existsSync(dir);

  function emitLines(path: string, st: FileState, fresh: Buffer): void {
    const data = st.carry.length ? Buffer.concat([st.carry, fresh]) : fresh;
    const lastNl = data.lastIndexOf(NL);
    if (lastNl < 0) {
      st.carry = data;
      return;
    }
    st.carry = Buffer.from(data.subarray(lastNl + 1));
    const complete = data.subarray(0, lastNl).toString('utf8');
    for (const line of complete.split('\n')) {
      if (line.length > 0) onLine({ file: path, line });
    }
  }

  function readFile(path: string, st: FileState): void {
    if (st.accepted === false) return;
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      return;
    }
    if (size < st.offset) {
      // truncated or replaced: start over
      st.offset = 0;
      st.carry = Buffer.alloc(0);
    }
    if (size === st.offset) return;
    const fresh = readRange(path, st.offset, size);
    if (!fresh) return;
    st.offset += fresh.length;

    if (st.accepted === null) {
      let first: string | null;
      if (st.preexisting) {
        first = readFirstLine(path);
      } else {
        const data = st.carry.length ? Buffer.concat([st.carry, fresh]) : fresh;
        const idx = data.indexOf(NL);
        first = idx >= 0 ? data.subarray(0, idx).toString('utf8') : null;
      }
      if (first === null) {
        // no complete first line yet; keep buffering
        st.carry = Buffer.concat([st.carry, fresh]);
        return;
      }
      st.accepted = opts.accept(path, first);
      if (!st.accepted) {
        st.carry = Buffer.alloc(0);
        return;
      }
    }
    emitLines(path, st, fresh);
  }

  function initialize(): void {
    for (const p of listJsonl(dir, opts.recursive)) {
      let size = 0;
      try {
        size = statSync(p).size;
      } catch {
        continue;
      }
      files.set(p, startedWithDir
        ? { offset: size, carry: Buffer.alloc(0), accepted: null, preexisting: true }
        : { offset: 0, carry: Buffer.alloc(0), accepted: null, preexisting: false });
    }
    initialized = true;
    try {
      watcher = watch(dir, { recursive: opts.recursive, persistent: false }, () => schedule());
      watcher.on('error', () => {
        watcher?.close();
        watcher = null;
      });
    } catch {
      watcher = null; // polling alone
    }
  }

  function check(): void {
    if (closed) return;
    if (checking) {
      pending = true;
      return;
    }
    checking = true;
    try {
      if (!initialized) {
        if (!existsSync(dir)) return;
        initialize();
      }
      for (const p of listJsonl(dir, opts.recursive)) {
        let st = files.get(p);
        if (!st) {
          st = { offset: 0, carry: Buffer.alloc(0), accepted: null, preexisting: false };
          files.set(p, st);
        }
        readFile(p, st);
      }
    } finally {
      checking = false;
      if (pending) {
        pending = false;
        schedule();
      }
    }
  }

  function schedule(): void {
    if (closed) return;
    setImmediate(check);
  }

  check();
  const timer = setInterval(check, opts.pollMs ?? 1000);
  timer.unref();

  return {
    close() {
      closed = true;
      clearInterval(timer);
      watcher?.close();
      watcher = null;
    },
  };
}
