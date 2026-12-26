// The watch's per-seat tick (bash's seats_tick and seat_restart): a seat that waits for the owner, is stuck, is gone or
// runs without its squad options. The owner is told while it holds; with seat_restart on, the seat is started again.
import { utf8 } from './bytes.ts';
import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { defaultTaskLine, type Reports } from '../core/guards.ts';
import { troubleHint } from '../core/look.ts';
import { openTasks } from '../core/project.ts';
import { pastTime, agentsRead, hasMenu, inputEmpty, seatState } from '../core/seat.ts';
import { ownerAlert, ownerAlertEnd } from './alert.ts';
import { entries, queueLockHeld, seatBusy } from './busy.ts';
import { herdr, paneText } from './herdr.ts';
import { readLines } from './ledger.ts';
import { leadLine } from './queue.ts';
import { paths, startSeat } from './start.ts';
import { seatLogEvent, upRuns } from './look.ts';
import { endWait, nowS, ownerWaitOpenIO, SEAT_NOW, seatMayTypeIO, seatSend, waitForState, waitReady, type Team } from './seat.ts';
import { alive, hm, put, timeIn } from './watch.ts';
import { sq } from './self.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const cat = (f: string): string | undefined => { try { return readFileSync(B(f)).toString('latin1').replace(/\n+$/, ''); } catch { return undefined; } };
const isFile = (f: string): boolean => { try { return statSync(B(f)).isFile(); } catch { return false; } };
const rm = (...fs: string[]): void => { for (const f of fs) rmSync(B(f), { force: true }); };
const line = (f: string, n: number): string => (cat(f) ?? '').split('\n')[n - 1] ?? ''; // head -1 / sed -n 'Np'
const setting = (t: Team, k: string, d: string): string => t.conf.settings.get(k) ?? d;
const json = (s: string): unknown => { try { return JSON.parse(s); } catch { return undefined; } };
const list = (j: unknown, ...path: string[]): unknown[] => { const v = path.reduce<unknown>((o, k) => (o !== null && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), j); return Array.isArray(v) ? v : []; };
const field = (o: unknown, k: string): unknown => (o !== null && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined);

const BLOCKED_MINUTES = 5; // a seat blocked this long (and no hook told squad sooner): tell the owner
const RESTART_GAP_MINUTES = 10; // at most one automatic restart of a seat in this time
const RESTART_MAX = 3; // restarts of a seat in one hour before squad stops and tells the owner, until 'squad up'
const BARE = 'it ran without its squad options';
const loadsRole = (kind: string): boolean => kind === 'claude' || kind === 'codex';

// seat_question: the first line of what it asks, from its screen, at most 200 characters
function seatQuestion(t: Team, seat: string): string {
  const rows = `${paneText(t.teamDir, seat)}\n`.split('\n').slice(0, -1).slice(-15)
    .map((l) => l.replace(/^[ \t\v\f\r\xe2\x94\x82]*/, '').replace(/[ \t\v\f\r\xe2\x94\x82]*$/, '')) // sed's [[:space:]│] in the C locale: bytes
    .filter((l) => l !== '');
  const q = rows.find((l) => l.includes('?')) ?? rows[0] ?? '';
  const chars = [...utf8(q)].slice(0, 200).join('');
  return Buffer.from(chars, 'utf8').toString('latin1');
}

// pane process-info: the command lines of its foreground processes, or undefined when herdr does not answer
function cmdlines(t: Team, pane: string): string[] | undefined {
  const r = herdr(t.teamDir, ['pane', 'process-info', '--pane', pane]);
  const j = json(r.out);
  if (j === undefined) return undefined;
  return list(j, 'result', 'process_info', 'foreground_processes').map((p) => field(p, 'cmdline')).filter((c): c is string => typeof c === 'string');
}

