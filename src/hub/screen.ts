import chalk from 'chalk';
import { accent, banner } from './theme.js';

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
  const line = ' ' + chalk.bold(accent('supercoder')) + chalk.dim(` ${o.version}`) + ' '.repeat(gap) + chalk.dim(right);
  // The rule picks up the accent under the name, then fades to dim.
  const ch = o.ascii ? '-' : '─';
  const lit = Math.min(o.cols, left.length);
  return `${line}\n${accent(ch.repeat(lit))}${chalk.dim(ch.repeat(o.cols - lit))}`;
}

/** A full page: clear, header, blank line, non-empty sections separated by blank lines, trailing newline. */
export function composePage(o: HeaderOpts, sections: string[]): string {
  const body = sections.filter((s) => s.trim().length > 0);
  return CLEAR_HOME + header(o) + '\n\n' + body.join('\n\n') + '\n';
}

export const TAGLINE = ' one terminal for Codex CLI, Claude Code and a local model';

/** The opening page: wordmark, tagline with the version, then the sections. Falls back to the plain header where the wordmark cannot be drawn. */
export function composeHome(o: HeaderOpts, sections: string[]): string {
  const mark = banner({ cols: o.cols, ascii: o.ascii });
  if (!mark) return composePage(o, [chalk.dim(TAGLINE), ...sections]);
  const body = sections.filter((s) => s.trim().length > 0);
  const dot = '·';
  return CLEAR_HOME + '\n' + mark + '\n' + chalk.dim(`${TAGLINE} ${dot} v${o.version}`) + '\n\n' + body.join('\n\n') + '\n\n';
}
