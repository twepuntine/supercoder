#!/usr/bin/env node
import { confirm, select } from '@inquirer/prompts';
import chalk from 'chalk';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { claudeAdapter } from './agents/claude.js';
import { codexAdapter } from './agents/codex.js';
import { defaultExec } from './agents/exec.js';
import { localAdapter } from './agents/local.js';
import type { AgentAdapter, AgentId } from './agents/types.js';
import { helpText, parseCli } from './cliArgs.js';
import { claudeSessionsDir, codexSessionsDir, configDir, loadConfig, localCodexHome, localSessionsDir, paths, type Config } from './config.js';
import { addPriceFlow } from './hub/addPrice.js';
import { pickAgent, toInquirerChoices, type AgentChoice, type AgentState } from './hub/agentPicker.js';
import { findBusy, realProbe, staleGitLock } from './hub/busy.js';
import { AgentDetector } from './hub/detect.js';
import { busyMenuChoices, busyWarning, nextMenuChoices, pruneRecent } from './hub/menus.js';
import { isDir, looksLikeProject, pickProject } from './hub/projectPicker.js';
import { CLEAR_HOME, composeHome, composePage, ENTER_ALT, LEAVE_ALT } from './hub/screen.js';
import { agentChips, bannerFrames, homeStrip, menuTheme } from './hub/theme.js';
import { renderComparison, renderSessionBlock, renderSessions, renderWindows, type RenderOpts } from './hub/summary.js';
import { sessionCost } from './metrics/cost.js';
import { loadCatalog, loadCatalogInfo } from './local/catalog.js';
import { UPDATE_HEADING, UPDATE_SOURCE, checkForModels, updateReport } from './local/update.js';
import { gatherFacts, realFactDeps } from './local/facts.js';
import { checkHost, renderChecks } from './local/hostCheck.js';
import { ensureServer, listTags, realOllamaDeps, remoteHost, smokeTest } from './local/ollama.js';
import { BLOCKED_TEXT, preflightLocal, runSetup, setupResultLine, type SetupDeps } from './local/setup.js';
import { readLocalState, writeLocalState } from './local/state.js';
import { displayName, loadPricingInfo, type PricingTable } from './metrics/pricing.js';
import { fmtCost } from './pty/statusLine.js';
import { readFirstLine } from './metrics/tailer.js';
import { runInPty } from './pty/runner.js';
import { runAgentSession } from './session.js';
import { toCsv } from './store/export.js';
import { SessionIndex } from './store/index.js';
import { writeFileAtomic } from './store/atomicWrite.js';
import { acquireHubLock, otherLiveLocks } from './store/lock.js';
import { projectKey } from './store/projectKey.js';
import { loadRecent, pushRecent } from './store/projects.js';

const VERSION: string = (createRequire(import.meta.url)('../package.json') as { version: string }).version;
const adapters: AgentAdapter[] = [claudeAdapter, codexAdapter, localAdapter];
const write = (s: string) => process.stdout.write(s);
const out = (s = '') => write(s + '\n');
const cols = () => process.stdout.columns || 80;

class Hub {
  pricing: PricingTable;
  asOf: string | null;
  index: SessionIndex;
  readonly detector: AgentDetector;
  private fullScreen = false;
  /** Printed to the normal screen on exit, so the numbers survive in the scrollback. */
  farewell: string | null = null;
  /** Log files written by sessions this hub ran; they are not "someone else" in the busy check. */
  readonly ranFiles = new Set<string>();
  /** Releases the lock of the session currently running, if any; called on exit too. */
  releaseLock: (() => void) | null = null;
  /** Stops the Ollama server this hub started for the running local session, if any; called on exit too. */
  stopServer: (() => void) | null = null;
  /** Shown once on the next agent-menu page (why a local launch did not happen, how setup ended). */
  notice: string | null = null;

