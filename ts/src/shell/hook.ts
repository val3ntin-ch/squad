// squad-ts seat-hook <event> and session-id <seat>: the hooks of a Claude seat (stdin: the hook's JSON). They print
// nothing and never fail, so Claude Code goes on as without a hook: squad never answers for the seat, it tells the owner.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cksum, hookInput, hookQuestion, hookTool, jqCompact } from '../core/hook.ts';
import { openTasks } from '../core/project.ts';
import { limitText } from '../core/seat.ts';
import { ownerAlert, ownerAlertEnd } from './alert.ts';
import { entries } from './busy.ts';
import { readLines } from './ledger.ts';
import { seatLogEvent } from './look.ts';
import { endWait, nowS, type Team } from './seat.ts';
import { put } from './watch.ts';
import { allToOs, toOs, utf8 } from './bytes.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const cat = (f: string): string | undefined => { try { return readFileSync(B(f)).toString('latin1').replace(/\n+$/, ''); } catch { return undefined; } };
const isFile = (f: string): boolean => { try { return statSync(B(f)).isFile(); } catch { return false; } };
const rm = (...fs: string[]): void => { for (const f of fs) rmSync(B(f), { force: true }); };
const bytes = (s: string): string => Buffer.from(s, 'utf8').toString('latin1');
const parse = (s: string): unknown => { try { return JSON.parse(utf8(s)); } catch { return undefined; } };
const clip200 = (s: string): string => bytes([...utf8(s)].slice(0, 200).join(''));

// hook_args: the argument lists of this process's ancestors (one ps for all of them): the agent that ran the hook is one
function hookArgs(): string {
  const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'latin1', maxBuffer: Infinity });
  const procs = new Map<number, { ppid: number; args: string }>();
  for (const l of (r.stdout ?? '').split('\n')) { const m = /^\s*(\d+)\s+(\d+) ?(.*)$/.exec(l); if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), args: m[3]! }); }
  const out: string[] = [];
  let p = process.pid;
  for (let k = 0; k < 6; k++) {
    const pp = procs.get(p)?.ppid;
    if (pp === undefined || pp <= 1) break;
    p = pp;
    out.push(procs.get(p)?.args ?? '');
  }
  return out.join('\n');
}

// hook_seat: its pane's TEAM_ROLE, the seat file in its ancestors' arguments, or its recorded conversation
function hookSeat(t: Team, j: unknown, args: () => string): string {
  let s = process.env.TEAM_ROLE ?? '';
  if (s === '') {
    const re = new RegExp(`.*${t.teamDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/seats/([a-z][a-z0-9_-]*)\\.md`);
    for (const l of args().split('\n')) { const m = re.exec(l); if (m) { s = m[1]!; break; } }
  }
  if (s === '') {
    const id = (j as { session_id?: unknown } | undefined)?.session_id;
    if (typeof id === 'string' && id !== '') {
      for (const n of entries(`${t.teamDir}/seats`).filter((x) => x.endsWith('.session'))) {
        if (isFile(`${t.teamDir}/seats/${n}`) && cat(`${t.teamDir}/seats/${n}`) === bytes(id)) { s = n.slice(0, -'.session'.length); break; }
      }
    }
  }
  return s !== '' && t.conf.seats.some((x) => x.name === s) ? s : '';
}

// detached owner_alert: the seat's dialog does not wait for the notification
const detachedAlert = (self: readonly string[], key: string, title: string, body: string): void => {
  const os = (a: string): string => Buffer.from(a, 'latin1').toString(); // the texts are latin1-held bytes; self is a native path
  spawn(toOs(self[0]!), [...allToOs(self.slice(1)), '_owner-alert', os(key), os(title), os(body)], { detached: true, stdio: 'ignore' }).unref();
};

// PostToolUse runs after every tool of every seat: it ends at once when no seat has an open wait
export const hookNeedsTeam = (teamDir: string, ev: string): boolean =>
  !(ev === 'PostToolUse' || ev === 'PostToolUseFailure') || entries(`${teamDir}/seats`).some((n) => n.endsWith('.owner-wait'));

