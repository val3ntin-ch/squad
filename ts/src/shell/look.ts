// The watch's look at the seats (bash's watch_once): each seat's trouble is logged and told once, a dev with no task is
// reported, herdr's conversation ids are kept for resume, the states are marked; then the screen is printed.
import { existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync, appendFileSync, lstatSync } from 'node:fs';
import { openTasks } from '../core/project.ts';
import { agentsRead, seatState } from '../core/seat.ts';
import { bar, DASH, openRows, seatMarkChar, signInError, tasksLines, troubleHint, type Trouble } from '../core/look.ts';
import { vNotify } from './alert.ts';
import { entries, heavyDir, linkHeld, seatBusy } from './busy.ts';
import { herdr, paneText } from './herdr.ts';
import { readLines, transactSync } from './ledger.ts';
import { tellLead } from './queue.ts';
import { nowS, seatNowIO, type Team } from './seat.ts';
import { usageClaude, usageCodex } from './usage.ts';
import { hm, numIn, put } from './watch.ts';
import { sq } from './self.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const cat = (f: string): string | undefined => { try { return readFileSync(B(f)).toString('latin1').replace(/\n+$/, ''); } catch { return undefined; } };
const isFile = (f: string): boolean => { try { return statSync(B(f)).isFile(); } catch { return false; } };
const touch = (f: string): void => writeFileSync(B(f), '');
const rm = (...fs: string[]): void => { for (const f of fs) rmSync(B(f), { force: true }); };
const link = (f: string): string | undefined => { try { return readlinkSync(B(f), 'latin1'); } catch { return undefined; } };

const logEvent = (t: Team, seat: string, task: string, event: string, detail = ''): void => {
  transactSync(t.teamDir, t.conf, () => ({ ok: true, events: [{ seat, task, event, detail }] }));
};

// SEAT_EVENTS: the watch's findings about a seat, and the state each one says
const SAYS: Record<string, string> = { SEAT_BLOCKED: 'dialog', SEAT_DEAD: 'stopped', SEAT_GONE: 'stopped', SEAT_RESTART: 'starting' };
export function seatLogEvent(t: Team, seat: string, task: string, event: string, detail = ''): void {
  logEvent(t, seat, task, event, detail);
  if (SAYS[event] !== undefined) seatMark(t, seat, SAYS[event]);
}

// seat_mark: keep the state with its time, only on a change
export function seatMark(t: Team, seat: string, state: string): void {
  const f = `${t.teamDir}/seats/${seat}.state`;
  const old = (cat(f) ?? '').split('\n')[0]!.replace(/^[ \t]+/, '').split(/[ \t]/)[0]!;
  if (old === state) return;
  try { mkdirSync(B(`${t.teamDir}/seats`), { recursive: true }); put(f, `${state} ${nowS()}`); } catch { /* as bash: 2>/dev/null || true */ }
}

export const upRuns = (t: Team): boolean => linkHeld(`${t.teamDir}/up.lock`);

// record_sessions: herdr knows each running seat's conversation; keep it for resume
function recordSessions(t: Team, json: string): void {
  let agents: unknown[] = [];
  try { const a = (JSON.parse(json) as { result?: { agents?: unknown } }).result?.agents; if (Array.isArray(a)) agents = a; } catch { /* no list */ }
  mkdirSync(B(`${t.teamDir}/seats`), { recursive: true });
  for (const s of t.conf.seats) {
    const v = agents.filter((a) => (a as { name?: unknown })?.name === s.name)
      .map((a) => (a as { agent_session?: { value?: unknown } }).agent_session?.value)
      .filter((x) => x !== undefined && x !== null && x !== false)[0];
    const id = v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
    const f = `${t.teamDir}/seats/${s.name}`;
    // an id from before the floor is stale (a /clear's hook wrote a newer one after this list was taken)
    if (id !== '' && id !== cat(`${f}.session`) && !beforeFloor(f, id)) writeFileSync(B(`${f}.session`), B(`${id}\n`));
    if (id !== '' && !(cat(`${f}.sessions`) ?? '').split('\n').includes(id)) appendFileSync(B(`${f}.sessions`), B(`${id}\n`));
  }
}
function beforeFloor(f: string, id: string): boolean {
  const ln = (cat(`${f}.sessions`) ?? '').split('\n').indexOf(id) + 1;
  const fl = cat(`${f}.floor`) ?? '0';
  return ln > 0 && /^[0-9]+$/.test(fl) && ln <= Number(fl);
}

interface Ctx { t: Team; repo: string; json: string; read: ReturnType<typeof agentsRead>; now: number; owner: string }
const setting = (t: Team, k: string, d: string): string => t.conf.settings.get(k) ?? d;

