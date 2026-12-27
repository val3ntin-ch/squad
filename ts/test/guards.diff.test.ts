// Differential test of what cmd_dispatch decides before it sends: bash's task_guards (plan_gate, rows_gate,
// evidence_gate), review_round, lead_verdict, sent_back_from, reviewer_approved, default_task_line, review_file,
// request_kind, clear_cmd, seat_model_arg and usage_tag, against the core's guards.ts, on the same logs, team.conf
// variants and files. Compared byte for byte: the output as $(...) takes it, and the exit code (a guard's die message too).
import './env.ts';
import { requestKind } from '../src/shell/queue.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { generateLog, rng } from './gen.ts';
import { EDGE, FIXTURES, answers, driver } from './bashlib.ts';
import { parseLog, type Line } from '../src/core/codec.ts';
import { parseConf } from '../src/core/conf.ts';
import type { Team } from '../src/core/project.ts';
import {
  clearCmd, defaultTaskLine, leadVerdict, reviewFile, reviewRound, reviewerApproved,
  seatModelArg, sentBackFrom, taskGuards, usageTag, type Reports,
} from '../src/core/guards.ts';

const LOGS = Number(process.env.DIFF_LOGS ?? 60);
const TD = '@TD'; // bash's TEAM_DIR in every answer; the review files of a case name it too

// The team folder of a query comes from a case folder: <case>/team is copied into TEAM_DIR, HOME is <case>/home, and
// the plans in <case>/approve get the owner's seal (those in <case>/stale a wrong one).
const DRIVE = driver(`set +e
u() { [ "$1" = - ] || printf '%s' "$1"; }
rd() { IFS= read -r -d '' "$1" <"$2" || true; }
usage_claude() { printf '%s' "$UC"; }
usage_codex() { printf '%s' "$UX"; }
seal() { local p s; while IFS= read -r p; do [ -n "$p" ] || continue; s=$(plan_seal "$TEAM_DIR/$p"); mkdir -p "\${s%/*}"
  if [ "$2" = ok ]; then plan_hash "$TEAM_DIR/$p" >"$s"; else echo 0 >"$s"; fi; done <"$1"; }
use() { local f; rm -rf "$TEAM_DIR/tasks" "$TEAM_DIR/reports" "$TEAM_DIR/seats" "$TEAM_DIR/plan" "$TEAM_DIR/PLAN.md"
  cp -R "$1/team/." "$TEAM_DIR/" || return 1
  for f in "$TEAM_DIR"/seats/*.review "$TEAM_DIR"/seats/.*.review; do [ ! -f "$f" ] || { sed -i.bak "s|@TD|$TEAM_DIR|g" "$f"; rm -f "$f.bak"; }; done
  HOME=$1/home; seal "$1/approve" ok; seal "$1/stale" bad; }
while IFS= read -r q; do
  set -f; set -- $q; set +f; out="" rc=0
  case "$1" in
    use) use "\${q#* }"; rc=$? ;;   # a path: the rest of the query, spaces and all
    g) out=$( ( set -e; TASK_HEAD=$(u "$5"); task_guards "$2" "$3" "$4" ) 2>&1 ); rc=$? ;;
    rr) out=$(review_round "$2"); rc=$? ;;
    lv) out=$(lead_verdict "$2"); rc=$? ;;
    sb) out=$(sent_back_from "$2"); rc=$? ;;
    ra) reviewer_approved "$2" "$(u "$3")" "$4"; rc=$? ;;
    dl) out=$(default_task_line "$2" "$3" "$4" "$(u "$5")"); rc=$? ;;
    rf) out=$(review_file "$2" "$3" "$(u "$4")"); rc=$? ;;
    rk) args=(); while IFS= read -r -d '' a; do args+=("$a"); done <"\${q#* }"; out=$(request_kind \${args[@]+"\${args[@]}"}); rc=$? ;;
    cc) rd k "\${q#* }"; out=$(clear_cmd "$k"); rc=$? ;;
    ma) rd k "\${q#* }"; S_ARGS[0]=$k; out=$(seat_model_arg 0); rc=$? ;;
    ut) rd UC "\${q#* }/claude"; rd UX "\${q#* }/codex"; out=$(usage_tag); rc=$? ;;
  esac
  printf '%s\\n#%s\\n@@END\\n' "\${out//"$TEAM_DIR"/@TD}" "$rc"
done
`);

