// squad queue <seat> [first <task>] (ticket 048e), as bash's cmd_queue: the dispatches that wait for a seat, in their
// order; the lead moves one to the front. No waiter delivers while the order changes (the seat's queue lock).
import { Effect } from 'effect';
import { readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { alive, entries, queueLockHeld } from './busy.ts';
import { Die } from './die.ts';
import { transactSync } from './ledger.ts';
import type { Team } from './seat.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const isFile = (p: string): boolean => { try { return statSync(B(p)).isFile(); } catch { return false; } };

export const queue = (t: Team, args: readonly string[]) => Effect.gen(function* () {
  let out = '';
  const say = (s: string): void => { out += `${s}\n`; };
  const fail = (message: string) => Effect.fail(new Die({ message, code: 1, out }));
  const usage = 'usage: squad queue <seat> [first <task>]';
  const [seat = '', , task = ''] = args;
  if (seat === '') return yield* fail(usage);
  const move = args.length === 3 && args[1] === 'first';
  if (!(args.length === 1 || move)) return yield* fail(usage);
  if (move && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(task)) return yield* fail(`task id '${task}' must be letters, digits, '.', '_' or '-' (for example T-001).`);
  if (!t.conf.seats.some((s) => s.name === seat)) return yield* fail(`no seat named '${seat}' in this team.`);
  const d = `${t.teamDir}/seats/${seat}.pending`, lock = `${t.teamDir}/seats/${seat}.dispatching`;
  const lead = t.conf.lead, role = process.env.TEAM_ROLE ?? '';
  let mine = false;
  if (move) {
    if (role !== '' && role !== lead) return yield* fail(`only ${lead} reorders a queue.`);
    if (queueLockHeld(t, seat)) return yield* fail(`a dispatch is being sent to ${seat} now: try again in a moment.`);
    try { symlinkSync(String(process.pid), B(lock)); mine = true; } catch { return yield* fail(`a dispatch is being sent to ${seat} now: try again in a moment.`); }
  }
  return yield* Effect.gen(function* () {
    let n = 0, to = '', front = '';
    for (const name of entries(d)) {
      const f = `${d}/${name}`;
      if (!isFile(f) || !alive(name.split('-')[1] ?? '')) continue; // a waiter that stopped: report_lost_requests tells the lead
      n++;
      const k = name.split('-').slice(2).join('-');
      if (front === '') front = name;
      if (move) { if (k === task && to === '') to = name; continue; }
      let contract = false;
      try { contract = readFileSync(B(f)).toString('latin1').split('\0').slice(3, 5).includes('--contract'); } catch { /* gone */ }
      say(`${n}. ${k}${contract ? ' contract' : ''}`);
    }
    if (!move) { if (n === 0) say(`nothing waits for ${seat}.`); return out; }
    if (to === '') return yield* fail(`${task} does not wait for ${seat}.`);
    if (to.startsWith('1')) return yield* fail(`${task} waits with an older squad's program, which cannot follow a move: withdraw it (squad done ${lead} ${task} WITHDRAWN) and dispatch it again.`);
    if (to !== front) { // 00<10 digits> sorts before a waiter's 0<time>; each move is one before the first file
      const k0 = front.split('-')[0]!;
      const moved = /^00[0-9]{10}$/.test(k0) && Number(k0) > 1;
      if (!moved && !/^0?[1-9][0-9]*$/.test(k0)) return yield* fail(`the first file in ${d} has a damaged name, so nothing can go before it: look at the names (ls -b), remove that file, then run this again.`);
      const k = moved ? Number(k0) - 1 : 5000000000;
      renameSync(B(`${d}/${to}`), B(`${d}/${String(k).padStart(12, '0')}-${to.split('-')[1]}-${task}`));
    }
    transactSync(t.teamDir, t.conf, () => ({ ok: true, events: [{ seat: lead, task, event: 'QUEUE_FIRST', detail: seat }] }));
    say(`${task} is the next one for ${seat}.`);
    return out;
  }).pipe(Effect.ensuring(Effect.sync(() => {
    if (!mine) return;
    try { if (readlinkSync(B(lock), 'latin1') === String(process.pid)) rmSync(B(lock), { force: true }); } catch { /* gone */ }
  })));
});
