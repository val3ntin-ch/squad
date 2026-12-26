// Differential test of the dispatch's decisions in the lock: bash's dispatch_free (may this dispatch go on; MOVE_WHY,
// MOVE_RUNS, REASSIGN_FROM) and task_warn (the ILLEGAL_TRANSITION line that log_event adds) against the core, on the
// same logs. The functions are sourced from bin/squad, as in taskstate.diff.test.ts. Which intents run is a parameter:
// the driver replaces proc_runs with a lookup in RUNNING.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { generateLog, rng } from './gen.ts';
import { EDGE, FIXTURES, answers, driver } from './bashlib.ts';
import { parseLog } from '../src/core/codec.ts';
import { parseConf } from '../src/core/conf.ts';
import { dispatchFree, queuedSent, taskWarn } from '../src/core/dispatch.ts';
import { openTasks } from '../src/core/project.ts';

const LOGS = Number(process.env.DIFF_LOGS ?? 200);

const CONF = `seat lead claude lead
seat dev-a claude dev
seat dev-b codex dev
seat rev claude reviewer dev-a,dev-b
seat tester claude tester
seat observer claude observer
`;
const SEATS = ['dev-a', 'dev-b', 'rev', 'tester', 'observer'];
const IDS = ['0-77', '1-77', '2-77', '3-77', '4-77'];

const DRIVE = driver(`eval "$(sed -n '/^    sent() {/,/^    }/p' "$SQUAD_HOME/bin/squad-lib")"
declare -F sent >/dev/null || { echo 'the driver could not take sent() from bin/squad' >&2; exit 3; }
proc_runs() { case " $RUNNING " in *" $1 "*) return 0 ;; esac; return 1; }
while IFS= read -r q; do
  case "$q" in
    free\\ *) set -- $q; INTENT=$7; RUNNING=\${8//,/ }
      if dispatch_free "$2" "$3" "$4" "$5" "$6"; then rc=0; else rc=1; fi
      printf 'rc=%s runs=%s from=%s why=%s\\n' "$rc" "$MOVE_RUNS" "$REASSIGN_FROM" "$MOVE_WHY" ;;
    open) open_tasks | LC_ALL=C sort ;;
    sent\\ *) set -- $q; seat=$2 task=$3 since=$4 contract=$5; if sent; then echo yes; else echo no; fi ;;
    warn\\ *) set -- $q; t=$2; task_warn "$t" "\${q#warn "$t" }"; echo ;;
  esac
  echo "@@END"
done
`);

const team = (() => { const c = parseConf(CONF); assert.ok(c.ok); return c.team; })();

function compare(log: string, tasks: readonly string[], seed: number, label: string, everyLine = false): void {
  const r = rng(seed);
  const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)] as T;
  const lines = parseLog(log);
  const size = lines.length;
  type Free = { kind: 'free'; seat: string; task: string; since: number; contract: 0 | 1; reassign: 0 | 1; intent: string; running: string[] };
  type Warn = { kind: 'warn'; task: string; line: string };
  type Sent = { kind: 'sent'; seat: string; task: string; since: number; contract: 0 | 1 };
  const qs: (Free | Warn | Sent)[] = [];
  for (const task of tasks) for (const seat of SEATS) qs.push({ kind: 'sent', seat, task, since: pick([0, Math.floor(r() * size), size]), contract: r() < 0.4 ? 1 : 0 });
  for (const task of tasks) for (const seat of SEATS) {
    const running = IDS.filter(() => r() < 0.4);
    qs.push({ kind: 'free', seat, task, since: pick([0, Math.floor(r() * size), 999999999]), contract: r() < 0.3 ? 1 : 0, reassign: r() < 0.3 ? 1 : 0, intent: pick(['', ...IDS]), running });
  }
  // every dated line of a T- task, judged at its own place, as log_event judges the line it just appended
  for (const l of lines) if (l.task.startsWith('T-') && !l.intent && (everyLine || r() < 0.5)) qs.push({ kind: 'warn', task: l.task, line: l.raw });
  const opened = [...openTasks(lines, team.lead)].map(([s, t]) => `${s} ${t}\n`).sort().join('');
  const text = qs.map((q) => q.kind === 'free'
    ? `free ${q.seat} ${q.task} ${q.since} ${q.contract} ${q.reassign} ${q.intent || '-'} ${q.running.join(',') || '-'}`
    : q.kind === 'sent' ? `sent ${q.seat} ${q.task} ${q.since} ${q.contract}` : `warn ${q.task} ${q.line}`);
  const theirs = answers(DRIVE, CONF, log, [...text, 'open']);
  assert.equal(opened, theirs[text.length], `${label}: open_tasks`);
  qs.forEach((q, i) => {
    let ts: string;
    if (q.kind === 'free') {
      const d = dispatchFree(lines, team, q.seat, q.task, q.since, q.contract, q.reassign === 1, q.intent || '-', (id) => q.running.includes(id));
      ts = `rc=${d.ok ? 0 : 1} runs=${d.runs ? 1 : 0} from=${d.reassignFrom} why=${d.why}\n`;
    } else if (q.kind === 'sent') ts = queuedSent(lines, q.seat, q.task, q.since, q.contract) ? 'yes\n' : 'no\n';
    else ts = `${taskWarn(lines, team, q.task, q.line)}\n`;
    assert.equal(ts, theirs[i], `${label}: ${text[i]}`);
  });
}

