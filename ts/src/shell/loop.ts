// squad-ts watch (bash's cmd_watch): one look, then every SQUAD_WATCH_POLL seconds (20) after the last one ended. Each
// tick runs in bash's order and a tick that fails ends only itself (bash: `tick || true`). A new squad-ts on disk, or a
// changed team.conf that loads, starts the watch again, so a long watch never keeps old code or old settings.
import { Duration, Effect } from 'effect';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { parseConf } from '../core/conf.ts';
import { watchOnce } from './look.ts';
import { agentList } from './herdr.ts';
import { repairMerges } from './merge.ts';
import { claimOf, mutex } from './mutex.ts';
import type { Team } from './seat.ts';
import { leadClearTick } from './lead-clear.ts';
import { seatsTick } from './seats.ts';
import { intentsTick, leadLinesTick, noticesTick } from './watch.ts';
import { lostRequestsTick, uiSyncTick, watchdogTick } from './watch-a.ts';
import { nightlyTick, observeTick, ownerWaitTick, readyTick } from './watch-b.ts';
import { allToOs, toOs } from './bytes.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const quiet = (f: () => unknown): void => { try { f(); } catch { /* as bash: || true */ } };
const sum = (f: string): string => { try { return createHash('sha256').update(readFileSync(B(f))).digest('hex'); } catch { return ''; } };

// one look; returns the screen. Two watches (the strip, and squad-ts watch --once) take turns: each one's look reads the
// marks of the other's, so a line or a notification goes out once (bash's two watches can send one twice: watch-twice.sh)
export function watchTick(t: Team, repo: string, observe: boolean, self: readonly string[]): string {
  const lock = `${t.teamDir}/observer/.watch.lock`;
  mkdirSync(B(`${t.teamDir}/observer`), { recursive: true });
  if (mutex(lock, LOOK_WAIT_TRIES, true) !== '') return ''; // the other watch's look holds it this long: the next tick looks
  const mine = claimOf(lock);
  try { return look(t, repo, observe, self); } finally { if (claimOf(lock) === mine) rmSync(B(lock), { force: true }); } // only my own claim
}
const LOOK_WAIT_TRIES = 300; // x 0.2 s: one minute

function look(t: Team, repo: string, observe: boolean, self: readonly string[]): string {
  let screen = '';
  quiet(() => { screen = watchOnce(t, repo); });
  if (!observe) {
    quiet(() => intentsTick(t));
    quiet(() => repairMerges(t, repo)); // a merge whose process died finishes forward (decided 30 Nov 2026)
    let agents: string | undefined; // bash: set -e is off inside watchdog_tick, so its later ticks run when an early part fails
    quiet(() => { agents = watchdogTick(t); });
    quiet(() => seatsTick(t, repo, agents ?? agentList(t.teamDir), self));
    quiet(() => leadClearTick(t, repo)); // first: a lead that was just cleared gets its line before a notice
    quiet(() => noticesTick(t));
    quiet(() => leadLinesTick(t));
    quiet(() => ownerWaitTick(t));
    quiet(() => readyTick(t));
    quiet(() => nightlyTick(t));
    quiet(() => uiSyncTick(t));
    quiet(() => lostRequestsTick(t));
  } else quiet(() => observeTick(t));
  return screen;
}

export const watch = (t: Team, repo: string, args: readonly string[], self: readonly string[]) => Effect.gen(function* () {
  const once = args.includes('--once'), observe = args.includes('--observe');
  const program = self[1] ?? '', conf = `${t.teamDir}/team.conf`;
  const prog0 = sum(program), conf0 = sum(conf);
  // a new strip (squad up, a herdr restart): send herdr everything again; one check leaves the running strip's folder
  if (!observe && !once) rmSync(B(`${t.teamDir}/observer/.ui`), { recursive: true, force: true });
  if (!once) quiet(() => repairMerges(t, repo)); // at start: what a watch that died left
  const poll = Number(process.env.SQUAD_WATCH_POLL || 20);
  for (;;) {
    process.stdout.write(B(watchTick(t, repo, observe, self)));
    if (once) return '';
    yield* Effect.sleep(Duration.seconds(poll));
    const loads = (): boolean => { try { return parseConf(readFileSync(B(conf)).toString('latin1')).ok; } catch { return false; } };
    const parses = (): boolean => spawnSync(toOs(self[0]!), ['--check', toOs(program)], { stdio: 'ignore' }).status === 0; // bash: bash -n
    if ((sum(program) !== prog0 && prog0 !== '' && parses()) || (sum(conf) !== conf0 && loads() && parses())) {
      // as bash's exec: this process becomes the new watch, so a long watch stays one process
      process.execve!(toOs(self[0]!), [...allToOs(self), 'watch', ...args], process.env as Record<string, string>);
    }
  }
});