  constructor(readonly config: Config, readonly ascii: boolean, readonly agentArgs: string[]) {
    const info = loadPricingInfo(paths().pricing, loadCatalog(paths().localModels));
    if (info.warning) process.stderr.write(chalk.yellow(`supercoder: ${info.warning}\n`));
    this.pricing = info.table;
    this.asOf = info.asOf;
    this.index = new SessionIndex({ cachePath: paths().index, adapters, pricing: this.pricing });
    this.detector = new AgentDetector(adapters, defaultExec, config.detectTimeoutMs);
  }

  enterFullScreen(): void {
    if (this.fullScreen) return;
    write(ENTER_ALT);
    this.fullScreen = true;
  }

  leaveFullScreen(): void {
    if (!this.fullScreen) return;
    write(LEAVE_ALT);
    this.fullScreen = false;
  }

  /** Draw a fresh page: header plus the given sections. Prompts render underneath. */
  page(project: string | null, ...sections: string[]): void {
    write(composePage({ version: VERSION, project, cols: cols(), ascii: this.ascii }, sections));
  }

  private revealed = false;

  /** The opening page: wordmark, where you left off, and the state of each agent. The wordmark is revealed once per run. */
  async home(): Promise<void> {
    const o = { version: VERSION, project: null, cols: cols(), ascii: this.ascii };
    const detecting = this.detector.states();
    if (!this.revealed && process.stdout.isTTY && !process.env.SUPERCODER_NO_MOTION) {
      for (const frame of bannerFrames(o)) {
        write(CLEAR_HOME + '\n' + frame + '\n');
        await new Promise((r) => setTimeout(r, 35));
      }
    }
    this.revealed = true;
    const now = new Date();
    const ov = this.index.overview(now);
    const cost = (c: { usd: number | null; partial: boolean }) => fmtCost(c.usd, { partial: c.partial });
    const strip = homeStrip({
      last: ov.last
        ? {
            project: basename(ov.last.projectDir),
            agent: ov.last.agent,
            model: displayName(this.pricing, ov.last.model),
            agoMs: now.getTime() - Date.parse(ov.last.endedAt ?? ov.last.startedAt ?? now.toISOString()),
          }
        : null,
      todaySessions: ov.todaySessions,
      today: cost(ov.today),
      week: cost(ov.week),
      ascii: this.ascii,
    });
    write(composeHome(o, [strip, agentChips(await detecting, this.ascii)]));
  }

  ropts(): RenderOpts {
    return { ascii: this.ascii, cols: cols(), pricing: this.pricing, asOf: this.asOf, now: new Date() };
  }

  /** Re-read prices (after "Add a price") and rebuild the index against them. */
  async reloadPricing(): Promise<void> {
    const info = loadPricingInfo(paths().pricing, loadCatalog(paths().localModels));
    this.pricing = info.table;
    this.asOf = info.asOf;
    this.index = new SessionIndex({ cachePath: paths().index, adapters, pricing: this.pricing });
    await this.index.load();
  }

  async refresh(dir: string): Promise<void> {
    let shown = false;
    this.index.onProgress = (done, total) => {
      write(`\r\x1b[2K${chalk.dim(` indexing history… ${done}/${total} files`)}`);
      shown = true;
    };
    await this.index.refresh(dir);
    this.index.onProgress = null;
    if (shown) write('\r\x1b[2K');
    await this.index.save();
  }

  async states(force = false): Promise<AgentState[]> {
    const pending = this.detector.pending || force;
    if (pending) write(chalk.dim(' checking agents…'));
    const states = await this.detector.states(force);
    if (pending) write('\r\x1b[2K');
    return states;
  }

  /** Agents whose newest session in this folder can be reopened, with the arguments to do it. */
  resumable(dir: string): Map<AgentId, string[]> {
    const map = new Map<AgentId, string[]>();
    for (const a of adapters) {
      const file = this.index.lastSessionFile(dir, a.id);
      if (!file) continue;
      const first = readFirstLine(file);
      const args = first === null ? null : a.resumeArgs(file, first);
      if (args) map.set(a.id, args);
    }
    return map;
  }