const ans = (out: string, rc: number): string => `${out}\n#${rc}\n`;
const died = (msg: string): string => (msg === '' ? ans('', 0) : ans(`squad: ${msg}`, 1));
const u = (s: string): string => (s === '' ? '-' : s);

interface Conf { readonly text: string; readonly planMode: string; readonly owner: string }
const SEATS_FULL = `seat lead claude lead
seat dev-a claude dev - --model opus
seat dev-b codex dev
seat rev claude reviewer dev-a,dev-b
seat tester claude tester
`;
const CONFS: Record<string, Conf> = {
  full: { text: SEATS_FULL, planMode: 'optional', owner: 'the owner' },
  bare: { text: 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b codex dev\n', planMode: 'optional', owner: 'the owner' },
  two: { text: `seat lead claude lead\nseat dev-a claude dev\nseat dev-b codex dev\nseat rev claude reviewer dev-a\nseat rev2 codex reviewer dev-b\nseat tester claude tester\nseat tester2 codex tester\n`, planMode: 'optional', owner: 'the owner' },
  testonly: { text: 'seat lead claude lead\nseat dev-a claude dev\nseat tester claude tester\n', planMode: 'optional', owner: 'the owner' },
  revonly: { text: 'seat lead claude lead\nseat dev-a claude dev\nseat rev claude reviewer dev-a\n', planMode: 'optional', owner: 'the owner' },
  required: { text: `plan required\nowner_name Sam Example\n${SEATS_FULL}`, planMode: 'required', owner: 'Sam Example' },
  planner: { text: `${SEATS_FULL}seat planner claude planner -\n`, planMode: 'optional', owner: 'the owner' },
  plannerRequired: { text: `plan required\n${SEATS_FULL}seat planner claude planner -\n`, planMode: 'required', owner: 'the owner' },
};
const team = (c: Conf): Team => { const r = parseConf(c.text); assert.ok(r.ok, c.text); return r.team; };

// A case: files under TEAM_DIR (a null value is a folder), the plans with the owner's seal, those with a wrong seal.
interface Case { readonly files: Readonly<Record<string, string | null>>; readonly approve?: readonly string[]; readonly stale?: readonly string[] }
const ROOT = mkdtempSync(join(tmpdir(), 'sqts-guards-'));
let caseNo = 0;
function caseDir(c: Case): string {
  const dir = join(ROOT, `case-${caseNo++}`);
  mkdirSync(join(dir, 'team'), { recursive: true });
  mkdirSync(join(dir, 'home'));
  for (const [p, text] of Object.entries(c.files)) {
    const full = join(dir, 'team', p);
    if (text === null) { mkdirSync(full, { recursive: true }); continue; }
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text, 'latin1');
  }
  writeFileSync(join(dir, 'approve'), (c.approve ?? []).map((p) => `${p}\n`).join(''));
  writeFileSync(join(dir, 'stale'), (c.stale ?? []).map((p) => `${p}\n`).join(''));
  return dir;
}
const file = (c: Case, p: string): string | undefined => { const t = c.files[p]; return t === null ? undefined : t; };
const isFile = (c: Case, p: string): boolean => typeof c.files[p] === 'string';
const approved = (c: Case) => (p: string): boolean => isFile(c, p) && (c.approve ?? []).includes(p) && !(c.stale ?? []).includes(p);
function reports(c: Case): Reports {
  const rel = (p: string): string => (p.startsWith(`${TD}/`) ? p.slice(TD.length + 1) : '\0');
  const reviews = new Map<string, string>();
  for (const [p, t] of Object.entries(c.files)) if (typeof t === 'string' && /^seats\/[^/]*\.review$/.test(p)) reviews.set(p.slice(6, -7), t);
  return { exists: (p) => rel(p) in c.files, isFile: (p) => isFile(c, rel(p)), testOnce: false, reviews };
}

