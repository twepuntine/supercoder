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
  /** The human prompt that opened the turn (already truncated by the adapter). */
  prompt?: string;
  /** Context window of the model, when the log says so. */
  contextWindow?: number;
}

/** One human prompt through to its final answer. */
export interface Turn {
  turnId: string;
  startedAt?: string;
  completedAt?: string;
  model?: string;
  usage: TokenUsage;
  prompt?: string;
  contextWindow?: number;
}

export interface SessionMetrics {
  /** Turns counted as the human's (primary transcripts). */
  turns: Turn[];
  /** Every turn that carries tokens to price, subagent transcripts included. Same as `turns` for one file. */
  costTurns: Turn[];
  turnCount: number;
  totals: TokenUsage;
  model: string | null;
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
  lastTokPerSec: number | null;
  avgTokPerSec: number | null;
  firstPrompt: string | null;
  /** input + cache tokens of the latest turn that had usage: roughly the live context size. */
  lastContextTokens: number | null;
  lastContextWindow: number | null;
  /** Turns with both timestamps, and their summed wall time (for turn-weighted averages). */
  turnsWithTime: number;
  sumTurnMs: number;
  /** reasoning ÷ output over the totals; null when there is no output. */
  reasoningShare: number | null;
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

export function hasUsage(u: TokenUsage): boolean {
  return u.input + u.cacheRead + u.cacheWrite + u.output + u.reasoning > 0;
}