function seatTrouble(c: Ctx, name: string, task: string, text: string, is: string): Trouble {
  const st = seatState(c.json, name, c.read) ?? '';
  const f = `${c.t.teamDir}/observer/.seen/${name}`;
  if (st === 'working') { rm(f); return ''; }
  if (st === 'off') return task !== '' && !upRuns(c.t) ? 'dead' : '';
  if (signInError(text)) return 'login';
  // a seat that shows a dialog is blocked, never stalled: in a narrow pane herdr shows a seat with a question as idle
  if (st === 'blocked' || is === 'dialog') { rm(f); return 'blocked'; }
  if (task === '') { rm(f); return ''; }
  if (seatBusy(c.t, c.repo, name) !== '') { rm(f); return ''; } // its heavy run, the heavy queue, or background work
  mkdirSync(B(`${c.t.teamDir}/observer/.seen`), { recursive: true });
  let since = numIn(f);
  if (!(since > 0)) { since = c.now; writeFileSync(B(f), `${c.now}\n`); } // the hook can remove the clock at any moment
  return c.now - since >= Number(setting(c.t, 'stall_minutes', '15')) * 60 ? 'stalled' : '';
}

function alertTrouble(c: Ctx, name: string, kind: Trouble, task: string): void {
  const d = `${c.t.teamDir}/observer/.alerted`;
  const f = `${d}/${name}`;
  mkdirSync(B(d), { recursive: true });
  if (cat(f) === kind) {
    if (!existsSync(B(`${f}.untold`))) return; // logged, and the lead could not be told yet: only the message, again
  } else {
    // the mark last: a kill before it logs and tells again at the next look (twice at worst, never not at all)
    touch(`${f}.untold`);
    seatLogEvent(c.t, name, task || '-', `SEAT_${kind.toUpperCase()}`); // the watch's own finding, never the seat's BLOCKED
    writeFileSync(B(f), `${kind}\n`);
  }
  if (name === c.t.conf.lead) { rm(`${f}.untold`); return; }
  // seat_restart on: the watch starts a gone seat again itself, so the line waits until squad has stopped restarting it
  if (kind === 'dead' && setting(c.t, 'seat_restart', 'off') === 'on' && !existsSync(B(`${c.t.teamDir}/observer/.watchdog/restart-${name}.stopped`))) { touch(`${f}.untold`); return; }
  const hint = troubleHint(kind, name, c.owner, Number(setting(c.t, 'stall_minutes', '15')), sq());
  if (tellLead(c.t, `[squad] ${name} is ${kind}${task ? ` on ${task}` : ''}: ${hint}. (Notification: first finish what you were doing.)`)) rm(`${f}.untold`);
  else touch(`${f}.untold`);
}

// idle_dev_check: a dev with nothing to do is reported to the lead, and later to the owner when tasks are open
function idleDevCheck(c: Ctx, name: string, state: string, task: string, is: string): void {
  const d = `${c.t.teamDir}/observer/.idle`;
  const f = `${d}/${name}`, a = `${f}.told`;
  if (!(Number(setting(c.t, 'idle_minutes', '5')) > 0)) return;
  if (task !== '' || state === 'working' || state === 'off' || seatBusy(c.t, c.repo, name) !== '' || is === 'dialog') { rm(f, a, `${a}.owner`); return; }
  const { open, waits } = openRows(cat(`${c.t.teamDir}/TASKS.md`) ?? '', c.owner);
  // the work is done: the reminder would only cost the lead a turn; the idle time counts from the next open row
  if (open === 0 && isFile(`${c.t.teamDir}/READY.md`)) { rm(f, a, `${a}.owner`); return; }
  mkdirSync(B(d), { recursive: true });
  const since = numIn(f) || c.now;
  if (since === c.now) writeFileSync(B(f), `${c.now}\n`);
  const m = Math.trunc((c.now - since) / 60);
  if (c.now - since >= Number(setting(c.t, 'idle_minutes', '5')) * 60 && !isFile(a)
    && tellLead(c.t, `[squad] ${name} has had no task for ${m} min: write its next brief and dispatch it (${sq()} dispatch ${name} <ID>). (Notification: first finish what you were doing.)`)) {
    touch(a); // told; a lead that shows a dialog is told at a later tick
    logEvent(c.t, name, '-', 'IDLE', `no task for ${m} min`);
  }
  if (c.now - since >= Number(setting(c.t, 'idle_owner_minutes', '30')) * 60 && !isFile(`${a}.owner`)) {
    if (open <= 0) return;
    const nw = waits === '' ? 0 : waits.split(/\s+/).length;
    touch(`${a}.owner`);
    logEvent(c.t, name, '-', 'IDLE', `no task for ${m} min, ${open} open task(s)${waits ? `, ${nw} wait for ${c.owner} (${waits})` : ''}: ${c.owner} is told`);
    vNotify(c.t, `squad: ${name} has no task`, `${name} has had no task for ${m} min; ${open} open task(s) in TASKS.md${waits ? `; ${nw} wait for ${c.owner}: ${waits}` : ''}.`);
  }
}

