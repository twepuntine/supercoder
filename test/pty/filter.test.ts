import { describe, expect, it } from 'vitest';
import { filterChildOutput, newFilterState, regionClear, type FilterState } from '../../src/pty/filter.js';

const f = (chunk: string, rows = 23, st: FilterState = newFilterState()) => filterChildOutput(chunk, st, { rows });

describe('filterChildOutput', () => {
  it('swallows alt-screen enter/exit in all three forms', () => {
    expect(f('a\x1b[?1049hb\x1b[?1049lc')).toBe('abc');
    expect(f('a\x1b[?47hb\x1b[?47lc')).toBe('abc');
    expect(f('a\x1b[?1047hb\x1b[?1047lc')).toBe('abc');
  });

  it('rewrites a full clear to a per-line clear of the region plus cursor home', () => {
    expect(f('\x1b[2J', 3)).toBe(regionClear(3));
    expect(regionClear(3)).toBe('\x1b[1;1H\x1b[2K\x1b[2;1H\x1b[2K\x1b[3;1H\x1b[2K\x1b[1;1H');
  });

  it('replaces a bare scroll-region reset with ours, but leaves explicit sub-regions alone', () => {
    expect(f('\x1b[r', 23)).toBe('\x1b[1;23r');
    expect(f('x\x1b[ry', 23)).toBe('x\x1b[1;23ry');
    // Codex sets a region above its composer to scroll history into; the child believes the
    // screen is rows−1 tall, so its explicit regions never reach the bar row.
    expect(f('\x1b[5;20r', 23)).toBe('\x1b[5;20r');
    expect(f('\x1b[1;23r', 23)).toBe('\x1b[1;23r');
  });

  it('passes colours, cursor moves, OSC titles and sync markers through untouched', () => {
    const s = '\x1b[31mx\x1b[0m\x1b[5;1H\x1b]0;title\x07\x1b[?2026h\x1b[?25l\x1b[J\x1b[K';
    expect(f(s)).toBe(s);
  });

  it('handles an escape sequence split across chunks', () => {
    const st = newFilterState();
    expect(f('abc\x1b[?10', 23, st)).toBe('abc');
    expect(f('49h z', 23, st)).toBe(' z');
  });

  it('handles a bare ESC at the end of a chunk', () => {
    const st = newFilterState();
    expect(f('abc\x1b', 23, st)).toBe('abc');
    expect(f('[2Jq', 3, st)).toBe(regionClear(3) + 'q');
  });

  it('flushes a held tail that turns out not to be a sequence we care about', () => {
    const st = newFilterState();
    expect(f('abc\x1b[3', 23, st)).toBe('abc');
    expect(f('1mX', 23, st)).toBe('\x1b[31mX');
  });

  it('does not hold ordinary text', () => {
    expect(f('hello world')).toBe('hello world');
  });
});
