// What cmd_dispatch decides before it sends, as bash decides it: the guards of TASK_TABLE (task_guards: plan_gate,
// rows_gate, evidence_gate), the review round, the lead's verdict, a sent-back task, the default task line and the
// review file, request_kind, clear_cmd, seat_model_arg and usage_tag. A guard returns bash's die message, or ''.
// Texts are bytes as latin1 strings, as bash and awk see them with LC_ALL=C.
import { arg, field, type Line } from './codec.ts';
import type { Conf } from './conf.ts';
import type { Team } from './project.ts';
import { TASK_TABLE } from './table.ts';

const bytes = (s: string): string => String.fromCharCode(...new TextEncoder().encode(s));
const ELLIPSIS = bytes('…');

const dated = (l: Line): boolean => l.date.includes(' ');
const names = (team: Team, role: string): string[] => team.seats.filter((s) => s.role === role).map((s) => s.name);
const hasRole = (team: Team, role: string): boolean => team.seats.some((s) => s.role === role);
// awk's records: one per newline; a last line with no newline is a record too
const records = (text: string): string[] => { const r = text.split('\n'); if (r[r.length - 1] === '') r.pop(); return r; };

export interface GuardInput {
  readonly lines: readonly Line[];
  readonly team: Team;
  readonly teamDir: string; // TEAM_DIR, as the messages name it
  readonly planMode: string; // PLAN_MODE: required or optional
  readonly ownerName: string; // OWNER_NAME
  readonly taskHead: string; // TASK_HEAD: the commit of task/<task>, or ''
  readonly brief: string | undefined; // tasks/<task>.md when it is a regular file ('' when it cannot be read)
  readonly testOnce: boolean; // test_once on
  readonly planFile: boolean; // PLAN.md is a regular file
  readonly approved: (plan: string) => boolean; // plan_approved of "PLAN.md" or "plan/<F-n>.md" in TEAM_DIR
}

// The lead's APPROVE: the tester's PASS and a reviewer's verdict name the task's commit (only for the seats the team has).
// test_once: no PASS, but a FAIL counts until the dev reports again or this commit passes
export function evidenceGate(lines: readonly Line[], team: Team, task: string, head: string, once = false): string {
  if (!hasRole(team, 'tester') && !hasRole(team, 'reviewer')) return '';
  if (head === '') return ''; // no task branch: there is no commit to approve
  let tst = ' ', revs = ' ', devs = ' ';
  for (const s of team.seats) {
    if (s.role === 'tester') tst += `${s.name} `;
    else if (s.role === 'reviewer') revs += `${s.name} `;
    else if (s.role === 'dev') devs += `${s.name} `;
  }
  let p = false, r = false; const open = new Map<string, boolean>(); // the failures of the task; true: only its dev or a PASS of the task ends it
  const cands = new Set<string>(), backs = new Set<string>(); // the candidates that failed on the task, and those it was sent back from before they failed
  for (const l of lines) {
    if (l.intent || !dated(l)) continue;
    // a candidate that failed on the task: a FAIL too. Its first SENT_BACK is the same FAIL, whichever of the two comes first, also when the dev has reported again between them; the review comes after both, as for squad candidate
    if (once && l.event === 'CANDIDATE_FAIL' && field(l, l.argStart) === `task=${task}`) { r = false; if (!backs.delete(l.task)) { cands.add(l.task); if (!open.has(l.task)) open.set(l.task, false); } }
    if (l.event === 'PASS' && tst.includes(` ${l.seat} `)) { cands.delete(l.task); backs.delete(l.task); if (open.get(l.task) === false) open.delete(l.task); } // it passes now, and nobody sent the task back
    if (l.event === 'FAIL' && tst.includes(` ${l.seat} `)) cands.delete(l.task); // it ran again: a SENT_BACK after this is a new failure
    if (l.task !== task) continue;
    if (once && l.event === 'SENT_BACK') { const x = arg(l, 'from'), named = cands.delete(x); r = false; if (!named) backs.add(x); if (!named || open.has(x)) open.set(x, true); }
    if (l.event === 'APPROVE' && l.seat === team.lead) backs.clear();
    if ((l.event === 'PASS' || l.event === 'FAIL') && tst.includes(` ${l.seat} `)) { p = l.event === 'PASS' && arg(l, 'head') === head; if (p) open.clear(); else if (l.event === 'FAIL') open.set(task, true); }
    if (l.event === 'DONE' && devs.includes(` ${l.seat} `)) { if (open.size > 0 && once) r = false; open.clear(); } // the verdict from before the FAIL did not see it
    if ((l.event === 'APPROVE' || l.event === 'CHANGES') && revs.includes(` ${l.seat} `) && arg(l, 'head') === head) r = true;
  }
  if (once) p = open.size === 0;
  const miss: string[] = [];
  if (tst !== ' ' && !p) miss.push(once ? "the dev's DONE after the tester's FAIL or the send-back" : "the tester's PASS");
  if (revs !== ' ' && !r) miss.push("a reviewer's verdict");
  if (miss.length === 0) return '';
  const next = !once ? 'the tester on it again, then the reviewer' : !p && tst !== ' ' ? `the dev, then ${revs !== ' ' ? 'the reviewer on' : 'review'} its new commit` : 'the reviewer on it again';
  return `APPROVE refused: ${miss.join(' and ')} of ${head.slice(0, 7)}, the commit of task/${task}, is not on record. A PASS or a verdict counts for the commit its report names ("Tested: task/${task} @ <sha>", "Reviewed: ${ELLIPSIS}"); one with no commit (an older squad, or no such line) does not: dispatch ${next}.`;
}

