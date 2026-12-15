// The read commands of bash's src/read.sh: status, usage, statusline, herdr-line, and defect (one owner event).
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Line } from '../core/codec.ts';
import type { Conf } from '../core/conf.ts';
import { bar } from '../core/look.ts';
import { usageLine } from './look.ts';
import { usageClaude } from './usage.ts';
import { nowS } from './seat.ts';
import { envL, toOs } from './bytes.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const cat = (f: string): string | undefined => { try { return readFileSync(B(f)).toString('latin1').replace(/\n+$/, ''); } catch { return undefined; } };
const pad = (s: string, n: number): string => s + ' '.repeat(Math.max(0, n - s.length));
const utf8 = (s: string): string => new TextDecoder().decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
const bytes = (s: string): string => String.fromCharCode(...new TextEncoder().encode(s));
const json = (s: string): unknown => { try { return JSON.parse(utf8(s)); } catch { return undefined; } };
const get = (o: unknown, ...ks: string[]): unknown => ks.reduce<unknown>((v, k) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)[k] : undefined), o);
const jqr = (v: unknown): string => (v === undefined || v === null ? 'null' : typeof v === 'string' ? bytes(v) : bytes(JSON.stringify(v))); // jq -r
export const claudeUsageFile = (): string => `${envL('XDG_CACHE_HOME') ?? `${envL('HOME')}/.cache`}/squad/claude-usage.json`;

// squad status: the seats, the spec's status, the status table of TASKS.md, and herdr's state of each seat
export function status(repo: string, teamDir: string, conf: Conf): string {
  let out = `Team (${conf.seats.length} seats) for ${repo}\n`;
  for (const s of conf.seats) out += `  ${pad(s.name, 12)} ${pad(s.role, 9)} ${pad(s.kind, 9)} ${s.args}\n`;
  const spec = cat(`${teamDir}/SPEC.md`);
  if (spec !== undefined) {
    const l = spec.split('\n').find((x) => x.startsWith('Status:'));
    out += `\nSpec: ${l === undefined ? 'unknown' : l.replace(/^Status: */, '').replace(/ *<!--.*/, '')}\n`;
  }
  const tasks = cat(`${teamDir}/TASKS.md`);
  if (tasks !== undefined) {
    out += '\nTasks:\n';
    let seen = false;
    for (const l of tasks.split('\n')) { if (l.startsWith('|')) { out += `  ${l}\n`; seen = true; } else if (seen) break; } // the first table
  }
  if (process.env.HERDR_ENV === '1' && spawnSync('sh', ['-c', 'command -v herdr'], { stdio: 'ignore' }).status === 0) {
    const r = spawnSync('herdr', ['agent', 'list'], { encoding: 'latin1', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 });
    const list = r.status === 0 ? r.stdout : '{"result":{"agents":[]}}';
    const agents = get(json(list), 'result', 'agents');
    out += '\nAgents:\n';
    for (const s of conf.seats) {
      const a = Array.isArray(agents) ? agents.filter((x) => get(x, 'name') === utf8(s.name)).map((x) => get(x, 'agent_status')) : [];
      const v = a[0];
      out += `  ${pad(s.name, 12)} ${v === undefined || v === null || v === false ? 'not running' : jqr(v)}\n`;
    }
  }
  return out;
}

export const usage = (): string => `${usageLine(nowS())}\n`;

// squad statusline: keep the plan usage Claude passes on stdin (for the watch), print a short line
export function statusline(input: string): string | number {
  const f = claudeUsageFile();
  mkdirSync(B(dirname(f)), { recursive: true });
  const j = json(input);
  if (j === undefined && input.trim() !== '') { rmSync(B(`${f}.tmp`), { force: true }); return 5; } // as bash: jq's failure ends it (set -e), nothing printed
  const rl = get(j, 'rate_limits');
  if (j !== undefined && rl !== undefined && rl !== null && rl !== false) {
    const n = (v: unknown): unknown => (v === undefined ? null : v);
    writeFileSync(B(`${f}.tmp`), `${JSON.stringify({ p5: n(get(rl, 'five_hour', 'used_percentage')), r5: n(get(rl, 'five_hour', 'resets_at')), p7: n(get(rl, 'seven_day', 'used_percentage')), r7: n(get(rl, 'seven_day', 'resets_at')) })}\n`);
    renameSync(B(`${f}.tmp`), B(f));
  }
  rmSync(B(`${f}.tmp`), { force: true });
  const m = get(j, 'model', 'display_name');
  const model = m === undefined || m === null || m === false ? '' : jqr(m);
  const u = usageClaude();
  if (u === '') return `${model}\n`;
  const k = JSON.parse(u) as Record<string, unknown>;
  const now = nowS();
  return `${model}  5h ${bar(jqr(k.p5), jqr(k.r5), now)}  7d ${bar(jqr(k.p7), jqr(k.r7), now)}\n`;
}

// squad herdr-line: herdr's status line: every running squad team on this machine, the seats that need the owner
export function herdrLine(): string {
  const home = envL('HOME') ?? '';
  const end = Date.now() + 2000; // herdr stops the command after 3 s: print what we have
  const parts: string[] = [];
  let files: string[] = [];
  try { files = readdirSync(B(`${home}/.config/squad/teams`), { encoding: 'buffer' }).map((x) => x.toString('latin1')).filter((x) => !x.startsWith('.')).sort(); } catch { /* none */ }
  for (const name of files) {
    const f = `${home}/.config/squad/teams/${name}`;
    try { if (!statSync(B(f)).isFile()) continue; } catch { continue; }
    let left = end - Date.now(); if (left <= 50) break;
    if (left > 1000) left = 1000;
    const td = cat(f) ?? '';
    let isDir = false; try { isDir = statSync(B(td)).isDirectory(); } catch { /* gone */ }
    if (!isDir) { rmSync(B(f), { force: true }); continue; } // a team that is gone leaves the list
    const sock = cat(`${td}/herdr.sock`) ?? '';
    if (sock === '') continue;
    const r = spawnSync('herdr', ['agent', 'list'], { encoding: 'latin1', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, HERDR_SOCKET_PATH: toOs(sock) }, timeout: left, killSignal: 'SIGALRM' });
    if (r.status !== 0) continue;
    const agents = get(json(r.stdout), 'result', 'agents');
    const count = (st: string): number => (Array.isArray(agents) ? agents.filter((a) => get(a, 'tokens', 'role') !== undefined && get(a, 'tokens', 'role') !== null && get(a, 'agent_status') === st).length : 0);
    const nb = count('blocked'), nw = count('working');
    if (nb === 0 && nw === 0) continue; // a team at rest stays out of the line
    const n = basename(dirname(td));
    parts.push(nb > 0 ? `${n}: ${nb} need you ${bytes('·')} ${nw} working` : `${n}: ${nw} working`);
  }
  return `${parts.length ? parts.join('   ') : 'squad: nobody needs you'}\n`;
}

// squad defect: the merged task's check (a string: the refusal); the event is the caller's
export function defectRefusal(task: string, log: readonly Line[], lead: string): string {
  if (!task.startsWith('T-')) return bytes('squad defect takes a task (T-…): squad metrics counts only those.');
  return log.some((l) => !l.intent && l.task === task && l.seat === lead && l.event === 'MERGE') ? '' : `${task} is not merged: report it to the lead instead (squad done ${bytes('…')} CHANGES).`;
}