// One bash run per conf and log: the queries, and the answers the core gives to them.
class Run {
  readonly q: string[] = [];
  readonly ours: string[] = [];
  add(query: string, answer: string): void { this.q.push(query); this.ours.push(answer); }
  check(conf: Conf, log: string, label: string): void {
    const theirs = answers(DRIVE, conf.text, log, this.q);
    this.q.forEach((q, i) => assert.equal(this.ours[i], theirs[i], `${label}: ${q}`));
  }
}

function guards(run: Run, lines: readonly Line[], conf: Conf, c: Case, role: string, event: string, task: string, head: string): void {
  const brief = file(c, `tasks/${task}.md`);
  run.add(`g ${role} ${event} ${task} ${u(head)}`, died(taskGuards(role, event, task, {
    lines, team: team(conf), testOnce: false, teamDir: TD, planMode: conf.planMode, ownerName: conf.owner, taskHead: head,
    brief, planFile: isFile(c, 'PLAN.md'), approved: approved(c),
  })));
}

// The log projections and evidence_gate, with no files
function projections(run: Run, log: string, conf: Conf, tasks: readonly string[], seed: number): void {
  const r = rng(seed);
  const lines = parseLog(log);
  const t = team(conf);
  const none: Case = { files: {} };
  run.add(`use ${caseDir(none)}`, ans('', 0));
  for (const task of tasks) {
    run.add(`rr ${task}`, ans(String(reviewRound(lines, t, task)), 0));
    run.add(`lv ${task}`, ans(leadVerdict(lines, t.lead, task), 0));
    run.add(`sb ${task}`, ans(sentBackFrom(lines, task), 0));
    for (const commit of ['aaa', 'bbb', '']) {
      for (const after of [0, Math.floor(r() * lines.length), 999999]) {
        run.add(`ra ${task} ${u(commit)} ${after}`, ans('', reviewerApproved(lines, t, task, commit, after) ? 0 : 1));
      }
    }
    for (const head of ['', 'aaa', 'bbb', 'aaa1234567890']) guards(run, lines, conf, none, 'lead', 'APPROVE', task, head);
    for (const round of [1, 2]) run.add(`dl dev ${task} ${round} dev-a`, ans(defaultTaskLine('dev', task, round, 'dev-a', lines, TD, reports(none)), 0));
  }
}

function logFiles(): string[] {
  return [...readdirSync(FIXTURES).filter((f) => f.endsWith('.log')).map((f) => join(FIXTURES, f)), EDGE];
}
const tasksOf = (log: string): string[] => [...new Set(parseLog(log).map((l) => l.task).filter((t) => /^T-[0-9]+$/.test(t)))].slice(0, 6);