test('the fixtures and the edge log: dispatch_free and task_warn answer as bash', () => {
  const files = [...readdirSync(FIXTURES).filter((f) => f.endsWith('.log')).map((f) => join(FIXTURES, f)), EDGE];
  for (const f of files) {
    const log = readFileSync(f, 'latin1');
    const tasks = [...new Set(parseLog(log).map((l) => l.task).filter((t) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(t)))].slice(0, 6);
    compare(log, tasks, 11, f, true);
  }
});

test(`${LOGS} generated logs: dispatch_free and task_warn answer as bash`, () => {
  for (let seed = 1; seed <= LOGS; seed++) {
    const { log, tasks } = generateLog(seed);
    compare(log, tasks, seed, `seed ${seed}`);
  }
});

// 061: a moved task is open at the first seat again only when the move itself fails
test('the open tasks around a move to another seat (061)', () => {
  const D = '2026-12-01 10:00:00', START = ['dev-a T-1 DISPATCH round=1', 'lead T-1 REASSIGNED dev-a -> dev-b'], SENT = [...START, 'dev-b T-1 DISPATCH round=1'];
  const table: [string, string[], string][] = [
    ['moved', SENT, 'dev-b T-1\n'],
    ['moved, not sent yet', START, ''],
    ...['DISPATCH_FAILED x', 'DISPATCH_NOT_STARTED x'].map((e): [string, string[], string] => [`sent, then ${e}`, [...SENT, `dev-b T-1 ${e}`], 'dev-a T-1\n']),
    ['its request is lost', [...START, 'dev-b T-1 DISPATCH_QUEUED x', 'dev-b T-1 DISPATCH_LOST x'], 'dev-a T-1\n'],
    ['a second request is lost while the first one works', [...SENT, 'dev-b T-1 DISPATCH_LOST x'], 'dev-b T-1\n'],
    ['the first seat has another task by then', [...START, 'dev-a T-2 DISPATCH round=1', 'dev-b T-1 DISPATCH_LOST x'], 'dev-a T-2\n'],
    ['the first seat had another task and ended it', [...START, 'dev-a T-2 DISPATCH round=1', 'dev-a T-2 DONE', 'dev-b T-1 DISPATCH_LOST x'], ''],
    ...['dev-b T-1 DONE', 'dev-b T-1 BLOCKED', 'dev-a T-1 DONE', 'dev-a T-1 BLOCKED', 'lead T-1 MERGE abc', 'lead T-1 WITHDRAWN'].map((e): [string, string[], string] => [`${e}, then a late failure`, [...START, e, 'dev-b T-1 DISPATCH_LOST x'], '']),
    ['moved twice, the second move fails', [...SENT, 'lead T-1 REASSIGNED dev-b -> tester', 'tester T-1 DISPATCH_LOST x'], 'dev-b T-1\n'],
    ['moved again before it was sent, and the second move fails', [...START, 'dev-b T-1 DISPATCH_QUEUED x', 'lead T-1 REASSIGNED dev-b -> tester', 'tester T-1 DISPATCH_LOST x'], 'dev-a T-1\n'],
    ['moved back before it was sent, and that request is lost', [...START, 'lead T-1 REASSIGNED dev-b -> dev-a', 'dev-a T-1 DISPATCH_LOST x'], 'dev-a T-1\n'],
    ...['FAILED', 'NOT_STARTED'].map((e): [string, string[], string] => [`moved back and sent, then DISPATCH_${e}: its seat was cleared`, [...START, 'lead T-1 REASSIGNED dev-b -> dev-a', 'dev-a T-1 DISPATCH round=1', `dev-a T-1 DISPATCH_${e} x`], '']),
    ['another task of the new seat fails', [...START, 'dev-b T-3 DISPATCH_LOST x'], ''],
    ['a line of a dev is no move', ['dev-a T-1 DISPATCH round=1', 'dev-b T-1 REASSIGNED dev-a -> dev-b'], 'dev-a T-1\n'],
  ];
  for (const [name, events, want] of table) {
    const log = `${events.map((e) => `${D} ${e}`).join('\n')}\n`;
    assert.equal(answers(DRIVE, CONF, log, ['open'])[0], want, `bash: ${name}`);
    assert.equal([...openTasks(parseLog(log), team.lead)].map(([s, t]) => `${s} ${t}\n`).sort().join(''), want, name);
  }
});
