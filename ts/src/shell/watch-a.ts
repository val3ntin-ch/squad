// The watch's ticks (ticket 048d2), as bash's src/*.sh runs them: the lost-requests check, the watchdog, the herdr view.
import { Effect } from 'effect';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { candidateTasks, clip, lostDelivered, lostText, planState, queuedBefore, roundOf, seatFollow, seatPhase, taskTitle, tasksDone } from '../core/watch-a.ts';
import { herdr } from './herdr.ts';
import { logEvent, readLines } from './ledger.ts';
import { requestKind, tellLead, withdrawnWhy } from './queue.ts';
import { CLOCK, nowS, type Team } from './seat.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const names = (d: string): string[] => { try { return (readdirSync(B(d)) as unknown as Buffer[]).map((b) => b.toString('latin1')).sort((a, b) => Buffer.compare(B(a), B(b))); } catch { return []; } };
const isFile = (p: string): boolean => { try { return statSync(B(p)).isFile(); } catch { return false; } };
const isDir = (p: string): boolean => { try { return statSync(B(p)).isDirectory(); } catch { return false; } };
const alive = (pid: string): boolean => { try { process.kill(Number(pid), 0); return /^[0-9]+$/.test(pid); } catch { return false; } }; // bash: kill -0
const event = (t: Team, seat: string, task: string, ev: string, detail: string): void => { try { Effect.runSync(logEvent(t.teamDir, t.conf, seat, task, ev, detail)); } catch { /* as bash: a failed log_event does not stop the check */ } };
const localTime = (epoch: string): string | undefined => {
  for (const a of [['-r', epoch], ['-d', `@${epoch}`]]) { const r = spawnSync('date', [...a, '+%Y-%m-%d %H:%M:%S'], { encoding: 'latin1' }); if (r.status === 0) return r.stdout.replace(/\n$/, ''); }
  return undefined;
};

// report_lost_requests: a queued request whose waiter is gone (a restart): the lead is told, squad sends nothing itself
export function lostRequestsTick(t: Team): void {
  const seats = `${t.teamDir}/seats`;
  mkdirSync(B(`${seats}/claims`), { recursive: true });
  // bash's glob seats/*.pending/*: the full paths in byte order, no hidden names
  const files = names(seats).filter((s) => s.endsWith('.pending') && !s.startsWith('.') && isDir(`${seats}/${s}`))
    .flatMap((s) => names(`${seats}/${s}`).filter((n) => !n.startsWith('.')).map((n) => ({ f: `${seats}/${s}/${n}`, n })));
  for (const { f, n } of files) {
    if (!isFile(f)) continue;
    if (alive(n.includes('-') ? n.split('-')[1]! : n)) continue; // cut -d- -f2: a name with no '-' is its own field
    const c = `${seats}/claims/${n}`;
    try { renameSync(B(f), B(c)); } catch { continue; } // one watch tells
    let raw = '';
    try { raw = readFileSync(B(c)).toString('latin1'); } catch { /* as bash: read of nothing */ }
    const words = raw.split('\0').slice(0, -1); // read -d '': a word without its NUL is not read
    const head = words[0] ?? '';
    if (!(head === 'squad-request' || head.startsWith('squad-request ')) || words.length < 3) { rmSync(B(c), { force: true }); continue; }
    const args = words.slice(1), [seat = '', task = ''] = args, kc = requestKind(args);
    if (kc === 1 && isFile(`${t.teamDir}/reports/${task}-contract.md`)) { rmSync(B(c), { force: true }); continue; }
    let since = head.slice('squad-request'.length).replace(/^ /, '');
    if (since === '') {
      const key = n.split('-')[0]!.slice(0, 10);
      const at = (/^[0-9]+$/.test(key) ? localTime(key) : undefined) ?? '9';
      since = String(queuedBefore(readLines(t.teamDir), seat, task, at));
    }
    const why = withdrawnWhy(t, task, Number(since), seat, kc);
    if (why !== '') { event(t, seat, task, 'DISPATCH_DROPPED', why); rmSync(B(c), { force: true }); continue; }
    if (lostDelivered(readLines(t.teamDir), seat, task, kc)) { rmSync(B(c), { force: true }); continue; }
    if (tellLead(t, lostText(seat, task, kc))) {
      event(t, seat, task, 'DISPATCH_LOST', 'its waiter stopped (a restart); the lead was told');
      rmSync(B(c), { force: true });
    } else { try { renameSync(B(c), B(f)); } catch { /* gone */ } } // the next look tells it
  }
}

