import { input, search, select, Separator } from '@inquirer/prompts';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import chalk from 'chalk';
import { projectKey } from '../store/projectKey.js';
import { dirCandidates, expandHome } from './pathComplete.js';

const run = promisify(execFile);

export type ProjectChoice = { dir: string } | { quit: true };

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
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

export async function pickProject(recent: string[]): Promise<ProjectChoice> {
  const existing = recent.filter(isDir);
  const choices: (Separator | { name: string; value: string; description?: string })[] = [
    { name: 'Existing project', value: 'existing', description: 'Point me at a folder (Tab completes paths)' },
    { name: 'New project', value: 'new', description: 'Create a folder and git init it' },
  ];
  if (existing.length) {
    choices.push(new Separator(chalk.dim('── recent ──')));
    for (const r of existing) choices.push({ name: `${basename(r)}  ${chalk.dim(r)}`, value: `recent:${r}` });
  }
  choices.push(new Separator());
  choices.push({ name: 'Quit', value: 'quit' });

  const answer = await select({ message: 'What are we working on?', choices, pageSize: 14 });

  if (answer === 'quit') return { quit: true };
  if (answer.startsWith('recent:')) return { dir: projectKey(answer.slice('recent:'.length)) };

  if (answer === 'existing') {
    return { dir: await pickFolder('Project folder', process.cwd()) };
  }

  // new project
  const name = await input({
    message: 'Project name',
    validate: (v) => (/^[^/\\\s][^/\\]*$/.test(v.trim()) ? true : 'Use a plain folder name (no slashes)'),
  });
  const defaultParent = existing.length ? dirname(existing[0]) : join(homedir(), 'Projects');
  const parent = await pickFolder('Create it inside', defaultParent);
  const dir = resolve(parent, name.trim());
  if (existsSync(dir)) {
    if (!isDir(dir)) throw new Error(`${dir} exists and is not a folder`);
  } else {
    mkdirSync(dir, { recursive: true });
  }
  if (!existsSync(join(dir, '.git'))) {
    try {
      await run('git', ['init', '-q'], { cwd: dir });
    } catch {
      process.stdout.write(chalk.yellow('  (git init failed; continuing without a repo)\n'));
    }
  }
  return { dir: projectKey(dir) };
}
