// The watch's decisions (ticket 048d2), pure: the lost-requests check, the watchdog and the herdr view.
import type { Line } from './codec.ts';

const dated = (l: Line): boolean => l.date.includes(' '); // awk's D ~ / /: an intent's task and event are '-'
const contractOf = (l: Line): 0 | 1 => (l.raw.includes('contract=1') ? 1 : 0);

// report_lost_requests: the newest send of this seat, task and purpose is a DISPATCH that did not fail afterwards; a
// DISPATCH_QUEUED of the same purpose is a new request
export function lostDelivered(log: readonly Line[], seat: string, task: string, contract: 0 | 1): boolean {
  let ok = false, k: 0 | 1 = 0;
  for (const l of log) {
    if (!dated(l) || l.seat !== seat || l.task !== task) continue;
    if (l.event === 'DISPATCH') { k = contractOf(l); if (k === contract) ok = true; }
    else if (l.event === 'DISPATCH_QUEUED') { if (contractOf(l) === contract) ok = false; }
    else if ((l.event === 'DISPATCH_NOT_STARTED' || l.event === 'DISPATCH_FAILED') && k === contract) ok = false;
  }
  return ok;
}

// a request file of an older squad has no line of its own: the newest QUEUED line that is not after the file's time
export function queuedBefore(log: readonly Line[], seat: string, task: string, at: string): number {
  let n = 0;
  for (const l of log) if (dated(l) && l.seat === seat && l.task === task && l.event === 'DISPATCH_QUEUED' && l.date <= at) n = l.nr;
  return n;
}

export const lostText = (seat: string, task: string, contract: 0 | 1): string =>
  `[squad] ${task} waited for ${seat} and was not sent when squad checked (its waiter stopped, for example at a herdr restart). Check the seat first; if it does not have the task, send it again: squad dispatch ${seat} ${task}${contract === 1 ? ' --contract' : ''}. (Notification: first finish what you were doing.)`;