  /** True when nothing else is working in `dir`, or the user chose to launch anyway. */
  async confirmNotBusy(dir: string): Promise<boolean> {
    const now = Date.now();
    const busy = findBusy({ dir, locksDir: paths().locks, claudeSessionsDir: claudeSessionsDir(), codexSessionsDir: codexSessionsDir(), localSessionsDir: localSessionsDir(), probe: realProbe, nowMs: now, exclude: new Set([...this.ranFiles, ...this.index.hubFiles()]) });
    if (busy.length === 0) return true;
    this.page(dir, busyWarning(busy, { nowMs: now, ascii: this.ascii }));
    const choice = await select({ message: 'Launch anyway?', choices: toInquirerChoices(busyMenuChoices()), theme: menuTheme(this.ascii) });
    return choice === 'launch';
  }

  historyBlock(dir: string): string {
    const o = this.ropts();
    return [
      chalk.bold(` ${basename(dir)}`) + chalk.dim(' — every session logged here ·') + renderWindows(this.index.windows(dir, o.now), o),
      renderComparison(this.index.totalsByAgent(dir), this.index.unpricedModels(dir), o),
    ].join('\n');
  }

  sessionsBlock(dir: string): string {
    return chalk.dim(' last 10 sessions') + '\n' + renderSessions(this.index.recentSessions(dir, 10), this.ropts());
  }
}

async function nonInteractive(hub: Hub, dir: string, mode: { history: boolean; json: boolean; export: 'csv' | 'json' | null }): Promise<void> {
  await hub.index.load();
  await hub.index.refresh(dir);
  await hub.index.save();
  if (mode.export === 'csv') return void write(toCsv(hub.index.forProject(dir)));
  if (mode.export === 'json' || mode.json) return void write(JSON.stringify(hub.index.forProject(dir), null, 2) + '\n');
  out(hub.historyBlock(dir));
  out();
  out(hub.sessionsBlock(dir));
}

type Flow = 'project' | 'agent' | 'quit';

/** The real machine behind the setup flow: prompts, the terminal, Ollama. */
function realSetupDeps(hub: Hub, dir: string): SetupDeps {
  const sections: string[] = [];
  const ollama = realOllamaDeps();
  const redraw = () => hub.page(dir, ...sections);
  return {
    gather: () => gatherFacts(realFactDeps(defaultExec)),
    catalog: loadCatalog(paths().localModels),
    show: (text) => {
      sections.push(text);
      redraw();
    },
    choose: async (models) => {
      const answer = await select({
        message: 'This machine can run',
        choices: [
          ...models.map((m, i) => ({
            name: `${m.model.tag.padEnd(18)}${m.downloaded ? 'already downloaded' : `${m.model.downloadGb} GB download`}${m.model.note ? `   ${m.model.note}` : ''}${i === 0 && models.length > 1 ? '   (recommended)' : ''}`,
            value: m.model.tag,
          })),
          { name: 'Back', value: '' },
        ],
        theme: menuTheme(hub.ascii),
      });
      return models.find((m) => m.model.tag === answer)?.model ?? null;
    },
    back: async () => {
      await select({ message: 'Nothing to do here', choices: [{ name: 'Back to the menu', value: 'back' }], theme: menuTheme(hub.ascii) });
    },
    confirm: (message) => confirm({ message, default: false }),
    run: async (cmd, args) => {
      sections.push(chalk.dim(` running: ${cmd === 'sh' ? args[args.length - 1] : [cmd, ...args].join(' ')}`));
      redraw();
      const { exitCode } = await runInPty({ cmd, args, cwd: homedir(), meter: false }).exited;
      return exitCode;
    },
    hasBrew: async () => (await defaultExec('which', ['brew'])).code === 0,
    ensureServer: () => ensureServer(ollama),
    writeModelfile: (text) => {
      const file = join(configDir(), 'Modelfile');
      writeFileAtomic(file, text);
      return file;
    },
    smokeTest: (tag) => {
      sections.push(chalk.dim(' loading the model and asking it one question…'));
      redraw();
      return smokeTest(ollama, tag);
    },
    save: (model, context) => writeLocalState(paths().local, model, new Date(), context),
    platform: process.platform,
    ascii: hub.ascii,
  };
}

