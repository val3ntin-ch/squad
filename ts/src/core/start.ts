// A seat's start (bash's start_seat), pure: its seat file, its settings and hooks, and the arguments of its agent.
import type { Conf, Seat } from './conf.ts';
import { jqCompact } from './hook.ts';

export const loadsRole = (kind: string): boolean => kind === 'claude' || kind === 'codex';

// seat_cwd: the integration worktree for the seats that read the whole team's work, else the seat's own worktree
export const seatCwd = (s: Seat, wtRoot: string): string =>
  ['lead', 'reviewer', 'observer', 'planner', 'critic'].includes(s.role) ? `${wtRoot}/integration` : `${wtRoot}/${s.name}`;

// the seat file: identity, protocol and role, loaded at start; protocol and role are the files' text (cat)
export const seatFileText = (s: Seat, teamDir: string, protocol: string, role: string): string =>
  `# You are seat \`${s.name}\` (role: ${s.role}) on an agent team\n\nThis is loaded at start and stays across context clears. Team directory: ${teamDir}\n\n${protocol}\n\n${role}`;

// seat_mcp: '*' for every Claude seat, ' <seat> <seat> ' for some, '' to inherit the user's configuration
export function seatMcp(conf: Conf): string {
  const r = conf.settings.get('seat_mcp') ?? '';
  if (r === '' || r === 'inherit') return '';
  if (r === 'none') return '*';
  return `${r.slice('none'.length).replace(/[ \t\n\v\f\r]+/g, ' ')} `;
}

// the hooks every Claude seat gets; prog: the quoted program that runs them
export function seatHooks(prog: string): Record<string, unknown[]> {
  const h = (e: string): unknown[] => [{ hooks: [{ type: 'command', command: `${prog} seat-hook ${e}` }] }];
  return {
    SessionStart: h('SessionStart'),
    PermissionRequest: h('PermissionRequest'),
    PreToolUse: h('AskUserQuestion').map((x) => ({ matcher: 'AskUserQuestion', ...(x as object) })),
    PostToolUse: h('PostToolUse'),
    PostToolUseFailure: h('PostToolUseFailure'),
    UserPromptSubmit: h('UserPromptSubmit'),
    StopFailure: h('StopFailure'),
    Stop: h('Stop'),
  };
}

// write_seat_settings: the session-id hook first, then the seat hooks; the observer's allowed commands (dontAsk mode)
export function seatSettings(prog: string, progPath: string, s: Seat, teamDir: string): Record<string, unknown> {
  const h = seatHooks(prog);
  const hooks = { ...h, SessionStart: [{ hooks: [{ type: 'command', command: `${prog} session-id '${s.name}'` }] }, ...h.SessionStart!] };
  const promptSuggestionEnabled = false; // a suggested prompt costs a request after each turn, and it looks like a text in the input line
  if (s.role !== 'observer') return { promptSuggestionEnabled, hooks };
  const allow = [`Edit(/${teamDir}/observer/**)`, ...[progPath, 'squad'].flatMap((c) => [`Bash(${c} heavy --status)`, `Bash(${c} herdr agent read *)`, `Bash(${c} herdr agent list*)`, `Bash(${c} report*)`])];
  return { promptSuggestionEnabled, hooks, permissions: { allow } };
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const cmd = (x: unknown): string => { const c = isObj(x) ? x.command : undefined; return c === undefined || c === null || c === false ? '' : typeof c === 'string' ? c : jqCompact(c); };

// write_local_hooks' jq: squad's own commands of an earlier write are taken out (also from a group that holds the
// user's command too), then this write's hooks are added; every other key is kept
const OURS = /\/(bin\/squad|ts\/dist\/squad-ts\.mjs)' seat-hook /; // of either program
export function localHooks(cur: Record<string, unknown>, h: Record<string, unknown[]>): Record<string, unknown> {
  const hooks: Record<string, unknown> = isObj(cur.hooks) ? { ...cur.hooks } : {};
  for (const [k, add] of Object.entries(h)) {
    const old = Array.isArray(hooks[k]) ? (hooks[k] as unknown[]) : [];
    const kept: unknown[] = [];
    for (const g of old) {
      const gh = isObj(g) && Array.isArray(g.hooks) ? g.hooks : [];
      if (gh.some((x) => OURS.test(cmd(x)))) {
        const left = gh.filter((x) => !OURS.test(cmd(x)));
        if (left.length > 0) kept.push({ ...(g as object), hooks: left });
      } else kept.push(g);
    }
    hooks[k] = [...kept, ...add];
  }
  return { ...cur, hooks };
}

// the arguments of the agent, before a resume's: the seat's own (split on blanks), write access to the team folder and
// the git folder, the devs' and tester's worktrees for a lead or observer (each by name: the repository's trust covers it,
// and Claude Code stops at a trust dialog for the folder above them), the seat file, the sandbox, the MCP servers
export function agentArgs(o: { s: Seat; teamDir: string; gitCommon: string; worktrees: readonly string[]; seatFile: string; mcp: string; settings: string }): string[] {
  const { s } = o;
  const a = s.args.split(/[ \t\n]+/).filter((x) => x !== '');
  if (loadsRole(s.kind)) a.push('--add-dir', o.teamDir, '--add-dir', o.gitCommon);
  if ((s.role === 'lead' || s.role === 'observer') && s.kind === 'claude') for (const w of o.worktrees) a.push('--add-dir', w);
  if (loadsRole(s.kind)) {
    if (s.kind === 'claude') a.push('--append-system-prompt-file', o.seatFile);
    else a.push('-c', `developer_instructions=${jqCompact(`You are seat ${s.name} on an agent team. Before anything else, read ${o.seatFile}: it is your identity, the team protocol and your role, and it stays true across context clears. Read it again after a clear.`)}`);
  }
  if (s.kind === 'codex' && !/ -s | --sandbox | --sandbox=/.test(` ${s.args} `)) a.push('-s', 'workspace-write');
  if (s.kind === 'claude' && (o.mcp === '*' || o.mcp.includes(` ${s.name} `))) a.push('--strict-mcp-config', '--mcp-config', `${o.teamDir}/seats/no-mcp.json`);
  if (s.kind === 'claude') a.push('--settings', o.settings);
  return a;
}

// codex 0.178 and later refuse a resume with --add-dir; without the folders the seat loses them at its next /clear
export function codexResume(id: string, args: readonly string[]): string[] {
  const rest: string[] = [];
  const roots: string[] = [];
  for (let k = 0; k < args.length; k++) {
    if (args[k] === '--add-dir' && (args[k + 1] ?? '') !== '' && !args[k + 1]!.startsWith('-')) roots.push(args[++k]!);
    else if (args[k]!.startsWith('--add-dir=') && args[k]!.length > '--add-dir='.length) roots.push(args[k]!.slice('--add-dir='.length));
    else rest.push(args[k] as string);
  }
  return ['resume', id, ...rest, '-c', `sandbox_workspace_write.writable_roots=${jqCompact(roots)}`];
}