const utf8 = (s: string): string => new TextDecoder().decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
const asBytes = (s: string): string => String.fromCharCode(...new TextEncoder().encode(s));
const DOT = asBytes(' · ');
const readOr = (p: string): string | undefined => { try { return readFileSync(B(p)).toString('latin1'); } catch { return undefined; } };
const env = (k: string): string => process.env[k] ?? '';
const jqText = (v: unknown): string | undefined => // jq -r of a value, as bytes
  v === null || v === undefined ? undefined : typeof v === 'string' ? asBytes(v) : typeof v === 'object' ? asBytes(JSON.stringify(v)) : String(v);

// ago_min: minutes since a local date, as "12m" or "3h05"; '' when there is none or it cannot be read
function agoMin(d: string): string {
  if (d === '') return '';
  const t = CLOCK.epoch(d);
  if (t === undefined) return '';
  const m = Math.max(0, Math.trunc((nowS() - t) / 60));
  return m < 60 ? `${m}m` : `${Math.trunc(m / 60)}h${String(m % 60).padStart(2, '0')}`;
}

// herdr_socket_call: one raw call on herdr's socket (there is no CLI for it), the request as Python's json.dumps writes it
function pyDumps(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(pyDumps).join(', ')}]`;
  if (typeof v === 'object' && v !== null) return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${pyDumps(x)}`).join(', ')}}`;
  return JSON.stringify(v);
}
const SOCKET_CALL = `const [sock, req] = process.argv.slice(1), end = Date.now() + 5000; let buf = '';
const s = require('net').connect(sock, () => s.write(req)); s.setEncoding('latin1');
const t = setTimeout(() => process.exit(1), 5000);
s.on('data', (c) => { buf += c; if (!buf.includes('\\n')) return; const line = buf.split('\\n')[0].trim(); clearTimeout(t); s.destroy();
  try { const r = JSON.parse(line); process.exit(r.id === 'squad' && 'result' in r && !('error' in r) ? 0 : 1); } catch { process.exit(1); } });
