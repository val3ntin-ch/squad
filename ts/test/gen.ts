// Synthetic event logs for the differential test: valid, unusual and broken lines, from a seeded generator.

const SEATS = ['lead', 'dev-a', 'dev-b', 'rev', 'tester', 'observer', 'squad', 'ghost'];
const TASKS = ['T-1', 'T-2', 'T-3', 'T-10', 'X-9', '-'];
const EVENTS = [
  'DISPATCH', 'DISPATCH', 'DISPATCH', 'DONE', 'DONE', 'BLOCKED', 'CHANGES', 'APPROVE', 'APPROVE', 'FAIL', 'PASS',
  'MERGE', 'MERGE_CONFLICT', 'WITHDRAWN', 'REASSIGNED', 'SENT_BACK', 'CONTRACT', 'CONTRACT_DEFERRED',
  'DISPATCH_QUEUED', 'DISPATCH_FAILED', 'DISPATCH_DROPPED', 'DISPATCH_NOT_STARTED', 'DISPATCH_LOST', 'QUEUE_FIRST',
  'SEAT_STALLED', 'STALLED', 'IDLE', 'SEEN', 'HEAVY_START', 'ILLEGAL_TRANSITION', 'CANDIDATE', 'CANDIDATE_FAIL',
  'CANDIDATE_MERGED', 'DONE_SWITCH', 'NOTE',
];

export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Dense logs (even seeds): two tasks, the devs and the lead, and the events that move a dispatch.
const DENSE_SEATS = ['lead', 'dev-a', 'dev-b'];
const DENSE_TASKS = ['T-1', 'T-2'];
const DENSE_EVENTS = [
  'DISPATCH', 'DISPATCH', 'DISPATCH_FAILED', 'DISPATCH_FAILED', 'DISPATCH_NOT_STARTED', 'DISPATCH_QUEUED', 'DISPATCH_LOST',
  'DONE', 'BLOCKED', 'CHANGES', 'APPROVE', 'REASSIGNED', 'WITHDRAWN', 'MERGE', 'SEAT_STALLED', 'IDLE',
];

export function generateLog(seed: number): { log: string; tasks: string[] } {
  const r = rng(seed);
  const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)] as T;
  const dense = seed % 2 === 0;
  const seats = dense ? DENSE_SEATS : SEATS;
  const taskIds = dense ? DENSE_TASKS : TASKS;
  const events = dense ? DENSE_EVENTS : EVENTS;
  const lines: string[] = [];
  const n = 40 + Math.floor(r() * 120);
  let sec = 0;
  for (let i = 0; i < n; i++) {
    sec += Math.floor(r() * 400);
    const hh = String(Math.floor(sec / 3600) % 24).padStart(2, '0');
    const mm = String(Math.floor(sec / 60) % 60).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    const old = r() < 0.08;
    const date = old ? `${hh}:${mm}:${ss}` : `2026-11-${String(1 + Math.floor(sec / 86400)).padStart(2, '0')} ${hh}:${mm}:${ss}`;
    const seat = pick(seats);
    const task = pick(taskIds);
    const ev = pick(events);
    const extra: string[] = [];
    if (ev === 'REASSIGNED') extra.push(pick(seats), '->', pick(seats));
    else if (ev === 'MERGE') extra.push(pick(['abc123', 'head=1', '']));
    else if (ev === 'CANDIDATE') extra.push(`tasks=${pick(TASKS)} ${pick(TASKS)}`, ...(r() < 0.4 ? [`note=x tasks=${pick(TASKS)}`] : []));
    else if (ev === 'CANDIDATE_FAIL') extra.push(`task=${pick(TASKS)}`);
    else if (ev === 'SENT_BACK') extra.push(`from=cand-${Math.floor(r() * 4)}`);
    if ((ev === 'APPROVE' || ev === 'CHANGES') && r() < 0.7) extra.push(`head=${pick(['aaa', 'bbb'])}`);
    if (ev === 'DISPATCH' && r() < 0.4) extra.push(`round=${1 + Math.floor(r() * 3)}`);
    if (ev === 'DISPATCH' && r() < 0.2) extra.push('contract=1');
    if ((ev === 'DISPATCH_QUEUED' || ev === 'DISPATCH_FAILED') && r() < (dense ? 0.5 : 0.3)) {
      extra.push(`id=${Math.floor(r() * 5)}-77`, pick(['intent=dispatch', 'intent=ended']));
      if (r() < 0.3) extra.push('contract=1');
    }
    if (/^DISPATCH_(FAILED|LOST|DROPPED|NOT_STARTED)$/.test(ev) && r() < 0.6) extra.push(`contract=${pick(['0', '1'])}`);
    if (ev === 'DISPATCH' && r() < 0.15) extra.push(`id=${Math.floor(r() * 5)}-77`);
    if (r() < 0.2) extra.push('u=12/40', 'c=?');
    const roll = r();
    if (roll < 0.02) lines.push('');
    else if (roll < 0.04) lines.push(`${date} ${seat}`);
    else if (roll < 0.06) lines.push(`${pick(['12345', '2026', '20261', '1999-'])} ${seat} ${task} ${ev}`);
    else if (roll < 0.07) lines.push(`   ${date}\t${seat}  ${task}\t${ev}  ${extra.join(' ')}  `);
    else lines.push([date, seat, task, ev, ...extra].filter((x) => x !== '').join(' '));
  }
  const tasks = [...new Set(taskIds.filter((t) => t !== '-'))];
  return { log: lines.join('\n') + '\n', tasks };
}