export function usageLine(now: number): string {
  let line = '';
  for (const [name, json] of [['Claude', usageClaude()], ['Codex', usageCodex()]] as const) {
    if (json === '') { if (name === 'Claude') line += `${name} ${DASH}   `; continue; }
    const j = JSON.parse(json) as Record<string, unknown>;
    const v = (k: string): string => (j[k] === undefined || j[k] === null ? 'null' : String(j[k]));
    line += `${name} 5h ${bar(v('p5'), v('r5'), now)} 7d ${bar(v('p7'), v('r7'), now)}`;
    const p5 = typeof j.p5 === 'number' ? j.p5 : 0, r5 = typeof j.r5 === 'number' ? j.r5 : 0;
    if (p5 >= 80 && r5 > now) line += ` (5h back ${hm(Math.trunc(r5))})`; // nearly used up: when it comes back
    line += '   ';
  }
  return line.endsWith('   ') ? line.slice(0, -3) : line;
}

function heavyStatus(): string {
  const h = heavyDir();
  const out: string[] = [];
  const val = link(`${h}/lock`) ?? '';
  if (val !== '') { const [seat = '', , since = ''] = val.split(':'); out.push(`lock: ${seat} since ${hm(Number(since))}: ${cat(`${h}/lock.cmd`) ?? ''}`); }
  else out.push('lock: free');
  const names = entries(`${h}/queue`).filter((n) => isFile(`${h}/queue/${n}`)).map((n) => n.split('-').slice(2).join('-'));
  if (names.length) out.push(`queue: ${names.join(' ')}`);
  return out.map((l) => `${l} `).join('');
}

// watch_once: one look; returns the screen
export function watchOnce(t: Team, repo: string): string {
  const color = process.stdout.isTTY === true && (process.env.NO_COLOR ?? '') === '';
  const list = herdr(t.teamDir, ['agent', 'list']);
  const json = list.ok ? list.out.replace(/\n+$/, '') : '{"result":{"agents":[]}}';
  const listed = list.ok ? '' : 'unreadable';
  const c: Ctx = { t, repo, json, read: agentsRead(json), now: nowS(), owner: setting(t, 'owner_name', 'the owner') };
  const opens = openTasks(readLines(t.teamDir), t.conf.lead);
  recordSessions(t, json);
  const up = t.conf.seats.some((s) => (seatState(json, s.name, c.read) ?? '') !== 'off'); // a team that is down is not in trouble
  let states = '';
  let task = '';
  for (const s of t.conf.seats) {
    const state = seatState(json, s.name, c.read) ?? '';
    let trouble: Trouble = '';
    // a seat at work, or one that is off, is not read: one look at the screen answers this tick's checks
    const text = state === 'working' || state === 'off' ? '' : paneText(t.teamDir, s.name);
    const is = seatNowIO(t, s.name, listed || json, text);
    if (up) {
      task = opens.get(s.name) ?? '';
      trouble = seatTrouble(c, s.name, task, text, is);
      if (trouble !== '') alertTrouble(c, s.name, trouble, task);
      else rm(`${t.teamDir}/observer/.alerted/${s.name}`, `${t.teamDir}/observer/.alerted/${s.name}.untold`);
    }
    seatMark(t, s.name, is);
    if (up && s.role === 'dev') idleDevCheck(c, s.name, state, task, is);
    let mark = seatMarkChar(state);
    if (color && state === 'working') mark = `\x1b[36m${seatMarkChar('working')}\x1b[0m`;
    if (color && state === 'blocked') mark = '\x1b[1;31m!\x1b[0m';
    if (trouble !== '') mark = color ? `${mark}\x1b[1;31m ${trouble}\x1b[0m` : `${mark} ${trouble}`;
    states += `${s.name} ${mark}  `;
  }
  let raw = ''; try { raw = readFileSync(B(`${t.teamDir}/events.log`)).toString('latin1'); } catch { /* no events yet */ }
  if (raw.endsWith('\n')) raw = raw.slice(0, -1);
  const ev = raw.split('\n').at(-1) ?? ''; // tail -1
  let out = '\x1b[H\x1b[2J';
  out += ` ${usageLine(c.now)}\n`;
  const tasks = cat(`${t.teamDir}/TASKS.md`);
  if (tasks !== undefined) out += tasksLines(tasks, color);
  out += ` ${states}${ev ? `  last: ${ev}` : ''}\n`;
  try { if (lstatSync(B(`${heavyDir()}/lock`)).isSymbolicLink()) out += ` ${heavyStatus()}\n`; } catch { /* no lock */ }
  return out;
}
