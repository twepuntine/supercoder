import type { TurnEvent } from '../metrics/types.js';

export type AgentId = 'claude' | 'codex' | 'local';
export type LoginStatus = 'logged-in' | 'logged-out' | 'unknown';

export interface DetectResult {
  installed: boolean;
  version?: string;
  path?: string;
}

/** Runs a command to completion. Never throws; a missing binary yields code 127. */
export type Exec = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export interface LaunchSpec {
  cmd: string;
  args: string[];
  env?: Record<string, string>;
  /** Directory whose *.jsonl files are followed while the agent runs. */
  logDir: string;
  recursive: boolean;
  /** Decides, from a file's first line, whether it belongs to this launch's project. */
  accept: (file: string, firstLine: string) => boolean;
}

/** Per-file parser state owned by the adapter. */
export interface ParseContext {
  file: string;
  projectDir: string;
  state: Record<string, unknown>;
}

export interface AgentAdapter {
  id: AgentId;
  displayName: string;
  detect(exec: Exec): Promise<DetectResult>;
  loginStatus(exec: Exec): Promise<LoginStatus>;
  loginCommand(): { cmd: string; args: string[] };
  /** How to start the agent in a project; `extraArgs` are appended to the command line. */
  launch(projectDir: string, extraArgs?: string[]): LaunchSpec;
  /** Arguments that reopen the session recorded in `file`; null when the file is not a resumable session. */
  resumeArgs(file: string, firstLine: string): string[] | null;
  /** The agent's own id for the session in `file`, for display; null when none. */
  sessionId(file: string, firstLine: string): string | null;
  /** One-line install command shown when the binary is missing. */
  installHint: string;
  newContext(file: string, projectDir: string): ParseContext;
  /** One JSONL line → zero or more partial turn events. Never throws. */
  parseLine(line: string, ctx: ParseContext): TurnEvent[];
  /** Which project a log file belongs to, judged from one line; null = cannot tell. */
  sessionCwd(line: string): string | null;
}

/** Parse one JSON line, returning null for anything that is not an object. */
export function parseJsonObject(line: string): Record<string, unknown> | null {
  if (!line || line.length < 2) return null;
  try {
    const v: unknown = JSON.parse(line);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