async function main(hubRef: { hub: Hub | null }): Promise<void> {
  const parsed = parseCli(process.argv.slice(2), isDir);
  if (!parsed.ok) {
    process.stderr.write(`${chalk.red('supercoder:')} ${parsed.error}\n\n${helpText(VERSION)}`);
    process.exit(2);
  }
  const args = parsed.args;
  if (args.help) return void write(helpText(VERSION));
  if (args.version) return void out(VERSION);
  if (args.checkLocal) {
    // Measures only: no prompts, nothing installed or started.
    const result = checkHost(await gatherFacts(realFactDeps(defaultExec)), loadCatalog(paths().localModels));
    if (args.json) {
      out(JSON.stringify({ checks: result.checks, eligible: result.eligible, ok: result.ok }, null, 2));
    } else {
      out(renderChecks(result, { ascii: args.ascii }));
      out();
      out(result.ok ? ` This machine can run: ${result.eligible.map((e) => e.model.tag).join(', ')}` : ` ${BLOCKED_TEXT.replace(', so nothing was installed', '')}`);
    }
    process.exitCode = result.ok ? 0 : 1;
    return;
  }

  const { config, warning } = loadConfig();
  if (warning) process.stderr.write(chalk.yellow(`supercoder: ${warning}\n`));
  const hub = new Hub(config, args.ascii || config.ascii, args.agentArgs);
  hubRef.hub = hub;

  if (args.history || args.export) {
    await nonInteractive(hub, projectKey(args.dir ?? process.cwd()), { history: args.history, json: args.json, export: args.export });
    return;
  }

  await hub.index.load();
  void hub.detector.states(); // start detection now; menus show a spinner only if it is still pending
  hub.enterFullScreen();

  let dir: string | null = args.dir ? projectKey(args.dir) : null;
  let agentArg: AgentId | null = args.agent;

  for (;;) {
    if (!dir) {
      const recent = pruneRecent(paths().projects, loadRecent(paths().projects), isDir);
      await hub.home();
      const picked = await pickProject({
        recent,
        cwd: projectKey(process.cwd()),
        cwdIsProject: looksLikeProject(process.cwd(), recent),
        defaultParent: config.defaultParent,
        ascii: hub.ascii,
      });
      if ('quit' in picked) return;
      dir = picked.dir;
    }
    pushRecent(paths().projects, dir);
    const flow = await projectFlow(hub, dir, agentArg);
    agentArg = null;
    if (flow === 'quit') return;
    dir = null; // 'project': back to the project menu
  }
}

