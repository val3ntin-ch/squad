// What `squad done` decides (ticket 048e), pure, as bash's done_gate, done_checks and candidate_check: the report's
// acceptance rows against the brief's, a dev's done_check runs in the log, and a candidate's record against its receipt.
// A refusal is bash's die message; '' lets the report through. Texts are bytes as latin1 strings.
import { type Line } from './codec.ts';
import { acceptanceRows } from './guards.ts';

const records = (text: string): string[] => { const r = text.split('\n'); if (r[r.length - 1] === '') r.pop(); return r; };
const lower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

// report_rows: "<number> <result>" from the report's acceptance table; the result is one word
export function reportRows(report: string): [string, string][] {
  const out: [string, string][] = [];
  let on = false, table = false;
  for (const rec of records(report)) {
    if (/^#+ .*[Aa]cceptance/.test(rec) || /^\**[Aa]cceptance\**:? *$/.test(rec)) { on = true; continue; }
    if (on && /^\| *[0-9]+ *\|/.test(rec)) {
      const a = rec.split('|');
      const n = (a[1] ?? '').replace(/ /g, '');
      let r = lower(a[2] ?? '').replace(/[*`_]/g, '').replace(/^ +| +$/g, '');
      r = /^(not met|not-met|fail|failed)( |$)/.test(r) ? 'fail' : /^(met|pass|passed)( |$)/.test(r) ? 'pass' : /^pending( |$)/.test(r) ? 'pending'
        : /^unavailable( |$)/.test(r) ? 'unavailable' : /^inconclusive( |$)/.test(r) ? 'inconclusive' : 'unknown';
      out.push([n, r]);
      continue;
    }
    if (on && table && !rec.startsWith('|')) break;
    if (on && rec.startsWith('|')) table = true;
  }
  return out;
}

// dev_check_cmd: the first `command` under "## Dev check"
export function devCheckCmd(brief: string): string {
  let on = false;
  for (const rec of records(brief)) {
    if (/^#+ +Dev check/.test(rec)) { on = true; continue; }
    if (on && rec.startsWith('#')) break;
    const m = on ? /`[^`]+`/.exec(rec) : null;
    if (m) return m[0].slice(1, -1);
  }
  return '';
}

export type Gate = { readonly why: string } | { readonly note: string; readonly untested: string; readonly devCheck: string };

// done_gate, after a candidate's own checks: the report has a row for every acceptance row of the brief, none failed;
// a candidate's PASS needs every row passed. devCheck: the dev's check to run ('' none)
export function doneGate(task: string, status: string, role: string, briefPath: string, brief: string | undefined, reportPath: string, report: string | undefined): Gate {
  if (brief === undefined) return { note: `no brief ${briefPath}: gate skipped`, untested: '', devCheck: '' };
  const rows = acceptanceRows(brief);
  if (rows.length === 0) return { note: 'the brief has no acceptance rows: gate skipped', untested: '', devCheck: '' };
  if (report === undefined) return { why: `write ${reportPath} first (it needs a row for each acceptance row: ${rows.join(' ')}).` };
  const results = reportRows(report);
  let missing = '', failed = '', open = '';
  for (const n of rows) {
    const r = results.find(([x]) => x === n)?.[1] ?? '';
    if (r === '') missing += ` ${n}`;
    else if (r === 'fail') failed += ` ${n}`;
    else if (r === 'unknown') return { why: `${status} refused: acceptance row ${n} has no valid result. Write one of: pass, fail, pending, unavailable, inconclusive.` };
    else if (r !== 'pass') open += ` ${n}(${r})`;
  }
  if (missing) return { why: `${status} refused: the report has no row for acceptance row(s)${missing}. Add each row with its result and evidence.` };
  if (failed) return { why: `${status} refused: acceptance row(s)${failed} failed. Fix them, or report BLOCKED (dev) / FAIL (tester).` };
  const devCheck = role === 'dev' ? devCheckCmd(brief) : '';
  if (task.startsWith('CANDIDATE-') && status === 'PASS') {
    if (results.some(([, r]) => r !== 'pass')) return { why: 'PASS refused: the report has a row that is not pass (a candidate passes only when every row passes).' };
    const ns = results.map(([n]) => n);
    if (ns.some((n, i) => ns.indexOf(n) !== i)) return { why: 'PASS refused: the report lists a row twice.' };
    if (open) return { why: `PASS refused: row(s)${open} are not tested; a candidate passes only when every row passes.` };
  }
  return open ? { note: `not verified: rows${open}`, untested: open.replace(/\([a-z]*\)/g, '').replace(/^ /, '').replace(/ /g, ','), devCheck } : { note: '', untested: '', devCheck };
}

// the done_check commands of team.conf, one a line, blanks squeezed (bash's load_conf)
export function doneChecks(conf: string): string[] {
  const out: string[] = [];
  for (const raw of conf.split('\n')) {
    const line = raw.replace(/#.*/, '').replace(/^[ \t\n]+/, '');
    const m = /^([^ \t\n]+)[ \t\n]*(.*?)[ \t\n]*$/.exec(line);
    if (m && m[1] === 'done_check' && m[2] !== '') out.push(m[2]!.replace(/[ \t]+/g, ' '));
  }
  return out;
}

// done_checks: a passed, whole 'squad heavy' run of this seat for this task on this commit, for one check
export function checkRan(log: readonly Line[], seat: string, task: string, full: string, check: string): boolean {
  let ok = false, pass = false;
  for (const l of log) {
    if (l.intent || !l.date.includes(' ') || l.seat !== seat || l.task !== task) continue;
    const a = l.fields[l.argStart - 1] ?? '';
    if (l.event === 'HEAVY_START') {
      ok = false;
      if (a === `sha=${full}`) {
        let x = l.raw.slice(l.raw.indexOf(' HEAVY_START ') + 13);
        x = x.replace(/^sha=[^ ]* limit=[^ ]*/, '').replace(/^ waited=[^ ]*/, '');
        const part = /^ sample=[^ ]*/.test(x); x = x.replace(/^ sample=[^ ]*/, '').replace(/^ in=[^ ]*/, '');
        const st = /^ step=[^ ]*/.test(x); x = x.replace(/^ step=[^ ]*/, '').replace(/^ /, '');
        ok = !part && (x === check || (st && x === `bash -c ${check}`));
      }
    }
    if (l.event === 'HEAVY_END') { if (ok && a === 'rc=0') pass = true; ok = false; }
  }
  return pass;
}

// "key=value" lines: the first value of a key ('' none)
export const kv = (text: string | undefined, key: string): string => records(text ?? '').find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1) ?? '';
// a check list's commands, one a line
export const checkLines = (text: string): string[] => records(text).filter((l) => !/^[ \t\n\r\f\v]*(#|$)/.test(l));

export interface CandidateFiles {
  readonly record: string | undefined; // candidates/<c>
  readonly receiptIsFile: boolean; // receipts/<c> is a plain file (an older squad)
  readonly receipt: string | undefined; // receipts/<c>/receipt
  readonly checks: string | undefined; // tasks/<c>.checks
  readonly brief: string | undefined; // tasks/<c>.md
  readonly hash: (which: 'record' | 'checks' | 'brief') => string; // plan_hash of that file
}

// candidate_check: its record, the runner's receipt and today's brief and check list agree; why not, or ''
export function candidateCheck(c: string, f: CandidateFiles): string {
  if (f.record === undefined) return `${c} was not built with 'squad candidate' (no record).`;
  if (f.receiptIsFile) return `the receipt of ${c} is a plain file from before squad kept the receipt in a folder: run the checks of ${c} again.`;
  if (f.receipt === undefined) return `no receipt for ${c}: the tester's 'squad heavy <tester> ${c} --batch .team/tasks/${c}.checks' writes it.`;
  if (kv(f.receipt, 'build') !== f.hash('record')) return `the receipt is from another build of ${c}: run it again.`;
  if (kv(f.receipt, 'sha') !== kv(f.record, 'sha')) return `the receipt is for another commit than ${c}.`;
  if (!(f.checks !== undefined && kv(f.record, 'checks') === f.hash('checks') && kv(f.receipt, 'checks') === kv(f.record, 'checks'))) return `the check list of ${c} changed after it was built or run: build a new candidate with the next free number.`;
  if (!(f.brief !== undefined && kv(f.record, 'brief') === f.hash('brief'))) return `the brief of ${c} changed after it was built: build a new candidate with the next free number.`;
  const want = String(checkLines(f.checks).length);
  const n = kv(f.receipt, 'steps');
  if ((n || '0') !== want) return `the receipt has ${n || '0'} of ${want} checks: the run did not finish.`;
  for (let k = 1; k <= Number(n); k++) { const r = kv(f.receipt, `step${k}`); if (r !== '0') return `check ${k} of ${c} failed (exit ${r || '?'}).`; }
  return '';
}

// the commit a tester's or reviewer's report names ("Tested: task/<task> @ <sha>"), the newest; '' none
export function namedCommit(report: string, task: string): string {
  const t = task.replace(/\./g, '\\.');
  const re = new RegExp(`^.*(Tested|Reviewed): *(task/)?${t} *(@|at) *([0-9a-f]{7,40})([^0-9a-f].*)?$`);
  let out = '';
  for (const l of records(report.replace(/[*`]/g, ''))) { const m = re.exec(l); if (m) out = m[4]!; }
  return out;
}