export function seatHook(t: Team, event: string, stdin: string, self: readonly string[]): void {
  const now = nowS();
  const ev = event === 'PostToolUseFailure' ? 'PostToolUse' : event; // a tool that failed has ended too
  const j = parse(stdin);
  let args0: string | undefined;
  const args = (): string => (args0 ??= hookArgs()); // the process list only when TEAM_ROLE does not name the seat, or at a start
  const seat = hookSeat(t, j, args);
  if (seat === '') return;
  const sd = `${t.teamDir}/seats`;
  let w = `${sd}/${seat}.owner-wait`;
  const wl = (cat(w) ?? '').split('\n')[0] ?? '';
  const [wat0 = '', wn = '', , ws = ''] = wl.trim().split(/[ \t]+/);
  const wat = /^[0-9]+$/.test(wat0) ? Number(wat0) : 0;
  // the call the event is for: its tool and a checksum of its input (a question: of its questions)
  const n0 = j === undefined ? '-' : hookTool(j);
  const sum = String(cksum(j === undefined ? new Uint8Array() : new TextEncoder().encode(`${jqCompact(hookInput(j), true)}\n`)));
  // the dialog is over when the call it asked for ended (that tool with that input), the turn ended, a prompt was
  // submitted, or the session started again; a record of a new dialog, written meanwhile, stays
  if (ev === 'PostToolUse' && !(isFile(w) && n0 === wn && (ws === '' || sum === ws))) return;
  if (['PostToolUse', 'Stop', 'UserPromptSubmit', 'SessionStart'].includes(ev) && isFile(w) && endWait(w, wl)) ownerAlertEnd(t, `wait-${seat}`);
  if (['Stop', 'UserPromptSubmit', 'SessionStart'].includes(ev)) rm(`${t.teamDir}/observer/.seen/${seat}`, `${sd}/${seat}.limit`); // its stall clock and usage limit end
  if (ev === 'PostToolUse' || ev === 'UserPromptSubmit') return;
  const openTask = (): string => openTasks(readLines(t.teamDir), t.conf.lead).get(seat) ?? ''; // read only where it is used: the log can be long
  const field = (k: string): unknown => (j !== null && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>)[k] : undefined);
  const str = (v: unknown): string => (v === undefined || v === null || v === false ? '' : bytes(typeof v === 'string' ? v : jqCompact(v)));
  if (ev === 'PermissionRequest' || ev === 'AskUserQuestion') { // the seat waits for the owner: the record, and the owner is told at once
    const n = ev === 'PermissionRequest' ? n0 : 'AskUserQuestion';
    if (isFile(w) && now - wat < 10 && `${n} ${sum}` === `${wn} ${ws}`) return; // the same wait, reported by both settings files
    const q = j === undefined ? '' : clip200(bytes(hookQuestion(j, ev === 'AskUserQuestion')).split('\n')[0]!);
    mkdirSync(B(sd), { recursive: true });
    let src = 0; try { for (const c of readFileSync(B(`${t.teamDir}/events.log`))) if (c === 10) src++; } catch { /* no events.log yet */ } // wc -l
    const wait = `${now} ${n || '-'} ${src} ${sum}`;
    put(w, `${wait}\n${q}`); // line 1: when, the tool, the length of events.log then, the checksum
    ownerAlertEnd(t, `wait-${seat}`);
    // the owner is told by a process of its own, which reads the seat's open task: the dialog waits for neither
    const os = (a: string): string => Buffer.from(a, 'latin1').toString();
    spawn(toOs(self[0]!), [...allToOs(self.slice(1)), '_wait-alert', os(seat), os(q), os(wait)], { detached: true, stdio: 'ignore' }).unref();
  } else if (ev === 'StopFailure') { // the turn ended on an error of the service: a usage limit, a sign-in error
    const err = str(field('error')) || 'error';
    const task = openTask();
    w = err === 'rate_limit' ? 'limit' : 'fail'; // a usage limit: the watchdog's own key, so one notification
    if (!existsSync(B(`${t.teamDir}/observer/.watchdog/held-${w}-${seat}`))) seatLogEvent(t, seat, task || '-', 'SEAT_STOPPED', err);
    if (err === 'rate_limit') {
      const q = limitText(str(field('last_assistant_message')) || str(field('error_details')));
      if (q !== '-') { mkdirSync(B(sd), { recursive: true }); put(`${sd}/${seat}.limit`, `${now} ${q}`); }
      if ((t.conf.settings.get('limit_fallback') ?? '') === '') detachedAlert(self, `limit-${seat}`, `squad: ${seat} at its usage limit`, 'Its turn stopped (rate_limit). It waits for you: answer its pane, or set limit_fallback <model> in team.conf.');
    } else { // told once until the seat works again (the per-seat tick ends it)
      detachedAlert(self, `fail-${seat}`, `squad: ${seat} stopped: ${err}`, `Its turn ended on an error${task ? ` with ${task} open` : ''}. Read its pane${err === 'authentication_failed' ? ' and run /login there' : ''}.`);
    }
  } else if (ev === 'SessionStart') { // started or resumed without squad's options (herdr resumed it bare)
    const src = str(field('source'));
    if (src !== 'startup' && src !== 'resume') return;
    if (args().includes(`${t.teamDir}/seats/${seat}.md`)) { rm(`${sd}/${seat}.no-options`); ownerAlertEnd(t, `options-${seat}`); return; }
    if (!isFile(`${sd}/${seat}.no-options`)) { // once per seat; the owner is told here too: the watch may not run
      seatLogEvent(t, seat, '-', 'SEAT_NO_OPTIONS', `source=${src}: it runs without its squad options`);
      detachedAlert(self, `options-${seat}`, `squad: ${seat} runs without its squad options`, `${seat} runs without its squad options: end its agent in its pane when its work is finished, then run squad up.`);
    }
    writeFileSync(B(`${sd}/${seat}.no-options`), '');
  } else if (ev === 'Stop') { // the turn ended: how many background tasks the seat still waits for (0: free), and when
    if (j === undefined) return;
    const bg = field('background_tasks');
    if (bg === true) return; // jq: the length of a boolean fails
    const n = bg === undefined || bg === null || bg === false ? 0 : Array.isArray(bg) ? bg.length : typeof bg === 'string' ? [...bg].length : typeof bg === 'number' ? Math.abs(bg) : Object.keys(bg as object).length;
    mkdirSync(B(sd), { recursive: true }); put(`${sd}/${seat}.background`, `${n} ${now}`);
  }
}

