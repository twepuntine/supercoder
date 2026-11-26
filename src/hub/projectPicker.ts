import { input, search, select } from '@inquirer/prompts';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import chalk from 'chalk';
import { menuTheme } from './theme.js';
import { projectKey } from '../store/projectKey.js';
import { toInquirerChoices } from './agentPicker.js';
import { projectMenuChoices } from './menus.js';
import { dirCandidates, expandHome } from './pathComplete.js';

const run = promisify(execFile);

export type ProjectChoice = { dir: string } | { quit: true };

export interface ProjectPickerOptions {
  recent: string[];
  cwd: string;
  cwdIsProject: boolean;
  defaultParent: string;
  ascii: boolean;
}

export function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** A folder "looks like a project" when it is a git repo or one of the recents. */
export function looksLikeProject(dir: string, recent: string[]): boolean {
  const key = projectKey(dir);
  return existsSync(join(key, '.git')) || recent.some((r) => projectKey(r) === key);
}

/**
 * Ask for an existing folder. Type a path; matching directories are listed as you go,
 * Tab completes the highlighted one (and a trailing slash descends into it), Enter accepts.
 */
export async function pickFolder(message: string, defaultDir?: string): Promise<string> {
  type Choice = { name: string; value: string; description?: string; disabled?: boolean };
  const answer = await search<string>({
    message,
    pageSize: 10,
    source: async (term) => {
      const typed = (term ?? '').trim();
      const choices: Choice[] = [];
      if (!typed) {
        if (defaultDir && isDir(defaultDir)) choices.push({ name: defaultDir, value: defaultDir, description: 'Enter to use this folder, or start typing a path (~ works, Tab completes)' });
        else choices.push({ name: chalk.dim('type a path — ~ works, Tab completes'), value: '', disabled: true });
        return choices;
      }
      const typedAbs = resolve(expandHome(typed));
      if (isDir(typedAbs)) choices.push({ name: typed, value: typedAbs, description: 'Enter to use this folder' });
      for (const c of dirCandidates(typed)) {
        if (c.replace(/\/$/, '') === typedAbs) continue;
        choices.push({ name: c, value: c, description: chalk.dim('Tab to complete, Enter to pick') });
      }
      if (!choices.length) choices.push({ name: chalk.dim('no matching folder'), value: '', disabled: true });
      return choices;
    },
    validate: (value) => (isDir(value) ? true : 'That folder does not exist'),
  });
  return projectKey(answer.replace(/\/$/, ''));
}

export async function pickProject(optsOrRecent: ProjectPickerOptions | string[]): Promise<ProjectChoice> {
  const opts: ProjectPickerOptions = Array.isArray(optsOrRecent)
    ? { recent: optsOrRecent, cwd: process.cwd(), cwdIsProject: false, defaultParent: join(homedir(), 'Projects'), ascii: false }
    : optsOrRecent;
  const recent = opts.recent.map((dir) => ({ dir, exists: isDir(dir) }));
  const items = projectMenuChoices({ cwd: projectKey(opts.cwd), cwdIsProject: opts.cwdIsProject, recent, ascii: opts.ascii });
  const answer = await select({ message: 'What are we working on?', choices: toInquirerChoices(items), pageSize: 14, theme: menuTheme(opts.ascii) });

  if (answer === 'quit') return { quit: true };
  if (answer.startsWith('dir:')) return { dir: projectKey(answer.slice('dir:'.length)) };
  if (answer === 'existing') return { dir: await pickFolder('Project folder', process.cwd()) };

  // new project
  const name = await input({
    message: 'Project name',
    validate: (v) => (/^[^/\\\s][^/\\]*$/.test(v.trim()) ? true : 'Use a plain folder name (no slashes)'),
  });
  const existing = recent.filter((r) => r.exists).map((r) => r.dir);
  const parent = await pickFolder('Create it inside', isDir(opts.defaultParent) ? opts.defaultParent : existing.length ? resolve(existing[0], '..') : homedir());
  const dir = resolve(expandHome(parent), name.trim());
  if (existsSync(dir)) {
    if (!isDir(dir)) throw new Error(`${dir} exists and is not a folder`);
  } else {
    mkdirSync(dir, { recursive: true });
  }
  let gitNote = 'already a git repo';
  if (!existsSync(join(dir, '.git'))) {
    try {
      await run('git', ['init', '-q'], { cwd: dir });
      gitNote = 'git initialised';
    } catch {
      gitNote = 'git init failed; continuing without a repo';
    }
  }
  process.stdout.write(chalk.dim(` Created ${dir} (${gitNote})\n`));
  return { dir: projectKey(dir) };
}

export { basename as projectLabel };
