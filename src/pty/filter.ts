/**
 * Pure filter applied to a child's terminal output when the bottom row is reserved
 * for the meter. See the spec's "Spike result" for why each rewrite exists.
 */
export interface FilterState {
  /** A possibly-incomplete escape sequence held back until the next chunk. */
  carry: string;
}

export function newFilterState(): FilterState {
  return { carry: '' };
}

/** Clear rows 1..rows line by line and home the cursor (ED 2 bounded to the region). */
export function regionClear(rows: number): string {
  let s = '';
  for (let i = 1; i <= rows; i++) s += `\x1b[${i};1H\x1b[2K`;
  return s + '\x1b[1;1H';
}

export function scrollRegion(rows: number): string {
  return `\x1b[1;${rows}r`;
}

// ESC, or ESC [ with any run of parameter bytes, sitting at the very end of the chunk.
const SPLIT_TAIL = /\x1b(\[[0-9;?]*)?$/;
const ALT_SCREEN = /\x1b\[\?(?:1049|47|1047)[hl]/g;
const FULL_CLEAR = /\x1b\[2J/g;
// Only a bare reset (which means "the whole real screen") is rewritten. A child's explicit
// region (Codex scrolls history into one above its composer) is bounded by the rows−1 screen
// it believes it has, so it can never reach the bar row and must pass through unchanged.
const RESET_REGION = /\x1b\[r/g;

export function filterChildOutput(chunk: string, st: FilterState, region: { rows: number }): string {
  let s = st.carry + chunk;
  st.carry = '';
  const tail = SPLIT_TAIL.exec(s);
  if (tail) {
    st.carry = tail[0];
    s = s.slice(0, s.length - tail[0].length);
  }
  if (!s.includes('\x1b')) return s;
  return s
    .replace(ALT_SCREEN, '')
    .replace(FULL_CLEAR, () => regionClear(region.rows))
    .replace(RESET_REGION, () => scrollRegion(region.rows));
}
