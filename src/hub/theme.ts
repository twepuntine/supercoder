import chalk from 'chalk';
import type { AgentId } from '../agents/types.js';
import { glyphs } from '../pty/statusLine.js';
import type { AgentState } from './agentPicker.js';

/** The hub's one accent, and the colour the wordmark fades into. */
export const ACCENT = '#ffa41c';
export const ACCENT_END = '#ff4d6d';
/** Each agent keeps one colour wherever its name appears. */
export const AGENT_COLORS: Record<AgentId, string> = { claude: '#e8825a', codex: '#5cc8ff', local: '#8fe388' };

export const accent = (s: string): string => chalk.hex(ACCENT)(s);
export const agentColor = (id: AgentId, s: string): string => chalk.hex(AGENT_COLORS[id])(s);

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
function mix(a: string, b: string, t: number): string {
  const [x, y] = [rgb(a), rgb(b)];
  return '#' + x.map((v, i) => Math.round(v + (y[i]! - v) * t).toString(16).padStart(2, '0')).join('');
}

// "SUPERCODER" in a two-row block font; one string per letter and row.
const LETTERS: Record<string, [string, string]> = {
  S: ['█▀', '▄█'],
  U: ['█ █', '█▄█'],
  P: ['█▀█', '█▀▀'],
  E: ['█▀▀', '██▄'],
  R: ['█▀█', '█▀▄'],
  C: ['█▀▀', '█▄▄'],
  O: ['█▀█', '█▄█'],
  D: ['█▀▄', '█▄▀'],
};
const WORDMARK: [string, string] = [0, 1].map((row) => ' ' + [...'SUPERCODER'].map((ch) => LETTERS[ch]![row]).join(' ')) as [string, string];
const WORDMARK_WIDTH = WORDMARK[0].length;

/** The wordmark with the first `lit` columns in the accent gradient and the rest dim. */
function paintWordmark(lit: number): string {
  return WORDMARK.map((row) =>
    [...row]
      .map((ch, i) => (ch === ' ' ? ch : i < lit ? chalk.hex(mix(ACCENT, ACCENT_END, i / (WORDMARK_WIDTH - 1)))(ch) : chalk.dim(ch)))
      .join(''),
  ).join('\n');
}

const fitsBanner = (o: { cols: number; ascii: boolean }) => !o.ascii && o.cols >= WORDMARK_WIDTH + 1;

/** The opening wordmark, or null where it cannot be drawn (ASCII mode, narrow terminal). */
export function banner(o: { cols: number; ascii: boolean }): string | null {
  return fitsBanner(o) ? paintWordmark(WORDMARK_WIDTH) : null;
}

/** A short left-to-right reveal of the wordmark; the last frame is the finished banner. Empty when there is no banner. */
export function bannerFrames(o: { cols: number; ascii: boolean }): string[] {
  if (!fitsBanner(o)) return [];
  const steps = 6;
  return Array.from({ length: steps }, (_, k) => paintWordmark(Math.ceil((WORDMARK_WIDTH * (k + 1)) / steps)));
}

/** "/Users/me/Projects/app" → "~/Projects/app". */
export function tildePath(path: string, home: string): string {
  if (path === home) return '~';
  return home && path.startsWith(home.endsWith('/') ? home : home + '/') ? '~' + path.slice(home.length) : path;
}

/** "2h ago", "3d ago", "just now". */
export function agoShort(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export interface HomeStripInput {
  last: { project: string; agent: AgentId; model: string | null; agoMs: number } | null;
  todaySessions: number;
  /** Already formatted, e.g. "~$4.20". */
  today: string;
  week: string;
  ascii: boolean;
}

/** Two lines under the wordmark: where you left off, and what today and the last 7 days cost. */
export function homeStrip(i: HomeStripInput): string {
  const dot = glyphs(i.ascii).dot;
  if (!i.last) return chalk.dim(i.ascii ? ' no sessions yet - pick a project to start one' : ' no sessions yet — pick a project to start one');
  const label = (s: string) => chalk.dim(` ${s.padEnd(15)}`);
  const parts = [chalk.bold(i.last.project), agentColor(i.last.agent, i.last.agent), ...(i.last.model ? [i.last.model] : []), chalk.dim(agoShort(i.last.agoMs))];
  const sessions = `${i.todaySessions} session${i.todaySessions === 1 ? '' : 's'}`;
  return [
    label('last session') + parts.join(chalk.dim(` ${dot} `)),
    label('today') + `${sessions}${chalk.dim(` ${dot} `)}${accent(i.today)}` + chalk.dim('   7 days ') + i.week,
  ].join('\n');
}

/** One line of agent states for the opening page: "● Claude Code 2.1.332   ○ Codex CLI not logged in   ○ Local model not set up". */
export function agentChips(states: AgentState[], ascii: boolean): string {
  const g = glyphs(ascii);
  return (
    ' ' +
    states
      .map((s) => {
        const name = agentColor(s.id, s.displayName);
        if (!s.detect.installed) return s.id === 'local' ? `${chalk.dim(g.off)} ${name} ${chalk.dim('not set up')}` : `${chalk.red(g.bad)} ${name} ${chalk.dim('not installed')}`;
        if (s.login === 'logged-out') return `${chalk.yellow(g.off)} ${name} ${chalk.dim('not logged in')}`;
        return `${chalk.green(g.on)} ${name} ${chalk.dim(s.detect.version ?? '')}`.trimEnd();
      })
      .join('   ')
  );
}

/** One look for every menu: accent bar and cursor, bold question, quiet hints. */
export function menuTheme(ascii: boolean) {
  const g = glyphs(ascii);
  const bar = ascii ? '>' : '▍';
  return {
    prefix: { idle: accent(bar), done: chalk.dim(bar) },
    icon: { cursor: accent(g.pointer) },
    style: {
      message: (text: string) => chalk.bold(text),
      highlight: (text: string) => chalk.bold(text),
      answer: (text: string) => accent(text),
      description: (text: string) => chalk.dim(`  ${text}`),
      disabled: (text: string) => chalk.dim(text),
      keysHelpTip: (keys: [key: string, action: string][]) => chalk.dim('  ' + keys.map(([k, a]) => `${k} ${a}`).join(`  ${g.dot}  `)),
    },
  };
}