// Verdicts and tests with and without the commit, old lines, intents, the lead's verdicts, rounds that end with a DONE
const EVIDENCE = `2026-11-20 10:00:00 dev-a T-1 DISPATCH round=1
2026-11-20 10:00:01 dev-a T-1 DONE
2026-11-20 10:01:00 tester T-1 PASS head=aaa1234567890
2026-11-20 10:01:01 rev T-1 APPROVE head=aaa1234567890
2026-11-20 10:01:02 lead T-1 APPROVE head=aaa1234567890
2026-11-20 10:02:00 tester T-2 PASS head=aaa
2026-11-20 10:02:01 tester T-2 FAIL head=aaa
2026-11-20 10:02:02 rev2 T-2 CHANGES head=aaa
10:02:03 tester T-3 PASS head=aaa
10:02:04 rev T-3 APPROVE head=aaa
2026-11-20 10:02:05 tester2 T-3 PASS head=bbb
2026-11-20 10:02:06 lead T-3 APPROVE head=aaa
2026-11-20 10:02:07 rev T-3 APPROVE head=bbb x=1
2026-11-20 10:03:00 tester T-4 PASS head=aaa
2026-11-20 10:03:01 tester2 T-4 PASS
2026-11-20 10:03:02 rev T-4 APPROVE
2026-11-20 10:03:03 rev T-4 CHANGES head=aaa
2026-11-20 10:03:04 dev-a T-4 DONE
2026-11-20 10:03:05 rev T-4 CHANGES head=aaa
2026-11-20 10:03:06 rev T-4 CHANGES head=aaa
2026-11-20 10:03:07 lead T-4 APPROVE head=aaa
2026-11-20 10:03:08 lead T-4 APPROVE head=aaa
2026-11-20 10:03:09 lead T-4 CHANGES head=aaa
2026-11-20 10:03:10 lead T-4 CHANGES head=aaa
2026-11-20 10:03:11 rev T-4 APPROVE head=bbb
2026-11-20 10:03:12 rev2 T-4 APPROVE head=bbb
2026-11-20 10:03:13 dev-b T-4 DONE
2026-11-20 10:03:14 ghost T-4 DONE
2026-11-20 10:03:15 rev T-4 APPROVE head=bbb
2026-11-20 10:03:16 rev T-4 APPROVE head=bbb
2026-11-20 10:04:00 rev T-5 APPROVE head=aaa
2026-11-20 10:04:01 lead T-5 MERGE abc
2026-11-20 10:04:02 tester C-1 CANDIDATE_FAIL task=T-5
2026-11-20 10:04:03 rev T-5 CHANGES head=aaa
2026-11-20 10:04:04 rev T-5 APPROVE head=aaa head=bbb
2026-11-20 10:04:05 rev T-5 DISPATCH_QUEUED sending id=1-77 intent=dispatch head=aaa
2026-11-20 10:05:00 lead T-6 SENT_BACK from=C-2
2026-11-20 10:05:01 lead T-6 MERGE
2026-11-20 10:05:02 lead T-7 SENT_BACK
2026-11-20 10:05:03 tester C-3 CANDIDATE_FAIL task=T-7 x
2026-11-20 10:05:04 lead T-7 SENT_BACK from=C-4 log=/a
10:05:05 lead T-8 SENT_BACK from=C-5
2026-11-20 10:05:06 tester C-6 CANDIDATE_FAIL
2026-11-20 10:05:07 tester C-7 CANDIDATE_FAIL  task=T-8
2026-11-20 10:05:08 rev T-8 APPROVE head=
2026-11-20 10:05:09 rev T-8 APPROVE head=aaa
2026-11-20 10:05:10 lead T-8 CHANGES
2026-11-20 10:06:00 tester C-8 CANDIDATE_FAIL note=1 task=T-9
2026-11-20 10:07:00 rev T-10 APPROVE head=aaa
2026-11-20 10:07:01 dev-a T-10 DONE
2026-11-20 10:07:02 lead T-10 CHANGES head=x
2026-11-20 10:07:03 rev T-10 APPROVE head=aaa
2026-11-20 10:08:00 rev T-11 APPROVE
2026-11-20 10:08:01 rev T-11 APPROVE
2026-11-20 10:09:00 rev T-12 APPROVE head=aaa
2026-11-20 10:09:01 rev2 T-12 APPROVE head=bbb
2026-11-20 10:09:02 rev T-12 APPROVE head=aaa
2026-11-20 10:09:03 rev2 T-12 APPROVE head=bbb
2026-11-20 10:10:00 rev T-13 APPROVE head=aaa
10:10:01 rev T-13 CHANGES head=aaa
2026-11-20 10:11:00 rev T-14 APPROVE head=aaa
2026-11-20 10:11:01 rev T-14 CHANGES head=aaa
`;