/** Everything that happens inside one project; returns when the user changes project or quits. */
async function projectFlow(hub: Hub, dir: string, agentArg: AgentId | null): Promise<Flow> {
  const label = basename(dir);
  hub.page(dir);
  await hub.refresh(dir);
  let extra: string[] = []; // sections shown once on the next agent-menu page (e.g. the sessions list)
  let pendingChoice: AgentChoice | null = null; // a follow-up picked on another page (e.g. set a model up straight after the check)

  for (;;) {
    const hasHistory = hub.index.recentSessions(dir, 1).length > 0;
    hub.farewell = hasHistory ? hub.historyBlock(dir) : null;
    if (hub.notice) {
      extra.push(hub.notice);
      hub.notice = null;
    }
    hub.page(dir, hasHistory ? hub.historyBlock(dir) : chalk.dim(' no sessions logged for this folder yet'), ...extra);
    extra = [];
    const states = await hub.states();

    let agentId: AgentId | null = null;
    if (agentArg) {
      const st = states.find((s) => s.id === agentArg)!;
      if (!st.detect.installed) {
        const a = adapters.find((x) => x.id === agentArg)!;
        extra = [agentArg === 'local' ? chalk.red(' Local model is not set up') + chalk.dim(`  ${a.installHint}`) : chalk.red(` ${st.displayName} is not installed`) + chalk.dim(`  install: ${a.installHint}`)];
        agentArg = null;
        continue;
      }
      if (st.login === 'logged-out') await loginFlow(hub, dir, agentArg);
      agentId = agentArg;
      agentArg = null;
    } else {
      const resumable = hub.resumable(dir);
      const remote = remoteHost(process.env);
      const choice: AgentChoice = pendingChoice ?? (await pickAgent(states, label, {
        unpriced: hub.index.unpricedModels(dir),
        hasHistory,
        ascii: hub.ascii,
        resumable: [...resumable.keys()],
        localNotice: remote ? `Ollama is set to a remote host (OLLAMA_HOST=${remote})` : null,
      }));
      pendingChoice = null;
      if ('quit' in choice) return 'quit';
      if ('changeProject' in choice) return 'project';
      if ('history' in choice) {
        extra = [hub.sessionsBlock(dir)];
        continue;
      }
      if ('price' in choice) {
        hub.page(dir, chalk.bold(` Add a price for ${choice.price}`));
        await addPriceFlow(choice.price, paths().pricing);
        await hub.reloadPricing();
        hub.page(dir);
        await hub.refresh(dir);
        continue;
      }
      if ('setupLocal' in choice) {
        const outcome = await runSetup(realSetupDeps(hub, dir));
        hub.notice = setupResultLine(outcome);
        await hub.states(true);
        continue;
      }
      if ('updateLocal' in choice) {
        hub.page(dir, chalk.bold(UPDATE_HEADING) + '\n' + chalk.dim(UPDATE_SOURCE), chalk.dim(' downloading the list…'));
        const result = await checkForModels({
          fetch,
          current: loadCatalogInfo(paths().localModels),
          save: (text) => writeFileAtomic(paths().localModels, text),
        });
        if (result.status === 'updated') await hub.reloadPricing(); // new models are priced at nothing from the list itself
        // The result stays on its own page until the user leaves it; the check itself is over in a moment.
        hub.page(dir, updateReport(result, { models: loadCatalog(paths().localModels), setUp: readLocalState(paths().local)?.model ?? null, platform: process.platform }));
        const next = await select({
          message: result.status === 'updated' && result.added.length ? 'Set one up?' : 'Done',
          choices: [
            ...(result.status === 'updated' && result.added.length ? [{ name: 'Choose a local model…', value: 'setup', description: 'checks this machine first' }] : []),
            ...(result.status === 'failed' ? [{ name: 'Try again', value: 'retry' }] : []),
            { name: 'Back to the menu', value: 'back' },
          ],
          theme: menuTheme(hub.ascii),
        });
        if (next === 'retry') pendingChoice = { updateLocal: true };
        if (next === 'setup') pendingChoice = { setupLocal: true };
        continue;
      }
      if ('resumeLast' in choice) {
        const result = await sessionLoop(hub, dir, choice.resumeLast, resumable.get(choice.resumeLast) ?? null);
        if (result !== 'agent') return result;
        continue;
      }
      if ('login' in choice) {
        await loginFlow(hub, dir, choice.login);
        agentId = choice.login; // launch straight after a login
      } else {
        agentId = choice.agent;
      }
    }

    const result = await sessionLoop(hub, dir, agentId);
    if (result !== 'agent') return result;
  }
}

async function loginFlow(hub: Hub, dir: string, id: AgentId): Promise<void> {
  const adapter = adapters.find((a) => a.id === id)!;
  const cmd = adapter.loginCommand();
  hub.page(dir, chalk.dim(` running: ${cmd.cmd} ${cmd.args.join(' ')}`));
  await runInPty({ cmd: cmd.cmd, args: cmd.args, cwd: dir, meter: false }).exited;
  await hub.states(true);
}

