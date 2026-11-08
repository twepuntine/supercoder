import type { AgentAdapter, Exec } from '../agents/types.js';
import type { AgentState } from './agentPicker.js';

/** Bound each detection command; a hung binary must not freeze the menu. */
export function withTimeout(exec: Exec, ms: number): Exec {
  return (cmd, args) =>
    Promise.race([
      exec(cmd, args),
      new Promise<{ code: number; stdout: string; stderr: string }>((resolve) =>
        setTimeout(() => resolve({ code: 124, stdout: '', stderr: `${cmd} timed out after ${ms} ms` }), ms).unref(),
      ),
    ]);
}

/** Runs detection once per hub run; `states(true)` re-checks (after a login). */
export class AgentDetector {
  private cached: Promise<AgentState[]> | null = null;
  private readonly exec: Exec;

  constructor(private readonly adapters: AgentAdapter[], exec: Exec, timeoutMs: number) {
    this.exec = withTimeout(exec, timeoutMs);
  }

  states(force = false): Promise<AgentState[]> {
    if (!this.cached || force) {
      this.cached = Promise.all(
        this.adapters.map(async (a) => {
          const detect = await a.detect(this.exec);
          const login = detect.installed ? await a.loginStatus(this.exec) : ('unknown' as const);
          return { id: a.id, displayName: a.displayName, detect, login };
        }),
      );
    }
    return this.cached;
  }

  get pending(): boolean {
    return this.cached === null;
  }
}
