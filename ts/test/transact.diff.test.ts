// Differential test of the dispatch's two moves in the team lock: bash's `transact dispatch_accept` (the intent, or the
// queued copy with its move) and `transact dispatch_line` (the DISPATCH), against the core's accept and line plus
// ledgerLines. Compared: refused or not, MOVE_WHY, MOVE_RUNS, and the exact lines appended to events.log (log_event
// with its ILLEGAL_TRANSITION lines). Each query starts from the same log.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { generateLog, rng } from './gen.ts';
import { DATE, EDGE, FIXTURES, answers, driver } from './bashlib.ts';
import { parseLog } from '../src/core/codec.ts';
import { parseConf } from '../src/core/conf.ts';
import { accept, ledgerLines, line, type Ask, type Decision } from '../src/core/dispatch.ts';
import { taskState } from '../src/core/project.ts';

const LOGS = Number(process.env.DIFF_LOGS ?? 200);
const CONF = `seat lead claude lead
seat dev-a claude dev
seat dev-b codex dev
seat rev claude reviewer dev-a,dev-b
seat tester claude tester
`;
const SEATS = ['dev-a', 'dev-b', 'tester', 'rev'];
const IDS = ['0-77', '1-77', '2-77', '3-77', '4-77'];
const team = (() => { const c = parseConf(CONF); assert.ok(c.ok); return c.team; })();

// dispatch_line is defined inside cmd_dispatch: the driver takes its text from bin/squad
const DRIVE = driver(`mkdir -p "$TEAM_DIR/seats"; cp "$TEAM_DIR/events.log" "$TEAM_DIR/events.orig"
eval "$(sed -n '/^  dispatch_line() {/,/^  }/p' "$SQUAD_HOME/bin/squad-lib")"
proc_runs() { case " $RUNNING " in *" $1 "*) return 0 ;; esac; return 1; }
u() { [ "$1" = - ] || printf '%s' "$1"; }
while IFS= read -r q; do
  cp "$TEAM_DIR/events.orig" "$TEAM_DIR/events.log"; n=$(events_count)
  case "$q" in 'log|'*) seat='' task='' ev='' d=''; IFS='|' read -r _ seat task ev d <<<"$q"; d=$(printf '%b' "$d"; echo x); d=\${d%x}
    log_event "$seat" "$task" "$ev" "$d"; tail -n +"$((n + 1))" "$TEAM_DIR/events.log"; echo "@@END"; continue ;; esac
  set -- $q; seat=$2 task=$3 since=$4 contract=$5 reassign=$6 INTENT=$(u "$7") RUNNING=\${8//,/ }
  if [ "$1" = accept ]; then SEAT_NOW=$(u "$9"); how=queue; [ -n "$SEAT_NOW" ] || how=send
    if transact dispatch_accept "$seat" "$task" "$since" "$contract" "$reassign" "$how"; then rc=0; else rc=1; fi
  else round=$9 model=$(u "\${10}") tag=$(u "\${11}") role=dev rfile=""
    if transact dispatch_line; then rc=0; else rc=1; fi
  fi
  printf 'rc=%s runs=%s why=%s\\n' "$rc" "$MOVE_RUNS" "$MOVE_WHY"
  tail -n +"$((n + 1))" "$TEAM_DIR/events.log"
  echo "@@END"
done
`);