// default_task_line for a dev: the newest SENT_BACK names its candidate and the logs of its failed steps
const SENT = `2026-11-20 10:00:00 lead T-1 SENT_BACK from=C-1 log=/a/1.log,/b/2.log
2026-11-20 10:00:00 lead T-2 SENT_BACK from=C-2 log=/a/1.log
2026-11-20 10:00:00 lead T-3 SENT_BACK from=C-3
2026-11-20 10:00:00 lead T-4 SENT_BACK from=C-4 x log=a,/b y log=c,/d
2026-11-20 10:00:00 lead T-5 SENT_BACK from=
2026-11-20 10:00:00 lead T-6 SENT_BACK from=C-6 note= SENT_BACK from=C-7 log=/z
2026-11-20 10:00:00 lead T-7 SENT_BACK from=C-7 log=/a
2026-11-20 10:01:00 rev T-7 APPROVE head=aaa
2026-11-20 10:00:00 lead T-8 SENT_BACK log=/a,/b
10:00:00 lead T-9 SENT_BACK from=C-9
  2026-11-20 10:00:00  lead  T-10 SENT_BACK  from=C-10 log=/a,/b
2026-11-20 10:00:00 lead T-11 SENT_BACK\tfrom=C-11
2026-11-20 10:00:00 lead T.1 SENT_BACK from=C-12 log=,/x,/y
2026-11-20 10:00:00 lead T-12 SENT_BACK from=C-13 log=/a,/b\r
2026-11-20 10:00:00 lead T-13 SENT_BACK from=C-14 log=/a
2026-11-20 10:00:01 lead T-13 MERGE
2026-11-20 10:00:00 lead T-14 SENT_BACK from=C-15 log=/a
2026-11-20 10:00:01 lead T-14 MERGE\r
2026-11-20 10:00:00 lead T-15 SENT_BACK from=C-16 log= log=,/q
2026-11-20 10:00:00 lead T-16 SENT_BACK from=C-17 log=/a
2026-11-20 10:00:01 dev-a T-16 DISPATCH_FAILED id=1-77 intent=ended
2026-11-20 10:00:00 lead T-17 SENT_BACK from=C-18 log=/a,/b
2026-11-20 10:00:01 tester T-17 FAIL
2026-11-20 10:00:00 lead T-18  SENT_BACK from=C-19 log=/a
`;

