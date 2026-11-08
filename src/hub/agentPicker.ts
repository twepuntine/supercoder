import { select, Separator } from '@inquirer/prompts';
import chalk from 'chalk';
import type { AgentId, DetectResult, LoginStatus } from '../agents/types.js';

export interface AgentState {
  id: AgentId;
  displayName: string;
  detect: DetectResult;
  login: LoginStatus;
}

export type AgentChoice = { agent: AgentId } | { login: AgentId } | { changeProject: true } | { quit: true };

function loginLabel(s: LoginStatus): string {
  switch (s) {
    case 'logged-in':
      return chalk.green('● logged in');
    case 'logged-out':
      return chalk.yellow('○ not logged in');
    default:
      return chalk.dim('? login unknown');
  }
}

function agentLine(s: AgentState): string {
  const version = s.detect.version ? chalk.dim(` ${s.detect.version}`) : '';
  if (!s.detect.installed) return `${s.displayName.padEnd(12)} ${chalk.red('✗ not installed')}`;
  return `${s.displayName.padEnd(12)}${version.padEnd(12)} ${loginLabel(s.login)}`;
}

export async function pickAgent(states: AgentState[], projectLabel: string): Promise<AgentChoice> {
  const choices: (Separator | { name: string; value: string; disabled?: boolean | string })[] = states.map((s) => ({
    name: agentLine(s),
    value: `agent:${s.id}`,
    // the label already says "not installed"; `true` keeps inquirer from appending its own tag
    disabled: s.detect.installed ? false : true,
  }));
  const loggedOut = states.filter((s) => s.detect.installed && s.login !== 'logged-in');
  choices.push(new Separator());
  if (loggedOut.length) choices.push({ name: 'Log in to an agent', value: 'login' });
  choices.push({ name: 'Change project', value: 'project' });
  choices.push({ name: 'Quit', value: 'quit' });

  const answer = await select({ message: `${projectLabel} — pick an agent`, choices, pageSize: 12 });
  if (answer === 'quit') return { quit: true };
  if (answer === 'project') return { changeProject: true };
  if (answer === 'login') {
    const which = await select({
      message: 'Log in to',
      choices: loggedOut.map((s) => ({ name: s.displayName, value: s.id })),
    });
    return { login: which };
  }
  const id = answer.slice('agent:'.length) as AgentId;
  const state = states.find((s) => s.id === id)!;
  if (state.login === 'logged-out') return { login: id };
  return { agent: id };
}
