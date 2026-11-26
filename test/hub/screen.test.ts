import { describe, expect, it } from 'vitest';
import { ENTER_ALT, LEAVE_ALT, CLEAR_HOME, composeHome, composePage, header } from '../../src/hub/screen.js';

// eslint-disable-next-line no-control-regex
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

describe('alt-screen sequences', () => {
  it('enter and leave are the standard xterm sequences', () => {
    expect(ENTER_ALT).toBe('\x1b[?1049h\x1b[H\x1b[2J');
    expect(LEAVE_ALT).toBe('\x1b[?1049l');
    expect(CLEAR_HOME).toBe('\x1b[H\x1b[2J');
  });
});

describe('header', () => {
  it('shows the app name and version, the project on the right, and a rule exactly cols wide', () => {
    const lines = strip(header({ version: '0.2.0', project: 'sc-e2e', cols: 80, ascii: false })).split('\n');
    expect(lines.length).toBe(2);
    expect(lines[0].length).toBe(80);
    expect(lines[0]).toMatch(/^ supercoder 0\.2\.0\s+sc-e2e $/);
    expect(lines[1]).toBe('─'.repeat(80));
  });
  it('omits the project when there is none and uses ascii glyphs on request', () => {
    const lines = strip(header({ version: '0.2.0', project: null, cols: 40, ascii: true })).split('\n');
    expect(lines[0]).toMatch(/^ supercoder 0\.2\.0\s+$/);
    expect(lines[1]).toBe('-'.repeat(40));
  });
  it('truncates a long project path from the left', () => {
    const lines = strip(header({ version: '0.2.0', project: '/a/very/long/path/to/some/project/folder/name', cols: 50, ascii: false })).split('\n');
    expect(lines[0].length).toBe(50);
    expect(lines[0]).toMatch(/ …\S*folder\/name $/);
  });
});

describe('composeHome', () => {
  it('opens with the wordmark, the tagline with the version, then the sections', () => {
    const page = composeHome({ version: '0.3.0', project: null, cols: 80, ascii: false }, ['strip', 'chips']);
    expect(page.startsWith(CLEAR_HOME)).toBe(true);
    const lines = strip(page.slice(CLEAR_HOME.length)).split('\n');
    expect(lines[0]).toBe('');
    expect(lines[1]).toContain('█▀ █ █');
    expect(lines[2]).toContain('▄█ █▄█');
    expect(lines[3]).toBe(' one terminal for Codex CLI, Claude Code and a local model · v0.3.0');
    expect(lines.slice(4)).toEqual(['', 'strip', '', 'chips', '', '']); // a blank line before the menu
  });
  it('falls back to the plain header where the wordmark cannot be drawn', () => {
    const narrow = composeHome({ version: '0.3.0', project: null, cols: 30, ascii: false }, ['strip']);
    expect(narrow).toBe(composePage({ version: '0.3.0', project: null, cols: 30, ascii: false }, [' one terminal for Codex CLI, Claude Code and a local model', 'strip']));
    const ascii = strip(composeHome({ version: '0.3.0', project: null, cols: 80, ascii: true }, ['strip']));
    expect(ascii).toMatch(/^[\x20-\x7e\n\x1b[\]HJ0-9;]*$/);
    expect(ascii).toContain(' supercoder 0.3.0');
  });
});

describe('header colour', () => {
  it('keeps exactly the same text and width as before', () => {
    const lines = strip(header({ version: '0.3.0', project: 'app', cols: 60, ascii: false })).split('\n');
    expect(lines[0]).toMatch(/^ supercoder 0\.3\.0\s+app $/);
    expect(lines[0].length).toBe(60);
    expect(lines[1]).toBe('─'.repeat(60));
  });
});

describe('composePage', () => {
  it('starts with clear+home, then the header, a blank line, and the sections separated by blank lines', () => {
    const page = composePage({ version: '0.2.0', project: 'p', cols: 60, ascii: false }, ['first section', 'second\nsection']);
    expect(page.startsWith(CLEAR_HOME)).toBe(true);
    const body = strip(page.slice(CLEAR_HOME.length)).split('\n');
    expect(body[0]).toMatch(/^ supercoder/);
    expect(body[1]).toBe('─'.repeat(60));
    expect(body[2]).toBe('');
    expect(body[3]).toBe('first section');
    expect(body[4]).toBe('');
    expect(body[5]).toBe('second');
    expect(body[6]).toBe('section');
    expect(page.endsWith('\n')).toBe(true);
  });
  it('skips empty sections', () => {
    const body = strip(composePage({ version: '0.2.0', project: null, cols: 60, ascii: false }, ['', 'only'])).split('\n');
    expect(body.filter((l) => l === 'only').length).toBe(1);
    expect(body.filter((l) => l === '').length).toBe(2); // one after the header rule, one trailing
  });
});