// seat_options: yes | no | '' (not known): the seat's process carries its seat file
export function seatOptions(t: Team, agents: string, name: string, kind: string): string {
  const pane = list(json(agents), 'result', 'agents').filter((a) => field(a, 'name') === name).map((a) => field(a, 'pane_id')).find((p) => p !== undefined && p !== null && p !== false);
  if (typeof pane !== 'string' || pane === '') return '';
  const cl = (cmdlines(t, pane) ?? []).join('\n');
  return cl.includes(`${t.teamDir}/seats/${name}.md`) ? 'yes' : cl.includes(kind) ? 'no' : ''; // only a shell, or no answer: decide nothing
}

// pane_shell: its foreground is only a bare shell
const paneShell = (t: Team, pane: string): boolean => {
  const c = cmdlines(t, pane) ?? [];
  return c.length > 0 && c.every((x) => /^-?([^ ]*\/)?(zsh|bash|sh|fish)$/.test(x));
};

// seat_restart: start the seat again with its full options (start_seat, as 'squad up' does); true when it runs again
function seatRestart(t: Team, repo: string, name: string, kind: string, task: string, why: string, self: readonly string[]): boolean {
  if (upRuns(t)) return false; // 'squad up' runs: it starts the seats itself
  const mk = `${t.teamDir}/observer/.watchdog`;
  const f = `${mk}/restart-${name}`;
  const now = nowS();
  if (!existsSync(B(`${f}.stopped`))) {
    const n = (cat(f) ?? '').split('\n').map((l) => l.trim().split(/[ \t]+/)[0]!).filter((x) => /^[1-9][0-9]*$/.test(x) && Number(x) > now - 3600 && Number(x) <= now + 60).length;
    if (n >= RESTART_MAX) { writeFileSync(B(`${f}.stopped`), ''); seatLogEvent(t, name, task || '-', 'SEAT_RESTART_STOPPED', `${n} restarts in one hour: ${why}`); }
  }
  if (existsSync(B(`${f}.stopped`))) { // until 'squad up', or until the seat is seen healthy
    ownerAlert(t, `restart-${name}`, `squad: ${name} does not stay up`, `squad restarted it ${RESTART_MAX} times in one hour (${why}) and stopped. Read its pane, then run squad up.`);
    return false;
  }
  const last = (cat(f) ?? '').split('\n').at(-1) ?? '';
  if (now - pastTime(last, now) < RESTART_GAP_MINUTES * 60) return false;
  const ws = list(json(herdr(t.teamDir, ['workspace', 'list']).out), 'result', 'workspaces').find((w) => field(w, 'label') === `${basename(repo)} team`);
  const wsId = field(ws, 'workspace_id');
  let pane = '';
  if (typeof wsId === 'string' && wsId !== '') {
    const p = field(list(json(herdr(t.teamDir, ['pane', 'list', '--workspace', wsId]).out), 'result', 'panes').find((x) => field(x, 'label') === name), 'pane_id');
    if (typeof p === 'string') pane = p;
  }
  if (pane === '') { // its pane is closed: only 'squad up' lays out a new one
    ownerAlert(t, `restart-${name}`, `squad: ${name} is gone`, `Its pane is closed${task ? ` and ${task} is open` : ''}: run squad up.`);
    return false;
  }
  // the tick's state is old by now: read it again, and type only into a seat that is free
  const l = herdr(t.teamDir, ['agent', 'list']);
  const agents = l.ok ? l.out.replace(/\n+$/, '') : '';
  const st = seatState(agents, name) ?? '';
  let hold = '';
  if (st === 'idle' || st === 'done') {
    if (seatBusy(t, repo, name) !== '') hold = 'it has a run, a place in the heavy queue or background work';
    else if (queueLockHeld(t, name)) hold = 'a dispatch is being delivered to it';
    // the input line must be empty: "/exit" would go in after a draft
    else if (!seatMayTypeIO(t, 'command', name, agents) || !waitReady(t, name, kind, 0) || !inputEmpty(paneText(t.teamDir, name))) {
      hold = `it is not at an empty prompt (a dialog, a menu, its usage limit or text in its input line; ${SEAT_NOW})`;
    }
  } else if (st === 'off') { // as 'squad up': an agent without a name in the pane is not gone; only a bare shell is typed into
    if (list(json(agents), 'result', 'agents').some((a) => field(a, 'pane_id') === pane && (field(a, 'name') ?? null) === null)) hold = 'an agent without a name runs in its pane';
    else if (!paneShell(t, pane)) hold = 'its pane does not show a bare shell';
  } else hold = `it is ${st || 'not readable'} now`;
  if (hold !== '') { // nothing is typed; the next tick looks again, and the owner is told when it stays so
    if (!isFile(`${mk}/defer-${name}`)) put(`${mk}/defer-${name}`, String(now));
    if (now - timeIn(`${mk}/defer-${name}`, now) >= RESTART_GAP_MINUTES * 60) {
      ownerAlert(t, `restart-${name}`, `squad: ${name} needs a restart`, `squad does not start it again (${why}) while ${hold}. Read its pane, then run squad up.`);
    }
    return false;
  }
  rm(`${mk}/defer-${name}`);
  appendFileSync(B(f), `${now}\n`);
  if (st !== 'off') { // the agent runs: end it at its own prompt, then start it again in the same pane
    writeFileSync(B(`${f}.undone`), ''); // squad ends it: it owes the start, also for a seat with no task
    seatSend(t, 'command', name, kind === 'codex' ? '/quit' : '/exit');
    if (!waitForState(t, name, Number(process.env.SQUAD_EXIT_WAIT || 20), ['off'])) { seatLogEvent(t, name, task || '-', 'SEAT_RESTART_FAILED', `it did not exit: ${why}`); return false; }
  }
  const seat = t.conf.seats.find((x) => x.name === name)!;
  const r = startSeat(t, paths(repo), seat, pane, self);
  if (r.failed === 'stopped') return false; // herdr stopped (logged): the seat did not fail
  if (r.failed !== 0) {
    seatLogEvent(t, name, task || '-', 'SEAT_RESTART_FAILED', `it did not become ready: ${why}`);
    ownerAlert(t, `restart-${name}`, `squad: ${name} did not start again`, `squad started it again (${why}) and it did not become ready. Read its pane, then run squad up.`);
    return false;
  }
  ownerAlertEnd(t, `restart-${name}`); rm(`${f}.undone`);
  seatLogEvent(t, name, task || '-', 'SEAT_RESTART', why);
  // a lead or a dev goes on with its open task; other seats wait for the lead's next dispatch
  if (seat.role !== 'lead' && seat.role !== 'dev') return true;
  let note = '';
  if (task !== '') {
    const lines = readLines(t.teamDir);
    let round = 0;
    for (const l of lines) if (!l.intent && l.date.includes(' ') && l.seat === name && l.task === task && l.event === 'DISPATCH') { round = 1; for (const w of l.fields.slice(l.argStart - 1)) if (/^round=[0-9]+$/.test(w)) round = Number(w.slice(6)); }
    if (!(round >= 1)) round = 1;
    const sd = `${t.teamDir}/seats`;
    const reports: Reports = {
      exists: (x) => existsSync(B(x)), isFile, testOnce: setting(t, 'test_once', 'off') === 'on',
      reviews: new Map(entries(sd).filter((n) => n.endsWith('.review') && isFile(`${sd}/${n}`)).map((n) => [n.slice(0, -'.review'.length), cat(`${sd}/${n}`) ?? ''] as const)),
    };
    note = `[squad] squad started you again at ${hm(nowS())} (${why}). Your open task: ${defaultTaskLine(seat.role, task, round, name, lines, t.teamDir, reports)}`;
  } else if (seat.role === 'lead') note = restartNote(t.teamDir, `${repo}-team`, true);
  if (note === '') return true;
  if (name === t.conf.lead) leadLine(t, note);
  else if (seatSend(t, 'message', name, note) === 0) rm(`${t.teamDir}/seats/${name}.note`);
  else put(`${t.teamDir}/seats/${name}.note`, `${task}\n${note}`);
  return true;
}

