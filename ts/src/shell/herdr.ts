// herdr, bound to the team's session (bash's herdr_team): every call squad makes to the terminal runtime.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { allToOs, toOs } from './bytes.ts';

export interface Herdr { readonly ok: boolean; readonly out: string; readonly err: string; readonly late: boolean } // late: no answer within the limit

// every call has a time limit: a herdr that does not answer ends one look of the watch, never the watch (bash has none).
// A start waits as long as its own --timeout, and 30 s more.
export const herdrLimitMs = (args: readonly string[]): number => {
  const v = process.env.SQUAD_HERDR_LIMIT ?? '';
  const base = (/^[1-9][0-9]*$/.test(v) ? Number(v) : 60) * 1000; // empty, 0 or not a number: the default
  const i = args.indexOf('--timeout');
  return i >= 0 && /^[0-9]+$/.test(args[i + 1] ?? '') ? Math.max(base, Number(args[i + 1]) + 30_000) : base;
};

export function herdr(teamDir: string, args: readonly string[]): Herdr {
  let sock = '';
  try { sock = readFileSync(Buffer.from(`${teamDir}/herdr.sock`, 'latin1')).toString('latin1').replace(/\n+$/, ''); } catch { /* none: herdr's own */ }
  const env = sock === '' ? process.env : { ...process.env, HERDR_SOCKET_PATH: toOs(sock) };
  const r = spawnSync('herdr', allToOs(args), { encoding: 'latin1', maxBuffer: Infinity, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: herdrLimitMs(args), killSignal: 'SIGKILL' });
  return { ok: r.status === 0, out: r.stdout ?? '', err: r.stderr ?? '', late: (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' };
}

// $(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')
export const agentList = (teamDir: string, otherwise = '{"result":{"agents":[]}}'): string => {
  const r = herdr(teamDir, ['agent', 'list']);
  return r.ok ? r.out.replace(/\n+$/, '') : otherwise;
};
export const isAgentList = (s: string): boolean => { try { return Array.isArray(JSON.parse(s)?.result?.agents); } catch { return false; } };
// pane_text: its whole visible screen, '' when herdr does not answer
export const paneText = (teamDir: string, seat: string): string =>
  herdr(teamDir, ['agent', 'read', seat, '--source', 'visible']).out.replace(/\n+$/, '');

// v_notify: a herdr notification to the owner; an answer other than "shown" is returned for events.log
// (NOTIFY_NOT_SHOWN). notifyOs: the operating system's notification too (macOS); the texts are arguments, never script.
export function notify(title: string, body: string, notifyOs: boolean): string {
  const r = spawnSync('herdr', allToOs(['notification', 'show', title, '--body', body, '--sound', 'request']), { encoding: 'latin1', stdio: ['ignore', 'pipe', 'ignore'], timeout: herdrLimitMs([]), killSignal: 'SIGKILL' });
  let why = '';
  try {
    const j = JSON.parse((r.stdout ?? '').split('\n')[0] || 'null') as { result?: { reason?: unknown }; error?: { code?: unknown } } | null;
    const v = j?.result?.reason || j?.error?.code; // jq's //: null and false are empty
    if (v !== undefined && v !== null && v !== false) why = typeof v === 'string' ? v : JSON.stringify(v);
  } catch { /* no JSON: no answer */ }
  if (notifyOs && spawnSync('sh', ['-c', 'command -v osascript'], { stdio: 'ignore' }).status === 0) {
    spawnSync('osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', toOs(title), toOs(body)], { stdio: 'ignore' });
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); // herdr drops a second notification within about a second
  return why === '' ? 'no answer' : why;
}