s.on('end', () => process.exit(1)); s.on('error', () => process.exit(1));`;
function socketCall(t: Team, method: string, params: unknown): boolean {
  const sock = (readOr(`${t.teamDir}/herdr.sock`) ?? '').replace(/\n+$/, '') || env('HERDR_SOCKET_PATH') || `${env('HOME')}/.config/herdr/herdr.sock`;
  const req = `${pyDumps({ id: 'squad', method, params })}\n`;
  return spawnSync(process.execPath, ['-e', SOCKET_CALL, Buffer.from(sock, 'latin1').toString(), req], { stdio: 'ignore', timeout: 6000 }).status === 0;
}

const VIEW = { source: 'squad:view', label: 'squad', filter: { op: 'exists', field: { token: 'role' } }, sort: [{ field: 'attention', order: 'desc' }, { field: 'state_change_seq', order: 'desc' }] };

// ui_sync: tell herdr what each seat does; quiet, best effort, only what changed
export function uiSyncTick(t: Team): void {
  const dir = `${t.teamDir}/observer/.ui`, repo = t.teamDir.replace(/\/\.team$/, ''), base = repo.slice(repo.lastIndexOf('/') + 1);
  mkdirSync(B(dir), { recursive: true });
  const listed = herdr(t.teamDir, ['agent', 'list']);
  if (!listed.ok) return;
  let all: unknown[] | undefined;
  try { const j = JSON.parse(utf8(listed.out)) as { result?: { agents?: unknown } }; if (Array.isArray(j?.result?.agents)) all = j.result.agents; } catch { /* jq fails: no seat is known */ }
  const names = ` ${t.conf.seats.map((s) => s.name).join(' ')} `;
  let needs = 0;
  try {
    for (const a of all ?? []) {
      const x = a as Record<string, unknown>;
      if (x?.agent_status !== 'blocked') continue;
      const n = x.name;
      if (n !== null && n !== undefined && typeof n !== 'string') throw new Error('jq: string and non-string cannot be added');
      if (utf8(names).includes(` ${n ?? ''} `)) needs++;
    }
  } catch { needs = 0; }
  const field = (name: string, k: string): string | undefined => {
    const a = (all ?? []).find((x) => (x as Record<string, unknown>)?.name === utf8(name)) as Record<string, unknown> | undefined;
    const v = a?.[k];
    return v === false ? undefined : jqText(v);
  };
  const log = readLines(t.teamDir);
  const tasks = readOr(`${t.teamDir}/TASKS.md`);
  for (const s of t.conf.seats) {
    const pane = field(s.name, 'pane_id') ?? '', kind = field(s.name, 'agent') ?? '';
    if (pane === '' || kind === '') continue;
    const ph = seatPhase(log, s.name, s.role);
    let task = ph?.task ?? '', when = agoMin(ph?.when ?? ''), title = '', rnd = '';
    let phase = seatFollow(log, task, ph?.phase ?? '', s.role, ph?.at ?? 0);
    if (task.startsWith('CANDIDATE-')) title = `tests ${candidateTasks(readOr(`${t.teamDir}/tasks/${task}.md`) ?? '')}`;
    else if (task.startsWith('T-')) { title = clip(60, taskTitle(tasks ?? '', task)); rnd = roundOf(log, task); }
    if (s.role === 'observer') {
      phase = 'WATCHING'; task = 'loss'; when = '';
      const row = (readOr(`${t.teamDir}/observer/NOW.md`) ?? '').split('\n').find((r) => r.startsWith('Largest loss:'));
      title = clip(60, (row ?? '').replace(/^Largest loss: */, ''));
    } else if (s.role === 'planner') {
      const pl = planState(log);
      if (pl !== undefined) { task = pl.task; phase = pl.phase; when = agoMin(pl.when); title = clip(60, pl.goal); }
    }
    if (phase === '') phase = 'idle';
    const meta = `${rnd === '' ? '' : `r${rnd}${DOT}`}${when}`;
    const sig = `${pane}|${kind}|${task}|${phase}|${title}|${meta}`;
    if ((readOr(`${dir}/${s.name}`) ?? '').replace(/\n+$/, '') === sig) continue;
    const args = ['pane', 'report-metadata', pane, '--source', 'squad:seat', '--agent', kind, '--display-agent', s.name,
      ...(task === '' ? [] : ['--title', `${task}${title === '' ? '' : `${DOT}${title}`}`]),
      '--state-label', `working=${phase}`, '--state-label', `idle=${phase}`, '--state-label', `done=${phase}`, '--state-label', 'blocked=NEEDS YOU',
      '--token', `role=${s.role}`, '--token', `ticket=${task || '-'}`, '--token', `task=${title || ' '}`, '--token', `phase=${phase}`, '--token', `when=${meta || ' '}`];
    if (herdr(t.teamDir, args).ok) writeFileSync(B(`${dir}/${s.name}`), B(sig));
  }
  // the team's header under its workspace: progress, the lock, and how many seats need the owner
  const { merged, total } = tasksDone(tasks ?? '');
  const heavy = `${env('SQUAD_HEAVY_DIR') || `${env('XDG_CACHE_HOME') || `${env('HOME')}/.cache`}/squad/heavy`}/lock`;
  let lock = 'free';
  try {
    const f = (readlinkSync(B(heavy), { encoding: 'buffer' }) as Buffer).toString('latin1').split('\n')[0]!.split(':');
    const own = f.length === 1 ? f[0]! : [f[0]!, ...(f.length >= 3 ? [f[2]!] : [])].join(':'); // cut -d: -f1,3
    if (own !== '') lock = `${own.split('@')[0]} ${Math.trunc((nowS() - Number(own.slice(own.lastIndexOf(':') + 1))) / 60)}m`;
  } catch { /* no lock */ }
  let ws = '';
  const wl = herdr(t.teamDir, ['workspace', 'list']);
  try {
    const j = JSON.parse(utf8(wl.out)) as { result?: { workspaces?: unknown[] } };
    const w = (j.result?.workspaces ?? []).find((x) => (x as Record<string, unknown>)?.label === `${utf8(base)} team`) as Record<string, unknown> | undefined;
    if (w !== undefined) ws = jqText(w.workspace_id) ?? 'null';
  } catch { /* no list */ }
  const sig = `${ws}|${merged}/${total}|${lock}|${needs}`;
  if (ws !== '' && (readOr(`${dir}/.team`) ?? '').replace(/\n+$/, '') !== sig) {
    if (herdr(t.teamDir, ['workspace', 'report-metadata', ws, '--source', 'squad:team', '--token', `team=${merged}/${total} merged`, '--token', `lock=lock ${lock}`,
      '--token', `needs=${needs > 0 ? `${needs} need you` : 'nobody waits'}`]).ok) writeFileSync(B(`${dir}/.team`), B(sig));
  }
  // the Agents list: squad's seats, the ones that need the owner first (one view per herdr server)
  if (!existsSync(B(`${dir}/.view`)) && socketCall(t, 'agent.view.set', VIEW)) writeFileSync(B(`${dir}/.view`), '');
  const session = t.conf.settings.get('session') || base.replace(/[^A-Za-z0-9._\n-]/g, '-');
  try { mkdirSync(B(`${env('HOME')}/.config/squad/teams`), { recursive: true }); writeFileSync(B(`${env('HOME')}/.config/squad/teams/${session}`), B(`${t.teamDir}\n`)); } catch { /* as bash: || true */ }
}