function compare(log: string, tasks: readonly string[], seed: number, label: string): void {
  const r = rng(seed);
  const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)] as T;
  const lines = parseLog(log);
  const queries: string[] = [];
  const ours: string[] = [];
  const several: boolean[] = []; // two intents or more run: bash names one in awk's hash order (a known limit)
  for (const task of tasks) for (const seat of SEATS) for (const kind of ['accept', 'line'] as const) {
    const running = IDS.filter(() => r() < 0.3);
    const ask: Ask = { seat, task, since: pick([0, Math.floor(r() * lines.length), 999999999]), contract: r() < 0.3 ? 1 : 0, reassign: r() < 0.4, intent: pick(['', ...IDS]) };
    const runs = (id: string): boolean => running.includes(id);
    several.push(taskState(lines, team, task, { seat, since: ask.since, contract: ask.contract }).split('\n')
      .filter((l) => l.startsWith('sending ') && runs(l.split(' ')[2]!) && l.split(' ')[2] !== (ask.intent || '-')).length > 1);
    const head = `${kind} ${seat} ${task} ${ask.since} ${ask.contract} ${ask.reassign ? 1 : 0} ${ask.intent || '-'} ${running.join(',') || '-'}`;
    let d: Decision;
    if (kind === 'accept') {
      const why = pick(['', 'busy', 'dialog']);
      queries.push(`${head} ${why || '-'}`);
      d = accept(lines, team, ask, why === '' ? { send: true } : { send: false, why }, runs);
    } else {
      const round = pick(['1', '2', '7']), model = pick(['', 'opus']), tag = pick(['', 'u=12/40']);
      queries.push(`${head} ${round} ${model || '-'} ${tag || '-'}`);
      d = line(lines, team, ask, round, model, tag, runs);
    }
    ours.push(d.ok
      ? `rc=0 runs=0 why=\n${ledgerLines(lines, team, d.events, DATE).map((l) => `${l}\n`).join('')}`
      : `rc=1 runs=${d.runs ? 1 : 0} why=${d.why}\n`);
  }
  const theirs = answers(DRIVE, CONF, log, queries);
  const anyOne = (s: string): string => s.replace(/^(rc=1 runs=1 why=a dispatch of \S+ to )\S+ runs now \(process [0-9]+\)/, '$1<seat> runs now (process <n>)');
  queries.forEach((q, i) => {
    if (several[i]) assert.equal(anyOne(ours[i]!), anyOne(theirs[i]!), `${label}: ${q}`);
    else assert.equal(ours[i], theirs[i], `${label}: ${q}`);
  });
}

test('the fixtures and the edge log: the moves in the lock append what bash appends', () => {
  const files = [...readdirSync(FIXTURES).filter((f) => f.endsWith('.log')).map((f) => join(FIXTURES, f)), EDGE];
  for (const f of files) {
    const log = readFileSync(f, 'latin1');
    const tasks = [...new Set(parseLog(log).map((l) => l.task).filter((t) => /^T-[0-9]+$/.test(t)))].slice(0, 6);
    compare(log, tasks, 13, f);
  }
});

test(`${LOGS} generated logs: the moves in the lock append what bash appends`, () => {
  for (let seed = 1; seed <= LOGS; seed++) {
    const { log, tasks } = generateLog(seed);
    compare(log, tasks, seed, `seed ${seed}`);
  }
});

test('log_event: a detail is one line, an empty task is "-", only a T- task is judged', () => {
  const log = readFileSync(EDGE, 'latin1');
  const lines = parseLog(log);
  const r = rng(5);
  const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)] as T;
  const queries: string[] = [];
  const ours: string[] = [];
  for (let i = 0; i < 120; i++) {
    const seat = pick(['dev-a', 'lead', 'tester', 'ghost']);
    const task = pick(['T-1', 'T-7', 'X-9', '', '-']);
    const event = pick(['DONE', 'MERGE', 'APPROVE', 'DISPATCH', 'NOTE']);
    const detail = pick(['', 'a=1', 'two\\nlines', 'cr\\rhere', 'tab\\there', ' lead x', 'end\\n']);
    queries.push(`log|${seat}|${task}|${event}|${detail}`);
    const real = detail.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t');
    ours.push(ledgerLines(lines, team, [{ seat, task, event, detail: real }], DATE).map((l) => `${l}\n`).join(''));
  }
  const theirs = answers(DRIVE, CONF, log, queries);
  const shell = spawnSync('bash', ['-c', 'echo "$BASH_VERSION $(command -v bash)"'], { encoding: 'utf8' }).stdout.trim();
  queries.forEach((q, i) => assert.equal(ours[i], theirs[i], `${q} (bash ${shell})`));
});
