
import type { AgentAdapter, ParseContext } from './agents/types.js';
import { Aggregator } from './metrics/aggregate.js';
import { costUsd, type PricingTable } from './metrics/pricing.js';
import { followDir } from './metrics/tailer.js';
import type { SessionMetrics } from './metrics/types.js';
import { runInPty } from './pty/runner.js';
import { formatStatusLine } from './pty/statusLine.js';

export interface SessionResult {
  metrics: SessionMetrics;
  elapsedMs: number;
  /** Log files the agent wrote to during this launch. */
  files: string[];
  exitCode: number;
}

const METER_REFRESH_MS = 250;
/** How long to keep following the logs after the agent exits, so its final lines are counted. */
const SETTLE_MS = 400;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Launch the agent in the project with the live meter and return what the logs said it did. */
export async function runAgentSession(adapter: AgentAdapter, projectDir: string, pricing: PricingTable): Promise<SessionResult> {
  const spec = adapter.launch(projectDir);
  const agg = new Aggregator();
  const contexts = new Map<string, ParseContext>();
  const files = new Set<string>();
  const started = Date.now();

  const handle = runInPty({ cmd: spec.cmd, args: spec.args, cwd: projectDir, env: spec.env, meter: true });

  const follower = followDir(spec.logDir, { recursive: spec.recursive, accept: spec.accept }, ({ file, line }) => {
    files.add(file);
    let ctx = contexts.get(file);
    if (!ctx) {
      ctx = adapter.newContext(file, projectDir);
      contexts.set(file, ctx);
    }
    for (const ev of adapter.parseLine(line, ctx)) agg.apply(ev);
  });

  const paint = () => {
    const m = agg.metrics();
    const cost = costUsd(pricing, m.model, m.totals);
    handle.setMeter(
      formatStatusLine(
        {
          agent: adapter.id,
          model: m.model,
          modelName: m.model,
          elapsedMs: Date.now() - started,
          totals: m.totals,
          estCostUsd: cost,
          priced: cost !== null,
          lastTurnCostUsd: null,
          showDelta: false,
          lastTurnMs: m.lastLatencyMs,
          lastTokPerSec: m.lastTokPerSec,
          contextTokens: null,
          contextWindow: null,
          overBudget: false,
          style: 'inverse',
          ascii: false,
        },
        process.stdout.columns || 80,
      ),
    );
  };
  paint();
  const timer = setInterval(paint, METER_REFRESH_MS);

  const { exitCode } = await handle.exited;
  clearInterval(timer);
  await sleep(SETTLE_MS);
  follower.close();

  return { metrics: agg.metrics(), elapsedMs: Date.now() - started, files: [...files], exitCode };
}
