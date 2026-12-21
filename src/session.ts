import { basename, sep } from 'node:path';
import type { AgentAdapter, ParseContext } from './agents/types.js';
import { defaultConfig, type Config } from './config.js';
import { decideMeter } from './meter.js';
import { MultiAggregator, latestCompletedAt } from './metrics/aggregate.js';
import type { PricingTable } from './metrics/pricing.js';
import { followDir, readFirstLine } from './metrics/tailer.js';
import type { SessionMetrics } from './metrics/types.js';
import { runInPty } from './pty/runner.js';
import { formatStatusLine } from './pty/statusLine.js';

export interface SessionResult {
  metrics: SessionMetrics;
  elapsedMs: number;
  /** Log files the agent wrote to during this launch. */
  files: string[];
  exitCode: number;
  /** The primary transcript of this launch (first non-subagent file touched), for resume. */
  primaryFile: string | null;
  sessionId: string | null;
  resumeArgs: string[] | null;
}

const METER_REFRESH_MS = 250;
/** How long to keep following the logs after the agent exits, so its final lines are counted. */
const SETTLE_MS = 400;
const SUBAGENT_SEGMENT = `${sep}subagents${sep}`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Launch the agent in the project with the live meter and return what the logs said it did. */
export async function runAgentSession(
  adapter: AgentAdapter,
  projectDir: string,
  pricing: PricingTable,
  config: Config = defaultConfig(),
  extraArgs: string[] = [],
): Promise<SessionResult> {
  const spec = adapter.launch(projectDir, [...config.extraArgs[adapter.id], ...extraArgs]);
  const multi = new MultiAggregator();
  const contexts = new Map<string, ParseContext>();
  const firstLines = new Map<string, string>();
  const started = Date.now();
  let lastTurnCompletedAt: number | null = null;
  let lastActivity: string | null = null;
  let budgetAlerted = false;
  let longTurnAlertedFor = 0;

  // Ctrl-C belongs to the agent while it runs (forwarded as a keystroke); a stray one in the
  // settle window after exit must not take the hub down before the summary prints.
  const ignoreSigint = () => undefined;
  process.on('SIGINT', ignoreSigint);

  const handle = runInPty({ cmd: spec.cmd, args: spec.args, cwd: projectDir, env: spec.env, meter: true, style: config.barStyle });

  const follower = followDir(spec.logDir, { recursive: spec.recursive, accept: spec.accept }, ({ file, line }) => {
    if (!firstLines.has(file)) firstLines.set(file, line);
    let ctx = contexts.get(file);
    if (!ctx) {
      ctx = adapter.newContext(file, projectDir);
      contexts.set(file, ctx);
    }
    const agg = multi.forFile(file, file.includes(SUBAGENT_SEGMENT));
    const events = adapter.parseLine(line, ctx);
    if (!events.length) return;
    for (const ev of events) agg.apply(ev);
    // Every assistant line of the current turn refreshes this, so the "+$" stays up while a
    // multi-step turn progresses and for a few seconds after its last answer.
    const activity = latestCompletedAt(multi.metrics());
    if (activity !== null && activity !== lastActivity) {
      lastActivity = activity;
      lastTurnCompletedAt = Date.now();
    }
  });

  const paint = () => {
    const now = Date.now();
    const d = decideMeter({
      agent: adapter.id,
      project: basename(projectDir) || null,
      metrics: multi.metrics(),
      pricing,
      config,
      elapsedMs: now - started,
      now,
      lastTurnCompletedAt,
      budgetAlerted,
      longTurnAlertedFor,
    });
    budgetAlerted = d.budgetAlerted;
    longTurnAlertedFor = d.longTurnAlertedFor;
    handle.setMeter(formatStatusLine(d.state, process.stdout.columns || 80));
    if (d.ringBell) handle.bell();
  };
  paint();
  const timer = setInterval(paint, METER_REFRESH_MS);

  const { exitCode } = await handle.exited;
  clearInterval(timer);
  await sleep(SETTLE_MS);
  follower.close();
  process.off('SIGINT', ignoreSigint);

  const files = multi.files();
  const primaryFile = files.find((f) => !f.includes(SUBAGENT_SEGMENT)) ?? null;
  // The tailer starts mid-file for a pre-existing transcript (e.g. after a resume); the session id lives on line 1.
  const first = primaryFile ? readFirstLine(primaryFile) ?? firstLines.get(primaryFile) ?? '' : '';
  return {
    metrics: multi.metrics(),
    elapsedMs: Date.now() - started,
    files,
    exitCode,
    primaryFile,
    sessionId: primaryFile ? adapter.sessionId(primaryFile, first) : null,
    resumeArgs: primaryFile ? adapter.resumeArgs(primaryFile, first) : null,
  };
}