export const roleFile = (teamDir: string, role: string): string =>
  ['lead', 'dev', 'reviewer', 'tester', 'observer', 'planner', 'critic'].includes(role) ? `${teamDir}/roles/${role}.md` : '';

// restart_note: what a lead that came back in its conversation checks first
export const restartNote = (teamDir: string, wtRoot: string, lead = false): string =>
  `squad restarted the team at ${hm(nowS())}; your conversation is resumed. Before you go on, check what the stop left behind: ${sq()} heavy --status (the lock and the queue), uncommitted work in each worktree under ${wtRoot}, and ${teamDir}/events.log since the stop. Then continue from the files.${lead ? ` When nothing is above this line, squad had just cleared your conversation: first follow "After a restart" in ${roleFile(teamDir, 'lead')}.` : ''}`;

export function seatsTick(t: Team, repo: string, agents: string, self: readonly string[]): void {
  const mk = `${t.teamDir}/observer/.watchdog`;
  mkdirSync(B(mk), { recursive: true }); // watchdog_tick's own folder
  const now = nowS();
  const read = agentsRead(agents);
  const opens = openTasks(readLines(t.teamDir), t.conf.lead);
  const owner = setting(t, 'owner_name', 'the owner');
  if (!t.conf.seats.some((s) => (seatState(agents, s.name, read) ?? '') !== 'off')) return; // a team that is down is not in trouble
  for (const s of t.conf.seats) {
    const name = s.name;
    const st = seatState(agents, name, read) ?? '';
    const task = opens.get(name) ?? '';
    // the note of its restart that could not be typed then, while the same task is open (claimed before it is typed)
    let w = `${t.teamDir}/seats/${name}.note`;
    for (const q of entries(`${t.teamDir}/seats`).filter((n) => n.startsWith(`${name}.note.claim.`)).map((n) => `${t.teamDir}/seats/${n}`)) {
      if (isFile(q) && !alive(q.slice(q.lastIndexOf('.') + 1))) { try { linkSync(B(q), B(w)); } catch { /* a newer note */ } rm(q); }
    }
    const q = `${w}.claim.${process.pid}`;
    let claimed = false;
    if (st !== 'off' && isFile(w)) { try { renameSync(B(w), B(q)); claimed = true; } catch { /* another watch has it */ } }
    if (claimed) {
      if (line(q, 1) === task && seatSend(t, 'message', name, (cat(q) ?? '').split('\n').slice(1).join('\n').replace(/\n+$/, '')) !== 0) {
        try { linkSync(B(q), B(w)); } catch { /* a newer note */ }
      }
      rm(q);
    }
    // a. it waits for the owner: its hook said so, or herdr shows it blocked for BLOCKED_MINUTES (a seat with no record
    //    that herdr shows idle while its screen shows a menu counts as blocked)
    w = `${t.teamDir}/seats/${name}.owner-wait`;
    const wl = line(w, 1);
    const title = `squad: ${name} waits for you${task ? ` (${task})` : ''}`;
    if (st === 'blocked' || (!isFile(w) && (st === 'idle' || st === 'done') && hasMenu(paneText(t.teamDir, name)))) {
      if (!isFile(`${mk}/blocked-${name}`)) put(`${mk}/blocked-${name}`, String(now));
      if (isFile(w) || now - timeIn(`${mk}/blocked-${name}`, now) >= BLOCKED_MINUTES * 60) {
        const why = line(w, 2) || seatQuestion(t, name);
        ownerAlert(t, `wait-${name}`, title, why || 'It shows a prompt or a question.');
      }
    } else if (ownerWaitOpenIO(t, name, agents)) { // in a narrow pane herdr shows a seat with a question as idle
      ownerAlert(t, `wait-${name}`, title, line(w, 2) || 'It shows a prompt or a question.');
    } else { // a record that is over ends; the record of a new dialog, written meanwhile, stays
      rm(`${mk}/blocked-${name}`);
      if (isFile(w)) endWait(w, wl);
      if (!isFile(w)) ownerAlertEnd(t, `wait-${name}`);
    }
    if (st === 'working') ownerAlertEnd(t, `fail-${name}`);
    // b. stuck (the look found it): the lead was told; the owner is told too
    const kind = cat(`${t.teamDir}/observer/.alerted/${name}`) ?? '';
    if (kind === 'stalled') ownerAlert(t, `stuck-${name}`, `squad: ${name} stalled${task ? ` on ${task}` : ''}`, troubleHint('stalled', name, owner, Number(setting(t, 'stall_minutes', '15'))));
    else if (kind === 'login') ownerAlert(t, `stuck-${name}`, `squad: ${name} needs a sign-in`, troubleHint('login', name, owner, 15));
    else ownerAlertEnd(t, `stuck-${name}`);
    // c. its agent is gone with a task open (the lead: always), or it runs without its squad options
    let why = '';
    if (st === 'off') { if (!((task === '' && name !== t.conf.lead && !existsSync(B(`${mk}/restart-${name}.undone`))) || upRuns(t))) why = 'its agent was gone'; }
    else if ((st === 'idle' || st === 'done') && loadsRole(s.kind)) {
      const opt = seatOptions(t, agents, name, s.kind);
      if (opt === 'yes') { rm(`${t.teamDir}/seats/${name}.no-options`, `${mk}/bare-${name}`); ownerAlertEnd(t, `bare-${name}`); ownerAlertEnd(t, `options-${name}`); }
      else if (opt === 'no' || isFile(`${t.teamDir}/seats/${name}.no-options`)) why = BARE;
    }
    if (setting(t, 'seat_restart', 'off') !== 'on') { // the default: the watch starts no seat; it logs the case and tells the owner
      if (why === '') ownerAlertEnd(t, `gone-${name}`);
      else if (why === BARE) {
        ownerAlertEnd(t, `gone-${name}`);
        if (!existsSync(B(`${mk}/held-options-${name}`))) seatLogEvent(t, name, task || '-', 'SEAT_NO_OPTIONS', `it runs without its squad options: ${owner} is told`);
        ownerAlert(t, `options-${name}`, `squad: ${name} runs without its squad options`, `${name} runs without its squad options: end its agent in its pane when its work is finished, then run squad up.`);
      } else {
        if (!existsSync(B(`${mk}/held-gone-${name}`))) seatLogEvent(t, name, task || '-', 'SEAT_GONE', `its agent is gone: ${owner} is told`);
        ownerAlert(t, `gone-${name}`, `squad: ${name} is gone${task ? ` (${task})` : ''}`, `${name} is gone: run squad up.`);
      }
    } else if (why === BARE && existsSync(B(`${mk}/bare-${name}`))) { // started with its options and they still do not show: never a loop
      ownerAlert(t, `bare-${name}`, `squad: check ${name}'s options`, `squad started ${name} again and still cannot see its squad options in its process. Read its pane.`);
    } else if (why !== '') {
      if (seatRestart(t, repo, name, s.kind, task, why, self) && why === BARE) { writeFileSync(B(`${mk}/bare-${name}`), ''); rm(`${t.teamDir}/seats/${name}.no-options`); }
    } else { // nothing to start: a seat that runs is healthy again, so a stop of its restarts ends
      ownerAlertEnd(t, `restart-${name}`); rm(`${mk}/defer-${name}`);
      if (st !== 'off') rm(`${mk}/restart-${name}.stopped`, `${mk}/restart-${name}.undone`);
    }
  }
}
