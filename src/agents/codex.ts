import { codexSessionsDir } from '../config.js';
import type { TokenUsage, TurnEvent } from '../metrics/types.js';
import { projectKey } from '../store/projectKey.js';
import { truncatePrompt } from './claude.js';
import { detectBinary } from './exec.js';
import { parseJsonObject, type AgentAdapter, type ParseContext } from './types.js';

interface CodexState {
  sawUsageRecord: boolean;
  currentTurnId: string | null;
  /** A user message seen before its task_started; attached when the turn opens. */
  pendingPrompt: string | null;
  promptedTurns: Set<string>;
}

function state(ctx: ParseContext): CodexState {
  if (!ctx.state.codex) {
    ctx.state.codex = { sawUsageRecord: false, currentTurnId: null, pendingPrompt: null, promptedTurns: new Set<string>() } satisfies CodexState;
  }
  return ctx.state.codex as CodexState;
}

/** The text of a user message item, or null for tool output / tagged context blocks. */
function userMessageText(payload: Record<string, unknown>): string | null {
  if (payload.type !== 'message' || payload.role !== 'user' || !Array.isArray(payload.content)) return null;
  for (const block of payload.content) {
    const b = obj(block);
    if (b && b.type === 'input_text' && typeof b.text === 'string') {
      const text = b.text.trim();
      return text.startsWith('<') ? null : text;
    }
  }
  return null;
}

function str(x: unknown): string | undefined {
  return typeof x === 'string' && x.length > 0 ? x : undefined;
}
function num(x: unknown): number {
  return typeof x === 'number' && Number.isFinite(x) ? x : 0;
}
function obj(x: unknown): Record<string, unknown> | null {
  return typeof x === 'object' && x !== null ? (x as Record<string, unknown>) : null;
}

/** Codex counts cached input inside input_tokens; we report uncached input. */
function mapUsage(u: Record<string, unknown>): TokenUsage {
  const input = num(u.input_tokens);
  const cached = num(u.cached_input_tokens);
  return {
    input: Math.max(0, input - cached),
    cacheRead: cached,
    cacheWrite: num(u.cache_write_input_tokens),
    output: num(u.output_tokens),
    reasoning: num(u.reasoning_output_tokens),
  };
}

function parseLine(line: string, ctx: ParseContext): TurnEvent[] {
  const o = parseJsonObject(line);
  if (!o) return [];
  const payload = obj(o.payload);
  if (!payload) return [];
  const st = state(ctx);
  const ts = str(o.timestamp);

  switch (o.type) {
    case 'response_item': {
      const text = userMessageText(payload);
      if (!text) return [];
      const prompt = truncatePrompt(text);
      if (!prompt) return [];
      if (st.currentTurnId && !st.promptedTurns.has(st.currentTurnId)) {
        st.promptedTurns.add(st.currentTurnId);
        return [{ turnId: st.currentTurnId, prompt }];
      }
      if (!st.currentTurnId && st.pendingPrompt === null) st.pendingPrompt = prompt;
      return [];
    }
    case 'turn_context': {
      const turnId = str(payload.turn_id);
      const model = str(payload.model);
      if (!turnId || !model) return [];
      return [{ turnId, model }];
    }
    case 'token_usage_record': {
      const turnId = str(payload.turn_id) ?? st.currentTurnId;
      const usage = obj(payload.usage);
      if (!turnId || !usage) return [];
      st.sawUsageRecord = true;
      return [{ turnId, usage: mapUsage(usage) }];
    }
    case 'event_msg': {
      const kind = payload.type;
      if (kind === 'task_started') {
        const turnId = str(payload.turn_id);
        if (!turnId) return [];
        st.currentTurnId = turnId;
        const ev: TurnEvent = { turnId };
        if (ts) ev.startedAt = ts;
        if (st.pendingPrompt !== null) {
          ev.prompt = st.pendingPrompt;
          st.pendingPrompt = null;
          st.promptedTurns.add(turnId);
        }
        return [ev];
      }
      if (kind === 'task_complete') {
        const turnId = str(payload.turn_id) ?? st.currentTurnId;
        if (!turnId) return [];
        const ev: TurnEvent = { turnId };
        if (ts) ev.completedAt = ts;
        return [ev];
      }
      if (kind === 'token_count') {
        if (!st.currentTurnId) return [];
        const info = obj(payload.info);
        const events: TurnEvent[] = [];
        const window = info ? num(info.model_context_window) : 0;
        if (window > 0) events.push({ turnId: st.currentTurnId, contextWindow: window });
        // Legacy logs (no token_usage_record) only report usage here.
        if (!st.sawUsageRecord) {
          const last = info ? obj(info.last_token_usage) : null;
          if (last) events.push({ turnId: st.currentTurnId, usage: mapUsage(last) });
        }
        return events;
      }
      return [];
    }
    default:
      return [];
  }
}

function sessionMeta(line: string): Record<string, unknown> | null {
  const o = parseJsonObject(line);
  if (!o || o.type !== 'session_meta') return null;
  return obj(o.payload);
}

function sessionCwd(line: string): string | null {
  const payload = sessionMeta(line);
  return payload ? str(payload.cwd) ?? null : null;
}

function codexSessionId(line: string): string | null {
  const payload = sessionMeta(line);
  return payload ? str(payload.id) ?? null : null;
}

export const codexAdapter: AgentAdapter = {
  id: 'codex',
  displayName: 'Codex CLI',
  detect(exec) {
    // "codex-cli 0.166.0" → "0.166.0"
    return detectBinary(exec, 'codex', (out) => /(\d+\.\d+\.\d+[^\s]*)/.exec(out)?.[1]);
  },
  async loginStatus(exec) {
    const r = await exec('codex', ['login', 'status']);
    const text = `${r.stdout}\n${r.stderr}`;
    if (/not logged in/i.test(text)) return 'logged-out';
    if (/logged in/i.test(text)) return 'logged-in';
    return 'unknown';
  },
  loginCommand() {
    return { cmd: 'codex', args: ['login'] };
  },
  launch(projectDir, extraArgs = []) {
    const key = projectKey(projectDir);
    return {
      cmd: 'codex',
      args: [...extraArgs],
      logDir: codexSessionsDir(),
      recursive: true,
      accept: (_file, firstLine) => {
        const cwd = sessionCwd(firstLine);
        return cwd !== null && projectKey(cwd) === key;
      },
    };
  },
  resumeArgs(_file, firstLine) {
    const id = codexSessionId(firstLine);
    return id ? ['resume', id] : null;
  },
  sessionId(_file, firstLine) {
    return codexSessionId(firstLine);
  },
  installHint: 'npm i -g @openai/codex',
  newContext(file, projectDir) {
    return { file, projectDir, state: {} };
  },
  parseLine,
  sessionCwd,
};