test('the log projections and evidence_gate: the fixtures, the edge log and the hand-made logs', () => {
  const logs: [string, string, string[]][] = logFiles().map((f) => { const l = readFileSync(f, 'latin1'); return [f, l, tasksOf(l)]; });
  logs.push(['evidence', EVIDENCE, ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6', 'T-7', 'T-8', 'T-9', 'T-10', 'T-11', 'T-12', 'T-13', 'T-14']]);
  logs.push(['sent', SENT, ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6', 'T-7', 'T-8', 'T-9', 'T-10', 'T-11', 'T.1', 'T-12', 'T-13', 'T-14', 'T-15', 'T-16', 'T-17', 'T-18']]);
  for (const [label, log, tasks] of logs) {
    for (const name of ['full', 'bare', 'two', 'testonly', 'revonly']) {
      const run = new Run();
      projections(run, log, CONFS[name]!, tasks, 7);
      run.check(CONFS[name]!, log, `${label} (${name})`);
    }
  }
});

test(`${LOGS} generated logs: the log projections and evidence_gate`, () => {
  for (let seed = 1; seed <= LOGS; seed++) {
    const { log, tasks } = generateLog(seed);
    const conf = CONFS[seed % 3 === 0 ? 'two' : 'full']!;
    const run = new Run();
    projections(run, log, conf, tasks, seed);
    run.check(conf, log, `seed ${seed}`);
  }
});

// Briefs: acceptance rows (rows_gate) and the feature plan line (plan_gate)
const BRIEFS: Record<string, string> = {
  rows: '# T-1\n\n## Acceptance\n\n| # | Row |\n|---|---|\n| 1 | works |\n|  2  | also |\n',
  noRows: '# T-1\n\n## Acceptance\n\nnone yet\n',
  rowsAfterHeading: '## Acceptance\n## Notes\n| 1 | x |\n',
  noHeading: '| 1 | x |\n',
  twoHeadings: '## Acceptance\n## More acceptance\n| 1 | x |\n',
  noSpace: '##Acceptance\n| 1 | x |\n',
  lower: '### acceptance criteria\n| 3 | x |',
  badRows: '## Acceptance\n|1a| x |\n| x | y |\n',
  crlf: '## Acceptance\r\n| 1 | x |\r\n',
  crInside: '## Notes\rAcceptance\n| 1 | x |\n',
  tab: '## Acceptance\n|\t1 | x |\n',
  empty: '',
  plan1: '- Plan: F-1\n## Acceptance\n| 1 | x |\n',
  plan2: '- Plan: F-2\n## Acceptance\n| 1 | x |\n',
  planMany: '- Plan: F-12 and F-2\n',
  planIndent: '  - Plan: F-2\n-  Plan: F-2\n- Plan: F-x\n',
  planFirst: '- Plan: F-1 first\n- Plan: F-2\n',
  planSuffix: 'x\n- Plan: F-3abc\n',
  planCr: '- Plan: F-1\r\n',
};

const PLANS: Case[] = [
  { files: {} },
  { files: { 'PLAN.md': '# plan\n' } },
  { files: { 'PLAN.md': '# plan\n' }, approve: ['PLAN.md'] },
  { files: { 'PLAN.md': '# plan\n' }, approve: ['PLAN.md'], stale: ['PLAN.md'] },
  { files: { 'PLAN.md': null } },
];

// Each brief as tasks/T-1.md next to this plan state, with feature plans F-1 and F-12 approved and F-2 not
function fileCases(plans: readonly Case[]): Case[] {
  const out: Case[] = [];
  const features = { 'plan/F-1.md': '# F-1\n', 'plan/F-2.md': '# F-2\n', 'plan/F-12.md': '# F-12\n' };
  for (const p of plans) {
    for (const [name, brief] of Object.entries(BRIEFS)) {
      out.push({ files: { ...p.files, ...features, 'tasks/T-1.md': brief }, approve: [...(p.approve ?? []), 'plan/F-1.md', 'plan/F-12.md'], stale: p.stale ?? [] });
      if (name === 'plan2') out.push({ files: { ...p.files, 'tasks/T-1.md': brief, 'tasks/T-3.md': null }, approve: p.approve ?? [], stale: p.stale ?? [] });
    }
  }
  return out;
}

const COMBOS = ['dev:DISPATCH', 'dev:DONE', 'tester:DISPATCH', 'lead:APPROVE', 'reviewer:DISPATCH', 'lead:DISPATCH', 'planner:DISPATCH',
  'critic:DISPATCH', 'observer:DISPATCH', 'tester:PASS', 'reviewer:APPROVE', 'dev:BLOCKED', 'lead:MERGE', 'dev:CHANGES', 'squad:DISPATCH'];

// full: every role and event, one plan state (plan_gate does not run there); the teams where plan_gate runs: every
// plan state, the events of a dispatch and a DONE. T-3 has no brief (in one case a folder in its place).
test('task_guards: plan_gate, rows_gate and evidence_gate on briefs, plans, seals and team.conf variants', () => {
  const log = readFileSync(EDGE, 'latin1');
  const lines = parseLog(log);
  for (const name of ['full', 'bare', 'required', 'planner', 'plannerRequired']) {
    const conf = CONFS[name]!;
    const run = new Run();
    const combos = name === 'full' ? COMBOS : COMBOS.slice(0, 3);
    for (const c of fileCases(name === 'full' ? PLANS.slice(0, 1) : PLANS)) {
      run.add(`use ${caseDir(c)}`, ans('', 0));
      for (const combo of combos) {
        const [role, event] = combo.split(':') as [string, string];
        guards(run, lines, conf, c, role, event, 'T-1', 'aaa');
      }
      for (const event of ['DISPATCH', 'DONE']) guards(run, lines, conf, c, 'dev', event, 'T-3', '');
    }
    run.check(conf, log, name);
  }
});

test('default_task_line and review_file: the reports that exist and the reviews given to other seats', () => {
  const lines = parseLog(SENT);
  const conf = CONFS.two!;
  const p = (f: string): string => `${TD}/reports/${f}`;
  const cases: Case[] = [
    { files: {} },
    { files: { 'reports/T-7-test.md': 'x\n' } },
    { files: { 'reports/T-3-test.md': null } },
    { files: { 'reports/T-3-review-1.md': 'r\n' } },
    { files: { 'reports/T-3-review-1.md': 'r\n', 'reports/T-3-review-2.md': null } },
    { files: { 'seats/rev2.review': `T-3 ${p('T-3-review-1.md')}\n` } },
    { files: { 'seats/x.review': `T-3 ${p('T-3-review-1.md')}\r\n` } },
    { files: { 'seats/x.review': `T-3 ${p('T-3-review-1.md')}` } },
    { files: { 'seats/x.review': ` T-3 ${p('T-3-review-1.md')}\nT-3 ${p('T-3-review-2.md')} \n` } },
    { files: { 'seats/.review': `T-3 ${p('T-3-review-1.md')}\n`, 'seats/.x.review': `T-3 ${p('T-3-review-1.md')}\n` } },
    { files: { 'seats/rev.review': `T-1 ${p('T-1-review-1.md')}\nT-3 ${p('T-3-review-3.md')}\n`, 'seats/rev2.review': `T-3 ${p('T-3-review-4.md')}\nT-3 \n` } },
    { files: { 'seats/a.review': `T-3 ${p('T-3-review-1.md')}\n`, 'seats/b.review': `T-3 ${p('T-3-review-2.md')}\n`, 'reports/T-3-review-3.md': '' } },
    { files: { 'seats/T-3.review': `T-3 ${p('T-3-review-1.md')}\n`, 'seats/rev.review': null } },
  ];
  const run = new Run();
  for (const c of cases) {
    run.add(`use ${caseDir(c)}`, ans('', 0));
    const rep = reports(c);
    for (const task of ['T-1', 'T-3', 'T-7', 'T.1']) {
      for (const round of [1, 2, 3]) {
        for (const seat of ['rev', 'rev2', '', 'x']) {
          run.add(`rf ${task} ${round} ${u(seat)}`, ans(reviewFile(TD, task, round, seat, rep), 0));
          run.add(`dl reviewer ${task} ${round} ${u(seat)}`, ans(defaultTaskLine('reviewer', task, round, seat, lines, TD, rep), 0));
        }
        for (const role of ['dev', 'tester', 'lead', 'observer']) run.add(`dl ${role} ${task} ${round} dev-a`, ans(defaultTaskLine(role, task, round, 'dev-a', lines, TD, rep), 0));
      }
    }
  }
  run.check(conf, SENT, 'reports');
});

test('a task sent back for a row of its candidate: with test_once its dev reads the test report (064)', () => {
  const log = '2026-12-01 10:00:00 lead T-1 SENT_BACK from=CANDIDATE-1\n';
  const dir = caseDir({ files: { 'reports/T-1-test.md': 'x\n' } });
  const files = (testOnce: boolean): Reports => ({ exists: () => true, isFile: () => true, testOnce, reviews: new Map() });
  for (const [once, want] of [[true, /if @TD\/reports\/T-1-test\.md is about CANDIDATE-1, read its rows that are not pass; else, .*ask the lead/], [false, /ask the lead what failed/]] as const) {
    const conf = `seat lead claude lead\nseat dev-a claude dev\n${once ? 'test_once on\n' : ''}`;
    const line = answers(DRIVE, conf, log, [`use ${dir}`, 'dl dev T-1 1 -'])[1]!;
    assert.match(line, want);
    assert.equal(ans(defaultTaskLine('dev', 'T-1', 1, '', parseLog(log), '@TD', files(once)), 0), line);
    for (const l of [' log=/x/1.log', ' log=/x/1.log,/x/2.log']) { // the step can have failed for the other task
      const lg = log.replace('\n', `${l}\n`), both = answers(DRIVE, conf, lg, [`use ${dir}`, 'dl dev T-1 1 -'])[1]!;
      assert.match(both, once ? /\/x\/1\.log.*update your report\. Read also the rows that are not pass in @TD\/reports\/T-1-test\.md, if it is about CANDIDATE-1\./ : /\/x\/1\.log.*update your report\.(?! Read)/);
      assert.equal(ans(defaultTaskLine('dev', 'T-1', 1, '', parseLog(lg), '@TD', files(once)), 0), both);
    }
  }
});

test('request_kind, clear_cmd, seat_model_arg and usage_tag', () => {
  const dir = mkdtempSync(join(ROOT, 'str-'));
  let n = 0;
  const put = (text: string): string => { const f = join(dir, `in-${n++}`); writeFileSync(f, text, 'latin1'); return f; };
  const run = new Run();
  const kinds: string[][] = [[], ['s'], ['--contract'], ['s', 't'], ['s', 't', '--contract'], ['s', 't', '--escalate', '--contract'],
    ['s', 't', '--escalate'], ['s', 't', '--reassign', '--contract'], ['s', 't', '--contract', '--escalate'], ['s', '--contract'],
    ['s', 't', ''], ['s', 't', '--escalate', '--escalate', '--contract'], ['s', 't', '--contract=1'], ['--escalate', '--contract', '--contract']];
  for (const a of kinds) run.add(`rk ${put(a.map((x) => `${x}\0`).join(''))}`, ans(String(requestKind(a)), 0));
  for (const k of ['claude', 'codex', 'opencode', 'gemini', '', 'Claude', 'claude ', '-']) run.add(`cc ${put(k)}`, ans(clearCmd(k), 0));
  const args = ['', '--model opus', '-m gpt-5', '--model=sonnet x', '--model', 'x --model', '-m', '--resume -m a --model b', '--model= x',
    '--model=', '  --model\t opus  ', '--modelx y', '-M y', '--model -m z', '-m --model=q', 'a\nb --model c', '--model\nopus', 'a --model\n-m b', '-m\n--model=c', 'x --model=\r y'];
  for (const a of args) run.add(`ma ${put(a)}`, ans(seatModelArg(a), 0));
  const v = (p5: string, p7: string): string => `{"p5":${p5},"r5":1,"p7":${p7},"r7":2}`;
  const values = ['41.7', '41.70', '0', '100', 'null', 'false', 'true', '"12.5"', '""', '".5"', '1e2', '0.0000001', '0.000001', '-0.0',
    '1.50e1', '0e5', '0.00e-3', '123e-2', '1E400', '12345678901234567890', '-12.5', '{"a":1.5}', '[1.5,"x",null,true]', '"a b"'];
  const usage: [string, string][] = [['', ''], [v('41.7', '12'), ''], ['', v('3', 'null')], [v('1', '2'), v('3.9', '4')],
    ['nope', v('1', '2')], [v('1', '2'), 'nope'], ['5', ''], ['null', 'null'], ['[1]', '"s"'], [`${v('1', '2')}\n${v('3', '4')}`, ''],
    [`${v('1', '2')}\n\n`, '\n'], [`${v('1', '2')}\n\n${v('3', '4')}`, `${v('5', '6')}\n \t\n${v('7', '8')}`], ['   ', v('1', '2')], [`${v('1', '2')}\nnope\n${v('3', '4')}`, ''], ['{"p5":1,"p5":2}', '{}'],
    [`5\n${v('7', '8')}`, `true\n${v('9', '9')}`], ['{"p7":3}', '{"p5":4}']];
  for (const x of values) usage.push([v(x, '1'), v('2', x)]);
  for (const [c, x] of usage) {
    const d = join(dir, `u-${n++}`);
    mkdirSync(d);
    writeFileSync(join(d, 'claude'), c, 'latin1');
    writeFileSync(join(d, 'codex'), x, 'latin1');
    run.add(`ut ${d}`, ans(usageTag(c, x), 0));
  }
  run.check(CONFS.full!, '', 'strings');
});
