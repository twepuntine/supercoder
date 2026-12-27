import { select, Separator } from '@inquirer/prompts';
import chalk from 'chalk';
import type { AgentId, DetectResult, LoginStatus } from '../agents/types.js';
import { agentMenuChoices, type MenuItem } from './menus.js';
import { menuTheme } from './theme.js';

export interface AgentState {
  id: AgentId;
  displayName: string;
  detect: DetectResult;
  login: LoginStatus;
}

export type AgentChoice =
  | { agent: AgentId }
  | { login: AgentId }
  | { history: true }
  | { resumeLast: AgentId }
  | { price: string }
  | { setupLocal: true }
  | { updateLocal: true }
  | { changeProject: true }
  | { quit: true };

/** MenuItem[] → what @inquirer/select wants. */
export function toInquirerChoices(items: MenuItem[]): (Separator | { name: string; value: string; description?: string; disabled?: boolean })[] {
  return items.map((it) =>
    it.kind === 'sep'
      ? new Separator(it.label ? chalk.dim(`── ${it.label} ──`) : chalk.dim('──'))
      : { name: it.name, value: it.value, ...(it.description ? { description: it.description } : {}), ...(it.disabled ? { disabled: true } : {}) },
  );
}

export async function pickAgent(
  states: AgentState[],
  projectLabel: string,
  opts: { unpriced: string[]; hasHistory: boolean; ascii: boolean; resumable?: AgentId[]; localNotice?: string | null } = { unpriced: [], hasHistory: false, ascii: false },
): Promise<AgentChoice> {
  const { items, banner } = agentMenuChoices({ states, ...opts });
  if (banner) process.stdout.write(banner + '\n');
  const answer = await select({ message: `${projectLabel} — pick an agent`, choices: toInquirerChoices(items), pageSize: 15, theme: menuTheme(opts.ascii) });
  return toAgentChoice(answer, states);
}

/** A menu value → what the hub should do. */
export function toAgentChoice(answer: string, states: AgentState[]): AgentChoice {
  if (answer === 'quit') return { quit: true };
  if (answer === 'setup-local') return { setupLocal: true };
  if (answer === 'update-local') return { updateLocal: true };
  if (answer === 'project') return { changeProject: true };
  if (answer === 'history') return { history: true };
  if (answer.startsWith('resume:')) return { resumeLast: answer.slice('resume:'.length) as AgentId };
  if (answer.startsWith('price:')) return { price: answer.slice('price:'.length) };
  const id = answer.slice('agent:'.length) as AgentId;
  const state = states.find((s) => s.id === id)!;
  if (state.login === 'logged-out') return { login: id };
  return { agent: id };
}
