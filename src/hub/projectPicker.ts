import { input, select } from '@inquirer/prompts';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import chalk from 'chalk';
import { projectKey } from '../store/projectKey.js';

const run = promisify(execFile);

export type ProjectChoice = { dir: string } | { quit: true };

function expandHome(p: string): string {
  return p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export async function pickProject(recent: string[]): Promise<ProjectChoice> {
  const choices: { name: string; value: string; description?: string }[] = [
    { name: 'Existing project', value: 'existing', description: 'Point me at a folder' },
    { name: 'New project', value: 'new', description: 'Create a folder and git init it' },
  ];
  const existing = recent.filter(isDir);
  if (existing.length) {
    choices.push({ name: chalk.dim('── recent ──'), value: '__sep__' });
    for (const r of existing) choices.push({ name: `${basename(r)}  ${chalk.dim(r)}`, value: `recent:${r}` });
  }
  choices.push({ name: 'Quit', value: 'quit' });

  const answer = await select({
    message: 'What are we working on?',
    choices: choices.map((c) => (c.value === '__sep__' ? { ...c, disabled: true } : c)),
    pageSize: 14,
  });

  if (answer === 'quit') return { quit: true };
  if (answer.startsWith('recent:')) return { dir: projectKey(answer.slice('recent:'.length)) };

  if (answer === 'existing') {
    const path = await input({
      message: 'Project folder',
      default: process.cwd(),
      validate: (v) => (isDir(expandHome(v.trim())) ? true : 'That folder does not exist'),
    });
    return { dir: projectKey(expandHome(path.trim())) };
  }

  // new project
  const name = await input({
    message: 'Project name',
    validate: (v) => (/^[^/\\\s][^/\\]*$/.test(v.trim()) ? true : 'Use a plain folder name (no slashes)'),
  });
  const defaultParent = existing.length ? dirname(existing[0]) : join(homedir(), 'Projects');
  const parent = await input({
    message: 'Create it inside',
    default: defaultParent,
    validate: (v) => (v.trim().length ? true : 'Required'),
  });
  const dir = resolve(expandHome(parent.trim()), name.trim());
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