// acceptance_rows: the row numbers of the brief's acceptance table
export function acceptanceRows(brief: string): string[] {
  const out: string[] = [];
  let on = false;
  for (const rec of records(brief)) {
    if (/^#+ .*[Aa]cceptance/s.test(rec)) { on = true; continue; }
    if (on && rec.startsWith('#')) break;
    if (on && /^\| *[0-9]+ *\|/.test(rec)) out.push(rec.split('|')[1]!.replace(/ /g, ''));
  }
  return out;
}

// contract_rows: the names in the first cells of the contract's tables, or why it cannot be read: a guess at a free text would lose a row
export function contractRows(contract: string): { readonly rows: string[]; readonly why: string } {
  const rows = new Set<string>(), no = (why: string) => ({ rows: [], why });
  let on = 0;
  for (const [i, raw] of contract.split('\n').entries()) {
    const line = raw.replace(/\r$/, '');
    if (!/^[ \t]*\|/.test(line)) {
      if (on > 0 && /[^ \t]/.test(line)) return no(`line ${i + 1} is text right below a table`);
      // the second line of each Markdown table is only bars and dashes, behind spaces and > at most
      if ((!/[A-Za-z0-9]/.test(line) && line.includes('|') && line.includes('-')) || /<(table|tr|td|th)([ \t>]|$)/i.test(line)) return no(`line ${i + 1} belongs to a table of another form`);
      if (on === 1) return no(`line ${i} has no |---| line below it`);
      on = 0; continue;
    }
    if (on === 0) { on = 1; continue; }
    if (on === 1) { on = 2; if (!/^[ \t|:-]+$/.test(line)) return no(`line ${i + 1} is no |---| line below the heads`); continue; }
    const name = line.split('|')[1]!.replaceAll('*', '').replace(/^[ \t]+|[ \t]+$/g, '');
    if (!/^[A-Za-z0-9.-]+$/.test(name) || rows.has(name)) return no(`line ${i + 1} has no name of its own`);
    rows.add(name);
  }
  if (on === 1) return no(`line ${contract.split('\n').length} has no |---| line below it`); // the file ends without a line end
  return rows.size === 0 ? no('it has no table rows') : { rows: [...rows], why: '' };
}

// A dev's DONE: its brief says what done means
export function rowsGate(teamDir: string, task: string, brief: string | undefined): string {
  if (brief === undefined || acceptanceRows(brief).length > 0) return '';
  return `DONE refused: the brief ${teamDir}/tasks/${task}.md has no acceptance rows (a heading with the word Acceptance, then table rows '| 1 | ... |'). Ask the lead to add them.`;
}

// The feature plans that the brief's first "- Plan: F-<n>" line names, one a line (grep -m1, then grep -o)
function featurePlan(brief: string | undefined): string {
  if (brief === undefined) return '';
  const line = records(brief).find((l) => /^- Plan: F-[0-9]+/.test(l));
  return line === undefined ? '' : (line.match(/F-[0-9]+/g) ?? []).join('\n');
}

// The task's plan is approved (in a team with a planner, or with 'plan required').
// The PLAN.md message names it from the repository: TEAM_DIR is always <repo>/.team (find_repo).
export function planGate(task: string, w: GuardInput): string {
  const planner = hasRole(w.team, 'planner');
  const owner = w.ownerName;
  if (w.planMode !== 'required' && !planner) return '';
  if (w.planMode === 'required' && !w.planFile) {
    const how = planner
      ? `start it with squad plan "<goal>", then ${owner}: squad plan --approve`
      : "this team has no planner seat. Add one to .team/team.conf ('seat planner claude planner -') and run squad up, or write 'plan optional' there";
    return `no task starts without an approved plan ('plan required' in team.conf) and there is no PLAN.md: ${how}.`;
  }
  // a team that started before the planner has no PLAN.md: its work goes on, and only new features need a plan
  if (w.planFile && !w.approved('PLAN.md')) return `no task starts before ${owner} approves the plan: .team/PLAN.md (the planner: squad plan "<goal>"; ${owner}: squad plan --approve).`;
  const fp = featurePlan(w.brief);
  if (fp !== '' && !w.approved(`plan/${fp}.md`)) return `${task} belongs to feature plan ${fp}, which ${owner} has not approved yet (squad plan --approve ${fp}).`;
  return '';
}

// Runs the guards that TASK_TABLE names for <role>:<EVENT>, sorted and once each; the first refusal ends it
export function taskGuards(role: string, event: string, task: string, w: GuardInput): string {
  const want = `${role}:${event}`;
  const gs = [...new Set(TASK_TABLE.filter((r) => `${r.role}:${r.event}` === want && r.guard !== undefined).map((r) => r.guard!))].sort();
  for (const g of gs) {
    const why = g === 'plan_gate' ? planGate(task, w) : g === 'rows_gate' ? rowsGate(w.teamDir, task, w.brief) : evidenceGate(w.lines, w.team, task, w.taskHead, w.testOnce);
    if (why !== '') return why;
  }
  return '';
}

// The round the next review gets: 1 + the review rounds in the log (the verdicts of reviewer and lead up to the dev's
// next DONE are one round). A second verdict of the same seat on the same commit is a new round too; not the lead's
// APPROVE logged again, and not a verdict that names its commit after one that named none or another.
export function reviewRound(lines: readonly Line[], team: Team, task: string): number {
  const revs = ` ${team.lead}${names(team, 'reviewer').map((s) => ` ${s}`).join('')} `;
  const devs = ` ${names(team, 'dev').join(' ')} `;
  const hd = new Map<string, string>();
  let seen = new Set<string>();
  let n = 0, inRound = false;
  for (const l of lines) {
    if (l.intent || l.task !== task) continue;
    if ((l.event === 'APPROVE' || l.event === 'CHANGES') && revs.includes(` ${l.seat} `)) {
      const h = arg(l, 'head');
      const was = hd.get(l.seat) ?? '';
      const again = seen.has(l.seat) && was !== '' && was === h && !(l.seat === team.lead && l.event === 'APPROVE');
      hd.set(l.seat, h);
      if (!inRound || again) { n++; seen = new Set(); }
      seen.add(l.seat);
      inRound = true;
    }
    if (l.event === 'DONE' && devs.includes(` ${l.seat} `)) { inRound = false; seen = new Set(); }
  }
  return n + 1;
}

// "APPROVE <head>" or "CHANGES <head>": the lead's newest verdict and the commit it covers, or ''
export function leadVerdict(lines: readonly Line[], lead: string, task: string): string {
  let e = '', h = '';
  for (const l of lines) {
    if (l.intent || !dated(l) || l.seat !== lead || l.task !== task || (l.event !== 'APPROVE' && l.event !== 'CHANGES')) continue;
    e = l.event;
    h = arg(l, 'head');
  }
  return e === '' ? '' : `${e} ${h}`;
}

// "WITHDRAWN", "MERGE" or "FAIL": what ended the lead's newest APPROVE (its own withdrawal, the merge, or a FAIL of a tester); '' while it holds
export function approvalEnded(lines: readonly Line[], team: { readonly lead: string; readonly seats: readonly { readonly name: string; readonly role: string }[] }, task: string): string {
  let x = '', at = 0;
  for (const l of lines) {
    if (l.intent || !dated(l) || l.task !== task) continue;
    if (l.seat === team.lead && l.event === 'APPROVE') { const seen = arg(l, 'seen'); if (x !== 'FAIL' || seen === '' || at <= Number(seen)) x = ''; } // a FAIL that came while it was made still counts
    else if ((l.seat === team.lead && l.event === 'WITHDRAWN') || l.event === 'MERGE' || (l.event === 'FAIL' && team.seats.some((s) => s.name === l.seat && s.role === 'tester'))) { x = l.event; at = l.nr; }
  }
  return x;
}

// task_returned: it went back to its dev after the lead's newest approval: a SENT_BACK, or the FAIL of a candidate that names it and did not pass later
export function taskReturned(lines: readonly Line[], lead: string, task: string): boolean {
  let back = 0; const failed = new Map<string, number>();
  for (const l of lines) {
    if (l.intent || !dated(l)) continue;
    if (l.event === 'CANDIDATE_FAIL' && field(l, l.argStart) === `task=${task}`) failed.set(l.task, l.nr); else if (l.event === 'PASS') failed.delete(l.task);
    if (l.task === task && l.event === 'SENT_BACK') back = l.nr; else if (l.task === task && l.seat === lead && l.event === 'APPROVE') { const seen = arg(l, 'seen'); if (seen === '' || back <= Number(seen)) back = 0; for (const [c, nr] of failed) if (seen === '' || nr <= Number(seen)) failed.delete(c); }
  }
  return back > 0 || failed.size > 0;
}

// "<candidate> <line>": the newest failed candidate that names the task (SENT_BACK, or the tester's CANDIDATE_FAIL
// task=<task>), while no MERGE of the task came after it; '' when the task was never sent back
export function sentBackFrom(lines: readonly Line[], task: string, once = false): string { // once: a FAIL is over when its candidate passes
  const open = new Map<string, number>(), sent = new Map<string, number>();
  for (const l of lines) {
    if (l.intent || !dated(l)) continue;
    if (l.task === task && l.event === 'SENT_BACK') { const x = field(l, l.argStart).replace(/^from=/, ''); sent.set(x, l.nr); }
    else if (l.event === 'CANDIDATE_FAIL' && field(l, l.argStart) === `task=${task}`) open.set(l.task, l.nr);
    else if (l.task === task && l.event === 'MERGE') { open.clear(); sent.clear(); }
    else if (once && l.event === 'PASS') open.delete(l.task);
  }
  const [x, n] = [...open, ...sent].reduce((a, o) => (o[1] > a[1] ? o : a), ['', 0]);
  return x === '' ? '' : `${x} ${n}`;
}

// The newest reviewer verdict on the task after line <after> is APPROVE of exactly this commit
export function reviewerApproved(lines: readonly Line[], team: Team, task: string, commit: string, after: number): boolean {
  const revs = `${names(team, 'reviewer').map((s) => ` ${s}`).join('')} `;
  let f = false;
  for (const l of lines) {
    if (l.intent || l.nr <= after || !dated(l) || l.task !== task || (l.event !== 'APPROVE' && l.event !== 'CHANGES') || !revs.includes(` ${l.seat} `)) continue;
    f = false;
    if (l.event === 'APPROVE') for (let i = l.argStart; i <= l.fields.length; i++) if (field(l, i) === `head=${commit}`) f = true;
  }
  return f;
}

// The files that default_task_line and review_file look at (full paths, as TEAM_DIR names them)
export interface Reports {
  readonly exists: (path: string) => boolean; // [ -e <path> ]
  readonly isFile: (path: string) => boolean; // [ -f <path> ]
  readonly testOnce: boolean; // test_once on
  readonly reviews: ReadonlyMap<string, string>; // the regular files seats/<name>.review: <name> -> text
}

// The report of the seat's next review: no review is written over, and no file that another seat was given
// (two reviewers of one round). Loops for as long as every number is taken, as bash does.
export function reviewFile(teamDir: string, task: string, round: number, seat: string, files: Reports): string {
  for (let f = round; ; f++) {
    const p = `${teamDir}/reports/${task}-review-${f}.md`;
    if (files.exists(p)) continue;
    const want = `${task} ${p}`;
    let given = false;
    for (const [name, text] of files.reviews) {
      if (`${name}.review`.startsWith('.') || name === seat) continue; // the glob *.review skips a dot file; the seat's own file does not count
      if (records(text).includes(want)) given = true;
    }
    if (!given) return p;
  }
}

const upToSpace = (s: string): string => { const i = s.indexOf(' '); return i < 0 ? s : s.slice(0, i); };

// The task line a dispatch types when the lead gives no text
export function defaultTaskLine(role: string, task: string, round: number, seat: string, lines: readonly Line[], teamDir: string, files: Reports): string {
  switch (role) {
    case 'dev': {
      let sb = '', passed = '';
      const verdict = new Map<string, string>();
      for (const l of lines) if (!l.intent && dated(l)) {
        if (/^(PASS|FAIL)$/.test(l.event)) verdict.set(l.task, l.event);
        if (l.task === task && /^(SENT_BACK|APPROVE|CHANGES|PASS|FAIL|MERGE)$/.test(l.event)) { sb = l.raw; passed = files.testOnce && l.event === 'SENT_BACK' && verdict.get(arg(l, 'from')) === 'PASS' ? arg(l, 'from') : ''; }
      }
      if (passed !== '') return `${task} was sent back by the lead from ${passed}, which passed its test: ask the lead which row is wrong, fix it, update your report.`;
      // sent back from a candidate: the newest review is the APPROVE, so the line names the candidate and its step log
      if (sb.includes(` ${task} SENT_BACK from=`)) {
        const from = ' SENT_BACK from=';
        sb = sb.slice(sb.indexOf(from) + from.length);
        const rep = `${teamDir}/reports/${task}-test.md`, tested = files.testOnce && files.isFile(rep);
        const rows = tested ? ` Read also the rows that are not pass in ${rep}, if it is about ${upToSpace(sb)}.` : ''; // the step can have failed for the other task
        const li = sb.indexOf(' log=');
        if (li >= 0 && sb.indexOf(',/', li + 5) >= 0) {
          const s = `${upToSpace(sb)} ${sb.slice(li + 5)}`;
          return `${task} was sent back: its candidate ${upToSpace(s)} failed. Read the logs of the steps that failed, ${s.replaceAll(',/', ', /')}, fix what they show, update your report.${rows}`;
        }
        if (li >= 0) return `${task} was sent back: its candidate ${upToSpace(sb)} failed. Read the log of the step that failed, ${sb.slice(li + 5)}, fix what it shows, update your report.${rows}`;
        if (tested) return `${task} was sent back: its candidate ${upToSpace(sb)} failed. No failed step is on record: if ${rep} is about ${upToSpace(sb)}, read its rows that are not pass; else, or when each row passed, ask the lead what failed. Fix it, update your report.`;
        return `${task} was sent back: its candidate ${upToSpace(sb)} failed. No failed step is on record: ask the lead what failed, fix it, update your report.`;
      }
      if (round > 1 || files.isFile(`${teamDir}/reports/${task}-test.md`)) {
        return `${task} needs changes. Read the newest review in ${teamDir}/reports/${task}-review-*.md (and ${teamDir}/reports/${task}-test.md if it failed), fix every finding, update your report.`;
      }
      return `Task ${task} is yours. Read ${teamDir}/tasks/${task}.md and follow your role file.`;
    }
    case 'tester': return `Test task ${task}. Read ${teamDir}/tasks/${task}.md and follow your role file.`;
    case 'reviewer': return `Review task ${task}, round ${round}. Read ${teamDir}/tasks/${task}.md, follow your role file, and write your review to ${reviewFile(teamDir, task, round, seat, files)}.`;
    default: return `Task ${task}: read ${teamDir}/tasks/${task}.md.`;
  }
}

// team.conf's seat_skill for this role and case, '' for none. A skill that is typed needs no Skill tool.
export function seatSkill(conf: Conf, role: string, task: string, lines: readonly Line[]): string {
  let fix = false, verdict = false; // fix: a FAIL or SENT_BACK that no DONE or PASS followed yet: a reviewer's verdict does not end it
  for (const l of lines) if (!l.intent && dated(l) && l.task === task) {
    if (/^(SENT_BACK|FAIL)$/.test(l.event)) fix = true; else if (/^(DONE|PASS|MERGE)$/.test(l.event)) fix = false;
    if (/^(SENT_BACK|APPROVE|CHANGES|PASS|FAIL|MERGE)$/.test(l.event)) verdict = true;
  }
  const when = role !== 'dev' ? 'task' : fix ? 'fix' : verdict ? '-' : 'task';
  return conf.skills.findLast((s) => s[0] === role && s[1] === when)?.[2] ?? '';
}

// The command that resets an agent's conversation, or '-'
export function clearCmd(kind: string): string {
  switch (kind) {
    case 'claude': return '/clear';
    // Codex 0.161: "/new" in a git checkout opens a menu; "/clear" starts a new conversation with no question
    case 'codex': return '/clear';
    case 'opencode': return '/new';
    default: return '-';
  }
}

// The --model / -m value in a seat's arguments, or ''. awk's records and fields: lines, then blanks and tabs.
export function seatModelArg(args: string): string {
  for (const rec of `${args}\n`.split('\n').slice(0, -1)) {
    const f = rec.split(/[ \t]+/).filter((x) => x !== '');
    for (let i = 0; i < f.length; i++) {
      if ((f[i] === '--model' || f[i] === '-m') && i < f.length - 1) return f[i + 1]!;
      if (f[i]!.startsWith('--model=')) return f[i]!.slice(8);
    }
  }
  return '';
}

// usage_tag: "u=<Claude 5h %>/<7d %> c=<Codex 5h %>/<7d %>", each only when known. claude, codex: what usage_claude
// and usage_codex print (one JSON value a line). jq keeps a number's text: it prints it as decNumber does.
class Num { readonly src: string; constructor(src: string) { this.src = src; } }

function decNumber(src: string): string {
  const m = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([-+]?[0-9]+))?$/.exec(src);
  if (!m) return src;
  const frac = m[3] ?? '';
  const c = `${m[2]}${frac}`.replace(/^0+(?=.)/, '');
  const e = Number(m[4] ?? 0) - frac.length;
  const adj = e + c.length - 1;
  let s: string;
  if (e <= 0 && adj >= -6) {
    const point = c.length + e;
    s = e === 0 ? c : point > 0 ? `${c.slice(0, point)}.${c.slice(point)}` : `0.${'0'.repeat(-point)}${c}`;
  } else s = `${c[0]}${c.length > 1 ? `.${c.slice(1)}` : ''}E${adj >= 0 ? '+' : '-'}${Math.abs(adj)}`;
  return `${m[1]}${s}`;
}