// session_id: the SessionStart hook that records the seat's conversation for resume
// the hook's detached alert of a dialog: the title names the seat's open task, as bash's hook does
export function waitAlert(t: Team, seat: string, q: string, wait: string): void {
  if ((cat(`${t.teamDir}/seats/${seat}.owner-wait`) ?? '').split('\n')[0] !== wait) return; // that dialog ended: a newer one has its own alert
  const task = openTasks(readLines(t.teamDir), t.conf.lead).get(seat) ?? '';
  ownerAlert(t, `wait-${seat}`, `squad: ${seat} waits for you${task ? ` (${task})` : ''}`, q || 'It shows a prompt or a question.');
}

export function sessionId(teamDir: string, seat: string, stdin: string): void {
  const j = parse(stdin);
  const g = (k: string): string => { const v = j !== null && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>)[k] : undefined; return v === undefined || v === null || v === false ? '' : bytes(typeof v === 'string' ? v : jqCompact(v)); };
  if (j === undefined) return;
  const id = g('session_id');
  if (seat === '' || id === '') return;
  const sd = `${teamDir}/seats`;
  mkdirSync(B(sd), { recursive: true }); writeFileSync(B(`${sd}/${seat}.session`), B(`${id}\n`));
  const source = g('source');
  if (['startup', 'resume', 'clear'].includes(source)) rm(`${sd}/${seat}.background`); // a compaction keeps what it waits for
  // a conversation from before the floor in use again (the owner wrote it into .session): it counts again
  const list = `${sd}/${seat}.sessions`;
  const lines = (): string[] => { const c = cat(list); return c === undefined || c === '' ? [] : c.split('\n'); };
  const ln = lines().indexOf(id) + 1;
  const fl = cat(`${sd}/${seat}.floor`) ?? '0';
  if (ln > 0 && /^[0-9]+$/.test(fl) && ln <= Number(fl)) {
    writeFileSync(B(`${list}.tmp`), B([...lines().filter((x) => x !== id), id].map((x) => `${x}\n`).join('')));
    renameSync(B(`${list}.tmp`), B(list));
    put(`${sd}/${seat}.floor`, String(Number(fl) - 1));
  }
  if (!lines().includes(id)) appendFileSync(B(list), B(`${id}\n`)); // every one, for 'squad tokens'
  if (source === 'clear') put(`${sd}/${seat}.floor`, String(lines().indexOf(id) + 1 - 1)); // a /clear is a blank page
}
