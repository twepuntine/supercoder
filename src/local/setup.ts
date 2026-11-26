import chalk from 'chalk';
import { validateLocalArgs } from '../agents/local.js';
import { DISK_HEADROOM_GB, contextFor, derivedTag, findModel, type LocalModel } from './catalog.js';
import { checkHost, renderChecks, type EligibleModel, type HostFacts } from './hostCheck.js';
import { installCommand, modelfile, type ServerHandle } from './ollama.js';
import type { LocalState } from './state.js';

/** Everything setup does to the machine or the screen, injected so the flow itself can be tested. */
export interface SetupDeps {
  gather(): Promise<HostFacts>;
  catalog: LocalModel[];
  /** Draw a section on the setup page. */
  show(text: string): void;
  /** Model menu; null = Back. */
  choose(models: EligibleModel[]): Promise<LocalModel | null>;
  /** The only choice on a failed check or a failed step. */
  back(): Promise<void>;
  confirm(message: string): Promise<boolean>;
  /** Run a command in the terminal so the user sees it; resolves its exit code. */
  run(cmd: string, args: string[]): Promise<number>;
  hasBrew(): Promise<boolean>;
  ensureServer(): Promise<ServerHandle>;
  /** Write the Modelfile somewhere outside the project; returns its path. */
  writeModelfile(text: string): string;
  smokeTest(tag: string): Promise<{ ok: true } | { ok: false; error: string }>;
  save(model: string, context: number): void;
  platform: string;
  ascii: boolean;
}

export type SetupStep = 'install' | 'server' | 'disk' | 'download' | 'create' | 'test';

export type SetupResult =
  | { status: 'done'; model: string }
  | { status: 'blocked' }
  | { status: 'cancelled' }
  | { status: 'failed'; step: SetupStep; error: string };

export const BLOCKED_TEXT = 'This machine does not meet the minimum requirements, so nothing was installed.';
export const SEPARATE_HOME_TEXT = 'Local sessions use their own Codex settings: your Codex plugins, MCP servers and global instructions are not available in them.';

/**
 * Check the host, then install Ollama if needed, download the model, build the hub's fixed-context
 * tag and prove the model answers. Nothing is installed or downloaded unless the check passes.
 */
export async function runSetup(d: SetupDeps): Promise<SetupResult> {
  const facts = await d.gather();
  const result = checkHost(facts, d.catalog);
  d.show(chalk.bold(' Local model — checking this machine') + '\n\n' + renderChecks(result, { ascii: d.ascii }));
  if (!result.ok) {
    d.show(chalk.yellow(` ${BLOCKED_TEXT}`));
    await d.back();
    return { status: 'blocked' };
  }

  const model = await d.choose(result.eligible);
  if (!model) return { status: 'cancelled' };

  if (!facts.ollama.installed) {
    const install = installCommand({ platform: d.platform, hasBrew: await d.hasBrew() });
    const note = install.startsService ? ' This is Ollama\'s own installer; it also sets Ollama up so that it runs in the background from now on.' : '';
    if (!(await d.confirm(`Ollama is not installed. Install it now with:  ${install.display}  ?${note}`))) return { status: 'cancelled' };
    const code = await d.run(install.cmd, install.args);
    if (code !== 0) return { status: 'failed', step: 'install', error: `the installer exited with code ${code}` };
  }

  const server = await d.ensureServer();
  if (!server.ok) return { status: 'failed', step: 'server', error: server.error };
  try {
    if (!facts.downloadedTags.includes(model.tag)) {
      // Something else may have filled the disk since the check.
      const now = await d.gather();
      const need = model.downloadGb + DISK_HEADROOM_GB;
      if (now.freeDiskGb === null || now.freeDiskGb < need) {
        return { status: 'failed', step: 'disk', error: `${model.tag} needs ${need} GB free; ${now.freeDiskGb === null ? 'free space could not be read' : `${Math.floor(now.freeDiskGb)} GB is free`}` };
      }
      const code = await d.run('ollama', ['pull', model.tag]);
      if (code !== 0) return { status: 'failed', step: 'download', error: `the download stopped (exit code ${code}); run setup again to resume it` };
    }
    const tag = derivedTag(model.tag);
    const context = contextFor(model, result.usableMemGb);
    const built = await d.run('ollama', ['create', tag, '-f', d.writeModelfile(modelfile(model, context))]);
    if (built !== 0) return { status: 'failed', step: 'create', error: `ollama create exited with code ${built}` };
    const test = await d.smokeTest(tag);
    if (!test.ok) return { status: 'failed', step: 'test', error: test.error };
    d.save(model.tag, context);
    d.show(chalk.green(` ${model.tag} is ready.`) + '\n' + chalk.dim(` ${SEPARATE_HOME_TEXT}`));
    return { status: 'done', model: model.tag };
  } finally {
    server.stop();
  }
}

/** One line for the agent page after setup returns. */
export function setupResultLine(r: SetupResult): string | null {
  switch (r.status) {
    case 'done':
      return chalk.green(` Local model ready: ${r.model}`) + '\n' + chalk.dim(` ${SEPARATE_HOME_TEXT}`);
    case 'failed':
      return chalk.red(` Local model setup stopped at "${r.step}": ${r.error}`);
    default:
      return null;
  }
}

/** What must hold right before a local launch. On success the caller owns `server.stop()`. */
export async function preflightLocal(d: {
  remoteHost: string | null;
  state: LocalState | null;
  catalog: LocalModel[];
  ensureServer(): Promise<ServerHandle>;
  listTags(): Promise<string[] | null>;
  extraArgs: string[];
  /** Create the local Codex home; Codex exits at once when CODEX_HOME names a folder that does not exist. */
  prepareHome(): void;
}): Promise<{ ok: true; server: Extract<ServerHandle, { ok: true }> } | { ok: false; notice: string }> {
  if (d.remoteHost) return { ok: false, notice: `Ollama is set to a remote host (OLLAMA_HOST=${d.remoteHost}); a local session must stay on this machine` };
  const model = d.state ? findModel(d.catalog, d.state.model) : null;
  if (!model) return { ok: false, notice: 'Local model is not set up; choose "Set up local model…"' };
  const bad = validateLocalArgs(d.extraArgs);
  if (bad) return { ok: false, notice: bad };
  const server = await d.ensureServer();
  if (!server.ok) return { ok: false, notice: server.error };
  const tags = await d.listTags();
  if (!tags || !tags.includes(derivedTag(model.tag))) {
    server.stop();
    return { ok: false, notice: `${model.tag} is no longer in Ollama; choose "Change local model…" to set it up again` };
  }
  d.prepareHome();
  return { ok: true, server };
}