function compact(v: unknown): string {
  if (v instanceof Num) return decNumber(v.src);
  if (Array.isArray(v)) return `[${v.map(compact).join(',')}]`;
  if (v !== null && typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}:${compact(x)}`).join(',')}}`;
  return JSON.stringify(v);
}

// .pN // "?" | tostring | split(".")[0]
function percent(v: unknown): string {
  if (v === undefined || v === null || v === false) return '?';
  const s = v instanceof Num ? decNumber(v.src) : typeof v === 'string' ? v : compact(v);
  return s === '' ? 'null' : s.split('.')[0]!; // split of "" is [], and [][0] is null
}

function usageLines(name: string, text: string): string {
  const out: string[] = [];
  const keep = (_k: string, v: unknown, ctx?: { source?: string }): unknown => (typeof v === 'number' ? new Num(ctx?.source ?? String(v)) : v);
  for (const raw of text.split('\n')) {
    if (/^[ \t\r]*$/.test(raw)) continue;
    let v: unknown;
    try { v = JSON.parse(raw, keep); } catch { break; } // a parse error ends jq's input
    if (v !== null && (typeof v !== 'object' || Array.isArray(v) || v instanceof Num)) continue; // cannot be indexed: jq goes on
    const get = (k: string): unknown => (v !== null && Object.hasOwn(v as object, k) ? (v as Record<string, unknown>)[k] : null);
    out.push(`${name}=${percent(get('p5'))}/${percent(get('p7'))}`);
  }
  return out.join('\n');
}

export function usageTag(claude: string, codex: string): string {
  const cj = claude.replace(/\n+$/, ''), xj = codex.replace(/\n+$/, '');
  let out = '';
  if (cj !== '') out = usageLines('u', cj);
  if (xj !== '') out = `${out}${out === '' ? '' : ' '}${usageLines('c', xj)}`;
  return out;
}
