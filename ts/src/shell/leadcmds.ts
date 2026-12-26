// The lead's short commands (ticket 048e), as bash's: squad seen, squad wait-owner, squad notify.
import { Effect } from 'effect';
import { readFileSync, rmSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { seatBusy } from './busy.ts';
import { openTasks } from '../core/project.ts';
import { seatState } from '../core/seat.ts';
import { agentList } from './herdr.ts';
import { vNotify } from './alert.ts';
import { die } from './die.ts';
import { logEvent, readLines } from './ledger.ts';
import { nowS, SEAT_NOW, seatMayTypeIO, seatSend, type Team } from './seat.ts';
import { put } from './watch.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const owner = (t: Team): string => t.conf.settings.get('owner_name') ?? 'the owner';
const role = (): string => process.env.TEAM_ROLE ?? '';
const hhmm = (): string => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

// squad seen <task>: the lead read the pending notices of a task, and they need no event of its own
export const seen = (t: Team, args: readonly string[]) => Effect.gen(function* () {
  if (args.length !== 1) return yield* die('usage: squad seen <task>');
  const task = args[0]!;
  if (!TASK.test(task)) return yield* die(`task id '${task}' must be letters, digits, '.', '_' or '-' (for example T-001).`);
  if (role() !== '' && role() !== t.conf.lead) return yield* die(`only the lead (or ${owner(t)} at a terminal) runs squad seen.`);
  yield* logEvent(t.teamDir, t.conf, t.conf.lead, task, 'SEEN');
  return `${task}: its pending notices are not sent again.\n`;
});

// squad wait-owner "<what>" | --done: a chosen wait for the owner, who is told now and reminded
export const waitOwner = (t: Team, repo: string, args: readonly string[]) => Effect.gen(function* () {
  const f = `${t.teamDir}/owner-wait`;
  let what = args[0] ?? '';
  const now = nowS();
  if (role() !== '' && role() !== t.conf.lead) return yield* die(`${role()} cannot set the team's wait for ${owner(t)}: only the lead runs squad wait-owner (report BLOCKED with squad done).`);
  if (what === '--done') {
    let set = true; try { readFileSync(B(f)); } catch { set = false; }
    if (!set) return `no wait for ${owner(t)} is set.\n`;
    rmSync(B(f), { force: true }); rmSync(B(`${f}.reminded`), { force: true });
    yield* logEvent(t.teamDir, t.conf, t.conf.lead, '-', 'WAIT_OWNER_DONE');
    return `the wait for ${owner(t)} is over.\n`;
  }
  if (what === '') return yield* die('usage: squad wait-owner "<what the team waits for>"  |  squad wait-owner --done');
  what = what.replace(/\n/g, ' ');
  yield* logEvent(t.teamDir, t.conf, t.conf.lead, '-', 'WAIT_OWNER', what);
  const lines = readFileSync(B(`${t.teamDir}/events.log`)).toString('latin1').split('\n').length - 1; // wc -l
  put(f, `${now} ${lines} ${now}\n${what}`); rmSync(B(`${f}.reminded`), { force: true });
  vNotify(t, `squad: ${basename(repo)} waits for you`, what);
  return `${owner(t)} was told and is reminded every ${t.conf.settings.get('owner_reminder_hours') ?? '4'} h. When the answer is there: squad wait-owner --done (a new dispatch ends the wait too).\n`;
});

const isAgentList = (s: string): boolean => { try { return Array.isArray(JSON.parse(s)?.result?.agents); } catch { return false; } };

// squad notify "<file and section>" "<the rule>": each seat at work is told a rule changed; the lead's RULE event
export const notifyRule = (t: Team, args: readonly string[]) => Effect.gen(function* () {
  if (args.length < 2) return yield* die('usage: squad notify "<file and section>" "<the new rule in one sentence>"');
  if (role() !== '' && role() !== t.conf.lead) return yield* die(`only the lead (or ${owner(t)} at a terminal) runs squad notify.`);
  const [where, rule] = args as [string, string];
  let n = 0, skipped = '', left = '';
  const open = openTasks(readLines(t.teamDir), t.conf.lead), list = agentList(t.teamDir, ''), ag = isAgentList(list) ? list : '';
  for (const { name: seat } of t.conf.seats) { // a seat at work has an open task, a run, a place in the heavy queue, or a turn that runs (on a task it reported BLOCKED); a pane that takes no text now, or no answer of herdr: squad cannot tell, and tries it
    if (seat === t.conf.lead) continue;
    const busy = open.has(seat) ? '' : seatBusy(t, dirname(t.teamDir), seat);
    if (!open.has(seat) && ag !== '' && seatState(ag, seat) !== 'working' && (busy === '' || busy.startsWith('background')) && seatMayTypeIO(t, 'message', seat, ag)) { left += ` ${seat}`; continue; }
    const rc = seatSend(t, 'message', seat, `[squad] Rule changed at ${hhmm()} in ${where}: ${rule} (Finish your current step, then follow it.)`);
    if (rc === 0) n++;
    else skipped += ` ${seat} (${rc === 2 ? SEAT_NOW : 'herdr refused the message'})`; // 2: nothing is typed into a seat that shows a dialog or its limit
  }
  yield* logEvent(t.teamDir, t.conf, t.conf.lead, '-', 'RULE', `${where}: ${rule}`);
  return `told ${n} seat(s) at work.\n${left ? `not told, no open task and no run:${left}\n` : ''}${skipped ? `not told (nothing may be typed into the pane now):${skipped}. Send the rule again when they are free: squad notify.\n` : ''}`;
});
