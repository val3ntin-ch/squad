// What `squad done` decides (ticket 048e), pure, as bash's done_gate and done_checks: the report's acceptance rows
// against the brief's, and a dev's done_check runs in the log (a candidate's receipt: merge.ts's candidateCheck).
// A refusal is bash's die message; '' lets the report through. Texts are bytes as latin1 strings.
import { arg, type Line } from './codec.ts';
import { acceptanceRows } from './guards.ts';
import { readsExit } from './heavy.ts';

const records = (text: string): string[] => { const r = text.split('\n'); if (r[r.length - 1] === '') r.pop(); return r; };
const lower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

// report_rows: "<number> <result>" from the report's acceptance table; the result is one word
export function reportRows(report: string): [string, string][] {
  const out: [string, string][] = [];
  let on = false, table = false;
  for (const rec of records(report)) {
    if (/^#+ .*[Aa]cceptance/.test(rec) || /^\**[Aa]cceptance( +\([^)]*\))?:?\**:? *$/.test(rec)) { on = true; continue; }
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

// task_rows: as reportRows, from every table from the line on (0-based): a numbered row however its number is written, and as row x
// a row with another label: each one of a table with numbered rows or a Result column, else one that failed or is open
export function taskRows(report: string, from: number): [string, string][] {
  const out: string[] = [], dash = /^[ \t|:-]*-[ \t|:-]*$/, bad = /^(not met|not-met|fail|failed|pending|unavailable|inconclusive|blocked)([^a-z]|$)/, only = /^(not met|not-met|fail|failed|pending|unavailable|inconclusive|blocked)[ \t*_`.:]*$/, other = /^(status|outcome|verdict)([^a-z]|$)/, trim = (x = ''): string => lower(x).replace(/^[ \t*_`]*/, ''), bare = (x: string): string => lower(x).replace(/^[ \t|*_`]*/, '');
  let table: string[] = [], bar = false;
  const flush = (): void => { // a table as a whole: its first line is a heading when a line of dashes follows
    const head = table.length > 1 && dash.test(table[1]!), rows: { text: string; label: boolean; none: boolean; word: boolean }[] = [];
    const names = head ? table[0]!.split('|').map(trim) : [], isResult = (x = ''): boolean => /^results?([^a-z]|$)/.test(x);
    const named = names.findIndex((x, i) => i > 0 && isResult(x)), first = named < 0 && isResult(names[0]) && !/^(pass|passed|fail|failed)[ \t*_`]*([(,.:;]|$)/.test(names[1] ?? ''); // first: not a table of facts, Result | PASS
    const col = named < 0 && !first ? names.findIndex((x, i) => i > 0 && other.test(x)) : named, second = col < 0 && other.test(names[0] ?? ''); // second: Status first
    let all = named > 0 || first;
    for (const line of table.slice(head ? 1 : 0)) {
      const raw = line.split('|'), turn = second && only.test(trim(raw[0])) && !/^(0([^0-9]|$)|none|-*[ \t*_`]*$)/.test(trim(raw[1])); // failed | 0 is a count
      const [label = '', ...cells] = first || turn ? [`${turn ? 'x' : ''}${raw[1] ?? ''}`, raw[0]!, ''] : raw; // the label is the second cell
      if (dash.test(line) || cells.length === 0) continue;
      const n = label.replace(/[ \t*_`#()]/g, '').replace(/[.:]$/, ''), at = named < 0 && only.test(trim(cells[0])) && !bad.test(trim(cells[col - 1])) ? 0 : Math.max(col, 1) - 1; // a second cell that is only failed or open counts before a Status that is not
      const rest = `|${cells.slice(at).join('|')}`, cell = bare(rest), word = bad.test(cell); // `|`: the row ends before that column
      if (/^[0-9]+$/.test(n)) { if (bar || head || word || /^(met|pass|passed)[ \t*_`]*(\||$)/.test(cell)) { rows.push({ text: `| 1${n} ${rest}`, label: false, none: false, word }); if (bar || head) all = true; } } // a line of code can start with its number and a pipe
      else if (!bar && !head) continue;
      else if (/^results?[ \t*_`]*(\||$)/.test(cell)) all = true;
      else rows.push({ text: `| 2 ${rest}`, label: true, none: n === '', word });
    }
    out.push(...rows.filter((x) => !x.label || x.word || (all && !x.none)).map((x) => x.text));
    table = [];
  };
  for (const raw of report.replace(/\r/g, '').replaceAll('\\|', '/').split('\n').slice(from)) {
    const line = raw.replace(/^[ \t>]*/, ''), b = line.startsWith('|');
    if (b !== bar || !line.includes('|')) flush();
    bar = b;
    if (line.includes('|')) table.push(b ? line.slice(1) : line);
  }
  flush();
  // reportRows takes numbers only: 1<number>, or 2 for a label
  return reportRows(['## Acceptance', ...out, ''].join('\n')).map(([n, r]) => [n === '2' ? 'x' : n.slice(1), r]);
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
export function doneGate(task: string, status: string, role: string, briefPath: string, brief: string | undefined, reportPath: string, report: string | undefined, stopped = ''): Gate {
  if (brief === undefined) return { note: `no brief ${briefPath}: gate skipped`, untested: '', devCheck: '' };
  const rows = acceptanceRows(brief);
  if (rows.length === 0) return { note: 'the brief has no acceptance rows: gate skipped', untested: '', devCheck: '' };
  if (report === undefined) return { why: `write ${reportPath} first (it needs a row for each acceptance row: ${rows.join(' ')}).` };
  const results = reportRows(report);
  let missing = '', failed = '', open = '';
  for (const n of rows) {
    const r = results.find(([x]) => Number(x) === Number(n))?.[1] ?? ''; // awk's $1 == n: numbers, so 01 is 1
    if (r === '') missing += ` ${n}`;
    else if (r === 'fail') failed += ` ${n}`;
    else if (r === 'unknown') return { why: `${status} refused: acceptance row ${n} has no valid result. Write one of: pass, fail, pending, unavailable, inconclusive.` };
    else if (r !== 'pass') open += ` ${n}(${r})`;
  }
  if (missing) return { why: `${status} refused: the report has no row for acceptance row(s)${missing}. Add each row with its result and evidence, in a table under the heading "## Acceptance".` };
  if (failed) return { why: `${status} refused: acceptance row(s)${failed} failed. Fix them, or report BLOCKED (dev) / FAIL (tester).` };
  // a run that was stopped (rc=124) proves nothing: a later one has to pass, or a row of the report says so
  if (stopped && !open.includes('(inconclusive)') && !(task.startsWith('CANDIDATE-') && status === 'PASS')) return { why: `${status} refused: a run for ${task} was stopped before it ended, no run of ${stopped} for ${task} passed after it, and no row says inconclusive. Run it again with 'squad heavy ${stopped} ${task}', whole or in parts that each fit the time limit, or ${status === 'PASS' ? 'report FAIL and name the run' : 'give the row that it should prove the result inconclusive'}.` };
  const devCheck = role === 'dev' ? devCheckCmd(brief) : '';
  if (readsExit(devCheck)) return { why: `${status} refused: the dev check of ${briefPath} reads the exit code of a test ($? or PIPESTATUS), so a failed test would count as passed. Ask the lead to write it without that: ${devCheck}` };
  if (task.startsWith('CANDIDATE-') && status === 'PASS') {
    if (results.some(([, r]) => r !== 'pass')) return { why: 'PASS refused: the report has a row that is not pass (a candidate passes only when every row passes).' };
    const ns = results.map(([n]) => n);
    if (ns.some((n, i) => ns.indexOf(n) !== i)) return { why: 'PASS refused: the report lists a row twice.' };
    if (open) return { why: `PASS refused: row(s)${open} are not tested; a candidate passes only when every row passes.` };
  }
  return open ? { note: `not verified: rows${open}`, untested: open.replace(/\([a-z]*\)/g, '').replace(/^ /, '').replace(/ /g, ','), devCheck } : { note: '', untested: '', devCheck };
}

// a heavy run of the seat for the task was stopped, and none passed after it. squad does not judge what a run proves; a
// candidate's PASS has its receipt (candidateCheck)
export function lastRunStopped(log: readonly Line[], seat: string, task: string, cand = ''): boolean { // with a candidate: since it was built
  let stopped = false, step = '', before = false, last = false;
  for (const l of log) {
    if (cand !== '' && l.task === cand && l.event === 'CANDIDATE') stopped = false;
    if (l.intent || !l.date.includes(' ') || l.seat !== seat || l.task !== task || l.event !== 'HEAVY_END') continue;
    const rc = arg(l, 'rc'), of = arg(l, 'step');
    let ok = rc === '0';
    if (of) { // a batch passes as a whole; a step that ran again counts with its last result
      const [k = '', n = ''] = of.split('/');
      if (k === '1') before = true;
      else if (k !== step) before = before && last;
      step = k; last = ok; ok = ok && before && k === n;
    }
    if (rc === '124') stopped = true;
    if (ok) stopped = false;
  }
  return stopped;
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
        ok = !part && (x === check || (st && (x === `bash -o pipefail -c ${check}` || x === `bash -c ${check}`)));
      }
    }
    if (l.event === 'HEAVY_END') { if (ok && a === 'rc=0') pass = true; ok = false; }
  }
  return pass;
}


// the commit a tester's or reviewer's report names ("Tested: task/<task> @ <sha>"), the newest; '' none
export function namedCommit(report: string, task: string): string {
  const t = task.replace(/\./g, '\\.');
  const re = new RegExp(`^[\\s\\S]*(Tested|Reviewed): *(task/)?${t} *(@|at) *([0-9a-f]{7,40})([^0-9a-f][\\s\\S]*)?$`); // sed's . matches a CR too
  let out = '';
  for (const l of records(report.replace(/[*`]/g, ''))) { const m = re.exec(l); if (m) out = m[4]!; }
  return out;
}
