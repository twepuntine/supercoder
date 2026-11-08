import chalk from 'chalk';

/** Switch to the alternate screen buffer and clear it; the user's shell scrollback is untouched. */
export const ENTER_ALT = '\x1b[?1049h\x1b[H\x1b[2J';
/** Back to the normal screen, exactly as it was before ENTER_ALT. */
export const LEAVE_ALT = '\x1b[?1049l';
export const CLEAR_HOME = '\x1b[H\x1b[2J';

export interface HeaderOpts {
  version: string;
  project: string | null;
  cols: number;
  ascii: boolean;
}

function truncateLeft(s: string, max: number): string {
  if (s.length <= max) return s;
  return '…' + s.slice(s.length - (max - 1));
}

/** Two lines: " supercoder <version>        <project> " and a full-width rule. */
export function header(o: HeaderOpts): string {
  const left = ` supercoder ${o.version}`;
  const right = o.project ? truncateLeft(o.project, Math.max(8, o.cols - left.length - 3)) + ' ' : '';
  const gap = Math.max(1, o.cols - left.length - right.length);
  const line = chalk.bold(left) + ' '.repeat(gap) + chalk.dim(right);
  const rule = (o.ascii ? '-' : '─').repeat(o.cols);
  return `${line}\n${chalk.dim(rule)}`;
}

/** A full page: clear, header, blank line, non-empty sections separated by blank lines, trailing newline. */
export function composePage(o: HeaderOpts, sections: string[]): string {
  const body = sections.filter((s) => s.trim().length > 0);
  return CLEAR_HOME + header(o) + '\n\n' + body.join('\n\n') + '\n';
}