/** Run an agent, show the summary page, and handle the Next menu until the user leaves this agent. */
async function sessionLoop(hub: Hub, dir: string, startAgent: AgentId, initialResumeArgs: string[] | null = null): Promise<Flow | 'agent'> {
  let agentId = startAgent;
  let resumeArgs: string[] | null = initialResumeArgs;
  let lastSessionId: string | null = null;
  for (;;) {
    const adapter = adapters.find((a) => a.id === agentId)!;
    if (!(await hub.confirmNotBusy(dir))) return 'agent';
    if (agentId === 'local') {
      // A local session needs the model served on this machine, and arguments that keep it there.
      hub.page(dir, chalk.dim(' starting the local model…'));
      const ollama = realOllamaDeps();
      const pre = await preflightLocal({
        remoteHost: remoteHost(process.env),
        state: readLocalState(paths().local),
        catalog: loadCatalog(paths().localModels),
        ensureServer: () => ensureServer(ollama),
        listTags: () => listTags(ollama),
        extraArgs: [...hub.config.extraArgs.local, ...hub.agentArgs],
        prepareHome: () => mkdirSync(localCodexHome(), { recursive: true }),
      });
      if (!pre.ok) {
        hub.notice = chalk.red(` ${pre.notice}`);
        return 'agent';
      }
      // Another supercoder may be mid-session on the server this one started; then it is left running.
      hub.stopServer = () => {
        if (otherLiveLocks(paths().locks, 'local', realProbe).length === 0) pre.server.stop();
      };
    }
    hub.page(dir); // the agent draws over this; the meter takes the last row
    hub.releaseLock = acquireHubLock(paths().locks, dir, agentId);
    let result: Awaited<ReturnType<typeof runAgentSession>>;
    try {
      result = await runAgentSession(adapter, dir, hub.pricing, hub.config, [...(resumeArgs ?? []), ...hub.agentArgs]);
    } finally {
      hub.releaseLock();
      hub.releaseLock = null;
      hub.stopServer?.();
      hub.stopServer = null;
    }
    for (const f of result.files) hub.ranFiles.add(f);
    hub.index.markViaHub(result.files);
    hub.page(dir);
    await hub.refresh(dir);
    // A resumed session that got no new prompt writes nothing to its log; keep offering the session we came from.
    const sessionId: string | null = result.sessionId ?? (resumeArgs ? lastSessionId : null);
    const canResumeArgs = result.resumeArgs ?? resumeArgs;
    lastSessionId = sessionId;

    const o = hub.ropts();
    const sessionBlock = renderSessionBlock(agentId, result.metrics, result.elapsedMs, sessionCost(hub.pricing, result.metrics), sessionId, o);
    hub.farewell = sessionBlock + '\n\n' + hub.historyBlock(dir);
    let extra: string[] = staleGitLock(dir) ? [chalk.yellow(' .git/index.lock is present: a git command was interrupted. supercoder leaves it alone; remove it if git refuses to run.')] : [];
    const states = await hub.states();
    const me = states.find((s) => s.id === agentId)!;
    const others = states.filter((s) => s.id !== agentId);
    for (;;) {
      hub.page(dir, sessionBlock, hub.historyBlock(dir), ...extra);
      extra = [];
      const next = await select({
        message: 'Next',
        choices: toInquirerChoices(nextMenuChoices({ agent: me, others, canResume: canResumeArgs !== null, hasHistory: true })),
        pageSize: 10,
        theme: menuTheme(hub.ascii),
      });
      if (next === 'quit') return 'quit';
      if (next === 'project') return 'project';
      if (next === 'switch') return 'agent';
      if (next === 'history') {
        extra = [hub.sessionsBlock(dir)];
        continue;
      }
      if (next === 'resume') {
        resumeArgs = canResumeArgs;
      } else if (next.startsWith('other:')) {
        agentId = next.slice('other:'.length) as AgentId;
        resumeArgs = null;
      } else {
        resumeArgs = null; // again
      }
      break;
    }
  }
}

const hubRef: { hub: Hub | null } = { hub: null };
function restore(): void {
  const hub = hubRef.hub;
  if (!hub) return;
  hub.releaseLock?.();
  hub.stopServer?.();
  hub.leaveFullScreen();
  if (hub.farewell) out('\n' + hub.farewell + '\n');
}

main(hubRef)
  .then(() => {
    restore();
    process.exit(); // keeps an exit code set along the way (--check-local)
  })
  .catch((err: unknown) => {
    restore();
    // Ctrl-C inside a prompt is a normal way to leave.
    if (err instanceof Error && err.name === 'ExitPromptError') process.exit(0);
    process.stderr.write(`${chalk.red('supercoder:')} ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
