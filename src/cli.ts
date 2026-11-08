#!/usr/bin/env node
import { select } from '@inquirer/prompts';
import chalk from 'chalk';
import { basename } from 'node:path';
import { claudeAdapter } from './agents/claude.js';
import { codexAdapter } from './agents/codex.js';
import { defaultExec } from './agents/exec.js';
import type { AgentAdapter } from './agents/types.js';
import { paths } from './config.js';
import { pickAgent, type AgentState } from './hub/agentPicker.js';
import { pickProject } from './hub/projectPicker.js';
import { renderComparison, renderSessionBlock } from './hub/summary.js';
import { sessionCost } from './metrics/cost.js';
import { loadPricing } from './metrics/pricing.js';
import { runInPty } from './pty/runner.js';
import { runAgentSession } from './session.js';
import { SessionIndex } from './store/index.js';
import { loadRecent, pushRecent } from './store/projects.js';

const adapters: AgentAdapter[] = [claudeAdapter, codexAdapter];
const out = (s = '') => process.stdout.write(s + '\n');

async function agentStates(): Promise<AgentState[]> {
  return Promise.all(
    adapters.map(async (a) => {
      const detect = await a.detect(defaultExec);
      const login = detect.installed ? await a.loginStatus(defaultExec) : ('unknown' as const);
      return { id: a.id, displayName: a.displayName, detect, login };
    }),
  );
}

async function main(): Promise<void> {
  const pricing = loadPricing(paths().pricing);
  const index = new SessionIndex({ cachePath: paths().index, adapters, pricing });
  await index.load();

  out();
  out(chalk.bold(' supercoder') + chalk.dim('  — one terminal for Codex CLI and Claude Code, with the meter running'));
  out();

  project: for (;;) {
    const picked = await pickProject(loadRecent(paths().projects));
    if ('quit' in picked) return;
    const dir = picked.dir;
    pushRecent(paths().projects, dir);
    const label = basename(dir);

    // History indexing runs while the agent menu is up; the first scan can take a few seconds.
    let refreshing: Promise<void> = index.refresh(dir).then(() => index.save()).catch(() => undefined);

    for (;;) {
      const choice = await pickAgent(await agentStates(), label);
      if ('quit' in choice) return;
      if ('changeProject' in choice) continue project;
      if ('history' in choice || 'price' in choice) continue; // wired in the next task

      if ('login' in choice) {
        const adapter = adapters.find((a) => a.id === choice.login)!;
        const cmd = adapter.loginCommand();
        out(chalk.dim(`\n running: ${cmd.cmd} ${cmd.args.join(' ')}\n`));
        await runInPty({ cmd: cmd.cmd, args: cmd.args, cwd: dir, meter: false }).exited;
        continue;
      }

      const agent = adapters.find((a) => a.id === choice.agent)!;
      for (;;) {
        const result = await runAgentSession(agent, dir, pricing);

        await refreshing;
        index.markViaHub(result.files);
        await index.refresh(dir);
        await index.save();

        out();
        const ropts = { ascii: false, cols: process.stdout.columns || 80, pricing, asOf: null, now: new Date() };
        out(renderSessionBlock(agent.id, result.metrics, result.elapsedMs, sessionCost(pricing, result.metrics), null, ropts));
        out();
        out(chalk.bold(` ${label}`) + chalk.dim('  — every session logged for this folder'));
        out(renderComparison(index.totalsByAgent(dir), index.unpricedModels(dir), ropts));
        out();

        const next = await select({
          message: 'Next',
          choices: [
            { name: `Run ${agent.displayName} again`, value: 'again' },
            { name: 'Switch agent', value: 'switch' },
            { name: 'Change project', value: 'project' },
            { name: 'Quit', value: 'quit' },
          ],
        });
        if (next === 'quit') return;
        if (next === 'project') continue project;
        if (next === 'switch') {
          refreshing = Promise.resolve();
          break;
        }
        // 'again': loop with the same agent
      }
    }
  }
}

// Ctrl-C belongs to the agent (forwarded as a keystroke) or to a prompt (ExitPromptError);
// a stray one arriving between the two must not take the hub down with the summary unprinted.
process.on('SIGINT', () => undefined);

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    // Ctrl-C inside a prompt is a normal way to leave.
    if (err instanceof Error && err.name === 'ExitPromptError') process.exit(0);
    process.stderr.write(`${chalk.red('supercoder:')} ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
