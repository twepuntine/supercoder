/** Token counts for one turn or one session. `input` is UNCACHED input for every agent. */
export interface TokenUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
}

/** A partial observation about a turn, emitted by an agent adapter from one log line. */
export interface TurnEvent {
  turnId: string;
  startedAt?: string;
  completedAt?: string;
  model?: string;
  usage?: Partial<TokenUsage>;
}

/** One human prompt through to its final answer. */
export interface Turn {
  turnId: string;
  startedAt?: string;
  completedAt?: string;
  model?: string;
  usage: TokenUsage;
}

export interface SessionMetrics {
  turns: Turn[];
  turnCount: number;
  totals: TokenUsage;
  model: string | null;
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
  lastTokPerSec: number | null;
  avgTokPerSec: number | null;
}

export function emptyUsage(): TokenUsage {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 };
}

export function addUsage(a: TokenUsage, b: Partial<TokenUsage>): TokenUsage {
  return {
    input: a.input + (b.input ?? 0),
    cacheRead: a.cacheRead + (b.cacheRead ?? 0),
    cacheWrite: a.cacheWrite + (b.cacheWrite ?? 0),
    output: a.output + (b.output ?? 0),
    reasoning: a.reasoning + (b.reasoning ?? 0),
  };
}
