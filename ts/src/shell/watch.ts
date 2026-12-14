// The watch's ticks (ticket 048d2), as bash's src/watch.sh runs them. The core decides; this shell reads and acts.
import { accessSync, constants } from 'node:fs';
import { intentEnd, intentLostText, openIntents } from '../core/watch.ts';
import type { Team } from './seat.ts';
import { readLines, transactSync } from './ledger.ts';
import { procRuns } from './proc.ts';
import { leadKeep } from './queue.ts';

const bytes = (s: string): Buffer => Buffer.from(s, 'latin1');
const TICK_LOCK_MS = 5_000; // bash: SQUAD_MUTEX_TRIES 25 x 0.2 s; a lock that stays ends this look, not the watch

// intents_tick: a dispatch whose process died between its intent and its send ends, and the lead is told (its line is
// kept before the event: a watch that stops between the two tells it twice, never not at all). Nothing is sent again.
export function intentsTick(t: Team): void {
  for (const i of openIntents(readLines(t.teamDir), t.conf.lead)) {
    if (procRuns(i.id)) continue;
    try {
      accessSync(bytes(`${t.teamDir}/events.log`), constants.W_OK);
      // as bash: an intent that another watch ended meanwhile ends this look too
      if (!transactSync(t.teamDir, t.conf, (log) => intentEnd(log, t.conf.lead, i), () => leadKeep(t, intentLostText(i)), TICK_LOCK_MS).ok) return;
    } catch { return; } // the log cannot be written, or the lock stays: the next look goes on
  }
}
