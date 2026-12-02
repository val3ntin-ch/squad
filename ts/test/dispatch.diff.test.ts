// Differential test of the dispatch's decisions in the lock: bash's dispatch_free (may this dispatch go on; MOVE_WHY,
// MOVE_RUNS, REASSIGN_FROM) and task_warn (the ILLEGAL_TRANSITION line that log_event adds) against the core, on the
// same logs. The functions are sourced from bin/squad, as in taskstate.diff.test.ts. Which intents run is a parameter:
// the driver replaces proc_runs with a lookup in RUNNING.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateLog, rng } from './gen.ts';
import { parseLog } from '../src/core/codec.ts';
import { parseConf } from '../src/core/conf.ts';
import { dispatchFree, taskWarn } from '../src/core/dispatch.ts';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(here, '../../test/fixtures');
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

function driver(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sqts-lib-'));
  mkdirSync(join(dir, 'bin'));
  const src = readFileSync(join(here, '../../bin/squad'), 'latin1');
  const cut = src.search(/^cmd=\$\{1:-help\}/m);
  assert.ok(cut > 0, 'bin/squad has its command switch');
  writeFileSync(join(dir, 'bin/squad-lib'), src.slice(0, cut), 'latin1');
  writeFileSync(join(dir, 'drive.sh'), `. "${dir}/bin/squad-lib"
find_repo; load_conf
proc_runs() { case " $RUNNING " in *" $1 "*) return 0 ;; esac; return 1; }
while IFS= read -r q; do
  case "$q" in
    free\\ *) set -- $q; INTENT=$7; RUNNING=\${8//,/ }
      if dispatch_free "$2" "$3" "$4" "$5" "$6"; then rc=0; else rc=1; fi
      printf 'rc=%s runs=%s from=%s why=%s\\n' "$rc" "$MOVE_RUNS" "$REASSIGN_FROM" "$MOVE_WHY" ;;
    warn\\ *) set -- $q; t=$2; task_warn "$t" "\${q#warn "$t" }"; echo ;;
  esac
  echo "@@END"
done
`);
  return join(dir, 'drive.sh');
}
const DRIVE = driver();

function bash(log: string, queries: readonly string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'sqts-'));
  spawnSync('git', ['init', '-q', dir]);
  mkdirSync(join(dir, '.team'));
  writeFileSync(join(dir, '.team/team.conf'), CONF);
  writeFileSync(join(dir, '.team/events.log'), log, 'latin1');
  const r = spawnSync('bash', [DRIVE], { cwd: dir, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C' }, input: queries.join('\n') + '\n' });
  assert.equal(r.status, 0, `bash driver: ${r.stderr}`);
  const parts = r.stdout.split('@@END\n');
  parts.pop();
  return parts;
}

const team = (() => { const c = parseConf(CONF); assert.ok(c.ok); return c.team; })();

function compare(log: string, tasks: readonly string[], seed: number, label: string, everyLine = false): void {
  const r = rng(seed);
  const pick = <T>(a: readonly T[]): T => a[Math.floor(r() * a.length)] as T;
  const lines = parseLog(log);
  const size = lines.length;
  type Free = { kind: 'free'; seat: string; task: string; since: number; contract: 0 | 1; reassign: 0 | 1; intent: string; running: string[] };
  type Warn = { kind: 'warn'; task: string; line: string };
  const qs: (Free | Warn)[] = [];
  for (const task of tasks) for (const seat of SEATS) {
    const running = IDS.filter(() => r() < 0.4);
    qs.push({ kind: 'free', seat, task, since: pick([0, Math.floor(r() * size), 999999999]), contract: r() < 0.3 ? 1 : 0, reassign: r() < 0.3 ? 1 : 0, intent: pick(['', ...IDS]), running });
  }
  // every dated line of a T- task, judged at its own place, as log_event judges the line it just appended
  for (const l of lines) if (l.task.startsWith('T-') && !l.intent && (everyLine || r() < 0.5)) qs.push({ kind: 'warn', task: l.task, line: l.raw });
  const text = qs.map((q) => q.kind === 'free'
    ? `free ${q.seat} ${q.task} ${q.since} ${q.contract} ${q.reassign} ${q.intent || '-'} ${q.running.join(',') || '-'}`
    : `warn ${q.task} ${q.line}`);
  const answers = bash(log, text);
  assert.equal(answers.length, qs.length, `${label}: one answer per query`);
  qs.forEach((q, i) => {
    let ts: string;
    if (q.kind === 'free') {
      const d = dispatchFree(lines, team, q.seat, q.task, q.since, q.contract, q.reassign === 1, q.intent || '-', (id) => q.running.includes(id));
      ts = `rc=${d.ok ? 0 : 1} runs=${d.runs ? 1 : 0} from=${d.reassignFrom} why=${d.why}\n`;
    } else ts = `${taskWarn(lines, team, q.task, q.line)}\n`;
    assert.equal(ts, answers[i], `${label}: ${text[i]}`);
  });
}

test('the fixtures and the edge log: dispatch_free and task_warn answer as bash', () => {
  const files = [...readdirSync(FIXTURES).filter((f) => f.endsWith('.log')).map((f) => join(FIXTURES, f)), join(here, 'fixtures/edge.log')];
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
