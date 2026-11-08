import { join } from 'node:path';
import { claudeProjectsDir } from '../config.js';
import type { TurnEvent } from '../metrics/types.js';
import { detectBinary } from './exec.js';
import { parseJsonObject, type AgentAdapter, type ParseContext } from './types.js';

/** Claude Code names a project's transcript directory after its cwd with every non-alphanumeric char → '-'. */
export function claudeSlug(projectDir: string): string {
  return projectDir.replace(/[^A-Za-z0-9]/g, '-');
}

interface ClaudeState {
  seenRequestIds: Set<string>;
  currentTurnId: string | null;
}

function state(ctx: ParseContext): ClaudeState {
  if (!ctx.state.claude) ctx.state.claude = { seenRequestIds: new Set<string>(), currentTurnId: null } satisfies ClaudeState;
  return ctx.state.claude as ClaudeState;
}

function str(x: unknown): string | undefined {
  return typeof x === 'string' && x.length > 0 ? x : undefined;
}
function num(x: unknown): number {
  return typeof x === 'number' && Number.isFinite(x) ? x : 0;
}

/** Harness-generated user content that is not something the human typed. */
const NOT_HUMAN = /^\s*<(command-name|local-command-stdout|local-command-caveat|task-notification|system-reminder)>/;

function leadingText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  for (const b of content) {
    if (typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'text') {
      const t = (b as { text?: unknown }).text;
      return typeof t === 'string' ? t : null;
    }
  }
  return null;
}

/**
 * A user line is a human prompt unless it is a tool return, a meta/sidechain record, or
 * harness-injected text (slash-command records, task notifications, system reminders).
 */
function isHumanPrompt(o: Record<string, unknown>, message: Record<string, unknown>): boolean {
  if (o.isMeta === true || o.isSidechain === true) return false;
  const content = message.content;
  if (Array.isArray(content) && content.some((b) => typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'tool_result')) {
    return false;
  }
  const text = leadingText(content);
  if (text === null) return false;
  return !NOT_HUMAN.test(text);
}

function parseLine(line: string, ctx: ParseContext): TurnEvent[] {
  const o = parseJsonObject(line);
  if (!o) return [];
  const message = typeof o.message === 'object' && o.message !== null ? (o.message as Record<string, unknown>) : null;
  const st = state(ctx);

  if (o.type === 'user' && message) {
    if (!isHumanPrompt(o, message)) return [];
    const turnId = str(o.promptId) ?? str(o.uuid);
    if (!turnId) return [];
    st.currentTurnId = turnId;
    const ev: TurnEvent = { turnId };
    const ts = str(o.timestamp);
    if (ts) ev.startedAt = ts;
    return [ev];
  }

  if (o.type === 'assistant' && message) {
    const requestId = str(o.requestId);
    if (requestId) {
      if (st.seenRequestIds.has(requestId)) return [];
      st.seenRequestIds.add(requestId);
    }
    const turnId = st.currentTurnId ?? requestId ?? str(o.uuid);
    if (!turnId) return [];
    const usage = typeof message.usage === 'object' && message.usage !== null ? (message.usage as Record<string, unknown>) : {};
    const details = typeof usage.output_tokens_details === 'object' && usage.output_tokens_details !== null
      ? (usage.output_tokens_details as Record<string, unknown>)
      : {};
    const ev: TurnEvent = {
      turnId,
      usage: {
        input: num(usage.input_tokens),
        cacheRead: num(usage.cache_read_input_tokens),
        cacheWrite: num(usage.cache_creation_input_tokens),
        output: num(usage.output_tokens),
        reasoning: num(details.thinking_tokens),
      },
    };
    const ts = str(o.timestamp);
    if (ts) ev.completedAt = ts;
    const model = str(message.model);
    if (model) ev.model = model;
    return [ev];
  }

  return [];
}

function sessionCwd(line: string): string | null {
  const o = parseJsonObject(line);
  if (!o || (o.type !== 'user' && o.type !== 'assistant')) return null;
  return str(o.cwd) ?? null;
}

export const claudeAdapter: AgentAdapter = {
  id: 'claude',
  displayName: 'Claude Code',
  detect(exec) {
    // "2.1.319 (Claude Code)" → "2.1.319"
    return detectBinary(exec, 'claude', (out) => out.trim().split(/\s+/)[0] || undefined);
  },
  async loginStatus(exec) {
    const r = await exec('claude', ['auth', 'status']);
    if (r.code === 127) return 'unknown';
    const o = parseJsonObject(r.stdout.trim());
    if (!o || typeof o.loggedIn !== 'boolean') return 'unknown';
    return o.loggedIn ? 'logged-in' : 'logged-out';
  },
  loginCommand() {
    return { cmd: 'claude', args: ['auth', 'login'] };
  },
  launch(projectDir) {
    return {
      cmd: 'claude',
      args: [],
      logDir: join(claudeProjectsDir(), claudeSlug(projectDir)),
      recursive: true,
      accept: () => true,
    };
  },
  newContext(file, projectDir) {
    return { file, projectDir, state: {} };
  },
  parseLine,
  sessionCwd,
};
