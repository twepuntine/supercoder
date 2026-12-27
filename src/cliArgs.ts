import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import type { AgentId } from './agents/types.js';
import { expandHome } from './hub/pathComplete.js';

export interface CliArgs {
  dir: string | null;
  agent: AgentId | null;
  /** Everything after `--`, passed to the agent untouched. */
  agentArgs: string[];
  history: boolean;
  json: boolean;
  export: 'csv' | 'json' | null;
  help: boolean;
  version: boolean;
  ascii: boolean;
  /** Print the local-model host check and exit. */
  checkLocal: boolean;
}

const AGENTS: AgentId[] = ['claude', 'codex', 'local'];
const AGENT_LIST = `${AGENTS.slice(0, -1).join(', ')} or ${AGENTS.at(-1)}`;

export function parseCli(argv: string[], isDir: (p: string) => boolean): { ok: true; args: CliArgs } | { ok: false; error: string } {
  const sep = argv.indexOf('--');
  const own = sep >= 0 ? argv.slice(0, sep) : argv;
  const agentArgs = sep >= 0 ? argv.slice(sep + 1) : [];

  let parsed;
  try {
    parsed = parseArgs({
      args: own,
      allowPositionals: true,
      strict: true,
      options: {
        agent: { type: 'string' },
        history: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        export: { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
        ascii: { type: 'boolean', default: false },
        'check-local': { type: 'boolean', default: false },
      },
    });
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }

  const args: CliArgs = {
    dir: null,
    agent: null,
    agentArgs,
    history: Boolean(parsed.values.history),
    json: Boolean(parsed.values.json),
    export: null,
    help: Boolean(parsed.values.help),
    version: Boolean(parsed.values.version),
    ascii: Boolean(parsed.values.ascii),
    checkLocal: Boolean(parsed.values['check-local']),
  };

  if (parsed.values.agent !== undefined) {
    const a = String(parsed.values.agent);
    if (!AGENTS.includes(a as AgentId)) return { ok: false, error: `unknown agent "${a}" (use ${AGENT_LIST})` };
    args.agent = a as AgentId;
  }
  if (parsed.values.export !== undefined) {
    const e = String(parsed.values.export);
    if (e !== 'csv' && e !== 'json') return { ok: false, error: `unknown export format "${e}" (use csv or json)` };
    args.export = e;
  }

  for (const p of parsed.positionals) {
    if (AGENTS.includes(p as AgentId)) {
      if (args.agent && args.agent !== p) return { ok: false, error: `two agents given: ${args.agent} and ${p}` };
      args.agent = p as AgentId;
      continue;
    }
    const expanded = resolve(expandHome(p));
    if (isDir(expanded)) {
      if (args.dir) return { ok: false, error: `only one directory can be given (got ${args.dir} and ${expanded})` };
      args.dir = expanded;
      continue;
    }
    return { ok: false, error: `unknown argument "${p}" (not an agent name and not a directory)` };
  }
  return { ok: true, args };
}

export function helpText(version: string): string {
  return `supercoder ${version} — one terminal for Codex CLI, Claude Code and a local open-source model, with the meter running

usage
  supercoder                       project menu ("This folder" first when you are inside a project)
  supercoder <dir>                 agent menu for that folder (~ works)
  supercoder [dir] claude|codex|local  launch that agent there (local = the open-source model set up from the menu)
  supercoder [dir] -- <agent args> pass everything after -- to the agent, e.g. -- --model opus
  supercoder --history [dir]       print the folder's history and exit (--json for the raw records)
  supercoder --export csv|json [dir]   session records to stdout
  supercoder --check-local         can this machine run a local model? prints each requirement; exit 0 = yes, 1 = no (--json for the raw result)
  supercoder --help | --version

options
  --agent <claude|codex|local>   same as the positional agent name
  --ascii                  ASCII glyphs instead of │ · ⏱ ● ○
  --history --json --export <fmt> --check-local --help/-h --version/-v

files
  ~/.config/supercoder/config.json    defaultParent, extraArgs, budgetUsd, bell, longTurnSeconds, barStyle, ascii, detectTimeoutMs
  ~/.config/supercoder/pricing.json   price overrides per model (USD per 1M tokens)
  ~/.config/supercoder/local.json     which local model is set up; codex-local/ is the Codex home local sessions use
  ~/.config/supercoder/local-models.json  the local model list, once "Check for new local models…" has downloaded a newer one
`;
}
