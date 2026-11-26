import { localCodexHome, localSessionsDir, paths } from '../config.js';
import { derivedTag, findModel, loadCatalog, type LocalModel } from '../local/catalog.js';
import { readLocalState } from '../local/state.js';
import { projectKey } from '../store/projectKey.js';
import { codexAdapter } from './codex.js';
import type { AgentAdapter } from './types.js';

/** Codex's own reporting, switched off for every local launch. */
export const LOCAL_LAUNCH_FLAGS: readonly string[] = ['-c', 'analytics.enabled=false', '-c', 'feedback.enabled=false', '-c', 'check_for_update_on_startup=false'];

/** The model setup finished for, when it is still in the catalog. */
export function currentLocalModel(): LocalModel | null {
  const state = readLocalState(paths().local);
  return state ? findModel(loadCatalog(), state.model) : null;
}

/** What Codex is told to run: the derived tag, spelled with ":latest" so Codex finds it instead of trying to pull it. */
export function launchTag(m: LocalModel): string {
  return `${derivedTag(m.tag)}:latest`;
}

const MODEL_FLAGS = new Set(['-m', '--model', '--oss', '--local-provider', '-p', '--profile']);
const CONFIG_FLAGS = new Set(['-c', '--config']);
const blockedKey = (kv: string) => /^(model|oss_provider)/.test(kv.trim());

/**
 * A local session must stay on the local model. Returns a one-line refusal when the user's own
 * arguments would change the model or the provider; null when they are fine.
 */
export function validateLocalArgs(args: string[]): string | null {
  const refuse = (what: string) => `Local model: "${what}" would change the model or provider, so it is not allowed here (use Codex CLI for other models)`;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const eq = a.indexOf('=');
    const flag = a.startsWith('--') && eq > 0 ? a.slice(0, eq) : a;
    if (MODEL_FLAGS.has(flag)) return refuse(flag);
    if (CONFIG_FLAGS.has(flag)) {
      const kv = flag === a ? (args[i + 1] ?? '') : a.slice(eq + 1);
      if (blockedKey(kv)) return refuse(`${flag} ${kv.split('=')[0]!.trim()}`);
      if (flag === a) i++;
    }
  }
  return null;
}

/**
 * The local model: Codex CLI driving an Ollama-served model, in its own Codex home so nothing
 * from the user's Codex account, plugins or MCP servers is loaded. Logs are Codex rollouts.
 */
export const localAdapter: AgentAdapter = {
  ...codexAdapter,
  id: 'local',
  displayName: 'Local model',
  async detect(exec) {
    const model = currentLocalModel();
    if (!model) return { installed: false };
    const codex = await codexAdapter.detect(exec);
    return codex.installed ? { installed: true, version: model.tag } : { installed: false };
  },
  async loginStatus() {
    return 'logged-in'; // nothing to log in to
  },
  launch(projectDir, extraArgs = []) {
    const key = projectKey(projectDir);
    const model = currentLocalModel();
    const modelArgs = model ? ['-m', launchTag(model), '-c', 'model_provider=ollama', '-c', `model_context_window=${model.runContext}`] : [];
    return {
      cmd: 'codex',
      args: ['--oss', '--local-provider', 'ollama', ...modelArgs, ...LOCAL_LAUNCH_FLAGS, ...extraArgs],
      env: { CODEX_HOME: localCodexHome() },
      logDir: localSessionsDir(),
      recursive: true,
      accept: (_file, firstLine) => {
        const cwd = codexAdapter.sessionCwd(firstLine);
        return cwd !== null && projectKey(cwd) === key;
      },
    };
  },
  installHint: 'choose "Set up local model…" in the agent menu',
};
