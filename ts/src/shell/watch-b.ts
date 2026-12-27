// The watch's ticks for the owner's wait, the nightly run and the observer's passes (ticket 048d2), as src/watch.sh.
import { putFile } from './files.ts';
import { Effect } from 'effect';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { clearCmd, seatModelArg } from '../core/guards.ts';
import { num, pastTime, seatState } from '../core/seat.ts';
import { failedJobs, largestLoss, nightlyNames, nightlyOld, nightlyRun, numIn, observeDue, observeMarks, observeWork, readOwnerWait, readyTasks, reminderDue, teamHasWork, waitDispatched } from '../core/watch-b.ts';
import { allToOs, toOs } from './bytes.ts';
import { vNotify } from './alert.ts';
import { heavyDir } from './busy.ts';
import { agentList } from './herdr.ts';
import { logEvent, readLines, transactSync } from './ledger.ts';
import { leadKeep, tellLead } from './queue.ts';
import { nowS, seatMayTypeIO, seatSend, sleep, waitReady, type Team } from './seat.ts';
import { sq } from './self.ts';

const bytes = (s: string): Buffer => Buffer.from(s, 'latin1');
const read = (f: string): string | undefined => { try { return readFileSync(bytes(f)).toString('latin1'); } catch { return undefined; } };
const isFile = (f: string): boolean => { try { return statSync(bytes(f)).isFile(); } catch { return false; } };
const isLink = (f: string): boolean => { try { return lstatSync(bytes(f)).isSymbolicLink(); } catch { return false; } };
const setting = (t: Team, k: string, d: string): string => t.conf.settings.get(k) ?? d;
const log = (t: Team, seat: string, task: string, event: string, detail = ''): void => Effect.runSync(logEvent(t.teamDir, t.conf, seat, task, event, detail));

// put: a new file in one step (a reader never sees half of it)
function put(f: string, ...lines: string[]): void {
  putFile(f, lines.map((l) => `${l}\n`).join(''));
}

// fmt_hm: the local hour and minute of a time in seconds, '?' when it is no time
const fmtHm = (at: number): string => {
  if (at === 0) return '?';
  const d = new Date(at * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const repoName = (t: Team): string => basename(dirname(t.teamDir));

// owner_wait_tick: a new dispatch ends the wait; else the owner is reminded every owner_reminder_hours
export function ownerWaitTick(t: Team): void {
  const f = `${t.teamDir}/owner-wait`;
  const now = nowS();
  const text = isFile(f) ? read(f) : undefined; // a read of a pipe never ends
  if (text === undefined) return;
  const w = readOwnerWait(text);
  if (w === undefined) return;
  if (waitDispatched(readLines(t.teamDir), w.nr)) {
    rmSync(bytes(f), { force: true }); rmSync(bytes(`${f}.reminded`), { force: true });
    log(t, t.conf.lead, '-', 'WAIT_OWNER_DONE', 'a new dispatch');
    return;
  }
  if (!reminderDue(w, numIn(read(`${f}.reminded`)), now, Number(setting(t, 'owner_reminder_hours', '4')))) return;
  if (process.env.SQUAD_TEST_REMIND_PAUSE) sleep(Number(process.env.SQUAD_TEST_REMIND_PAUSE)); // the smoke test ends the wait here
  // the reminder's time has its own file: writing the wait again would bring back a wait that --done just ended
  put(`${f}.reminded`, String(now));
  vNotify(t, `squad: ${repoName(t)} still waits for you`, `${w.what} (since ${fmtHm(pastTime(w.at, now))})`);
}

// ready_tick (ticket 061): approved work with no candidate in test: the lead is told after 10 minutes, then every 30, 3 times for one list
export function readyTick(t: Team): void {
  const f = `${t.teamDir}/observer/.ready`, now = nowS();
  if (!t.conf.seats.some((s) => s.role === 'tester') || isFile(`${t.teamDir}/owner-wait`)) return;
  const r = readyTasks(readLines(t.teamDir), t.conf.lead, t.conf.seats.filter((s) => s.role === 'dev').map((s) => s.name));
  if (r === '') { rmSync(bytes(f), { force: true }); return; }
  const at = Math.floor(new Date(r.slice(0, 19).replace(' ', 'T')).getTime() / 1000);
  if (Number.isNaN(at) || now - at < 600) return;
  if (existsSync(bytes(f)) && !statSync(bytes(f)).isFile()) return; // a read of a pipe never ends, and a folder cannot hold the count
  const [head = '', key = ''] = (lstatSync(bytes(f), { throwIfNoEntry: false })?.isSymbolicLink() ? '' : read(f) ?? '').split('\n');
  const row = /^([0-3]) (0|[1-9][0-9]{0,9})$/.exec(head);
  let [, told = 0, last = 0] = (row ?? []).map(Number);
  if (last > now) told = last = 0; // a time ahead (the clock was wrong) would keep the lead waiting
  const n = key === r ? told : 0; // another list counts from 0, but the 30 minutes hold
  if (n >= 3 || now - last < 1800) return;
  // stored before it is sent: without a count the lead would get the line at each look
  try { mkdirSync(bytes(`${t.teamDir}/observer`), { recursive: true }); put(f, `${n + 1} ${now}`, r); } catch { return; }
  // a line that was not typed (2) is not kept and not counted: the next look reads the list again. 1: herdr can have typed it, so it counts
  if (seatSend(t, 'message', t.conf.lead, `[squad] approved and in no candidate: ${r.slice(20)} (since ${fmtHm(at)}), and no candidate is in test. Build one: ${sq()} candidate CANDIDATE-<n> ${r.slice(20)}`) > 1) { if (row) put(f, head, key); else rmSync(bytes(f), { force: true }); }
}

const onPath = (cmd: string): boolean => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', toOs(cmd)], { stdio: 'ignore' }).status === 0;

// gh_limited: gh in its own process group, in the repository, for at most SQUAD_GH_LIMIT s. ok: its output; else the
// first line of its error, or "no answer in N s"
function ghLimited(repo: string, gh: string, args: readonly string[]): { ok: boolean; out: string } {
  const limit = Number(process.env.SQUAD_GH_LIMIT || '30');
  // run_in_group: perl makes the group (macOS has no setsid); without perl, no group
  const group = onPath('perl') ? ['perl', '-e', 'setpgrp(0, 0) or die "setpgrp: $!\\n"; exec { $ARGV[0] } @ARGV or die "squad heavy: cannot run $ARGV[0]: $!\\n"', '--'] : [];
  const argv = [...group, toOs(gh), ...allToOs(args)];
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd: toOs(repo), encoding: 'latin1', maxBuffer: Infinity, timeout: limit * 1000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error !== undefined || r.status !== 0) {
    if (group.length > 0 && r.pid) { try { process.kill(-r.pid, 'SIGKILL'); } catch { /* the group is gone */ } }
    const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    return { ok: false, out: timedOut ? `no answer in ${limit} s` : (r.stderr ?? '').split('\n')[0]! };
  }
  return { ok: true, out: (r.stdout ?? '').replace(/\n+$/, '') };
}

// cmd_nightly: the newest scheduled run of the team's nightly workflow. say: its printed lines (the watch prints none).
// A run is on record once: one event, one line for the lead and one notification
export function nightly(t: Team, say: (line: string) => void = () => {}): void {
  const wf = setting(t, 'nightly_workflow', '');
  const gh = process.env.SQUAD_GH || 'gh';
  const repo = dirname(t.teamDir);
  if (wf === '') { say(`squad nightly: no workflow is set. Name the workflow that runs the full suite at night: nightly_workflow <file name> in ${t.teamDir}/team.conf.`); return; }
  if (!onPath(gh)) { say("squad nightly: gh (the GitHub CLI) is not installed; the night's result is not read."); return; }
  const list = ghLimited(repo, gh, ['run', 'list', '--workflow', wf, '--event', 'schedule', '--limit', '1', '--json', 'databaseId,headSha,conclusion,status,createdAt,url']);
  if (!list.ok) {
    const hint = /[Aa]uth|401|403|[Ll]ogin/.test(list.out) ? ' (see: gh auth status)' : ''; // only for an error about authentication
    say(`squad nightly: gh could not list the runs of ${wf}${list.out ? `: ${list.out}` : ''}${hint}.`);
    return;
  }
  let arr = false; try { arr = Array.isArray(JSON.parse(list.out)); } catch { /* not JSON */ }
  if (!arr) { say("squad nightly: the answer of gh is not a list of runs; the night's result is not read."); return; }
  const r = nightlyRun(list.out);
  if (r === undefined) { say(`squad nightly: no scheduled run of ${wf} yet.`); return; }
  if (r.status !== 'completed') { say(`squad nightly: ${r.at}  ${r.status} (not ended yet)  ${r.url}`); return; }
  const res = r.concl === 'success' ? 'PASS' : 'FAIL';
  const view = res === 'FAIL' ? ghLimited(repo, gh, ['run', 'view', r.id, '--json', 'jobs']) : undefined;
  const jobs = view === undefined ? [] : failedJobs(view.out);
  const old = nightlyOld(r.ts, nowS());
  say(`squad nightly: ${r.at}${old}  ${res}  ${r.url}  (workflow commit ${r.sha.slice(0, 12)}: the default branch, not the tested commit)`);
  for (const j of jobs) say(`  failed: ${j}`);
  // one caller logs a run: its NIGHTLY line is decided in the team lock, after the lead's line is kept, so a kill at any
  // point loses neither (bash marks the run first: ticket 051). The marker ends the question for later looks.
  const mark = `${t.teamDir}/observer/.nightly-runs/${r.id}`;
  if (existsSync(bytes(mark))) return;
  const names = nightlyNames(jobs, r.url);
  const text = `[squad] The nightly run of ${r.at}${old} (${wf}) failed: ${names || 'see the run'}. Run: ${r.url}. Make a fix task for each failure (PROTOCOL, "The fast gate and the nightly full run"). (Notification: first finish what you were doing.)`;
  let kept = '';
  const first = transactSync(t.teamDir, t.conf, (l) => (l.some((x) => x.event === 'NIGHTLY' && x.raw.includes(` run=${r.id} `)) ? { ok: false, why: '', runs: false }
    : { ok: true, events: [{ seat: t.conf.lead, task: '-', event: 'NIGHTLY', detail: `${res} run=${r.id} workflow_commit=${r.sha} date=${r.at} url=${r.url}${names === '' ? '' : ` failed: ${names}`}` }] }),
  () => { if (res === 'FAIL') kept = leadKeep(t, text, true); });
  mkdirSync(bytes(dirname(mark)), { recursive: true });
  writeFileSync(bytes(mark), '');
  if (!first.ok || res === 'PASS') return;
  if (tellLead(t, text)) rmSync(bytes(kept), { force: true });
  else renameSync(bytes(kept), bytes(kept.replace(`/.claim.${process.pid}.`, '/')));
  vNotify(t, 'squad: the nightly run failed', `${repoName(t)}, ${r.at}: ${names || 'see the run'}. ${r.url}`);
}

// nightly_tick: the same check, silent, once per SQUAD_NIGHTLY_POLL s
export function nightlyTick(t: Team): void {
  const f = `${t.teamDir}/observer/.nightly-asked`;
  const now = nowS();
  const gh = process.env.SQUAD_GH || 'gh';
  if (setting(t, 'nightly_workflow', '') === '' || !onPath(gh)) return;
  if (now - pastTime(String(numIn(read(f))), now) < Number(process.env.SQUAD_NIGHTLY_POLL || '600')) return;
  mkdirSync(bytes(`${t.teamDir}/observer`), { recursive: true });
  put(f, String(now));
  try { nightly(t); } catch { /* as bash: ( cmd_nightly ) || true */ }
}

// $(cat <file> 2>/dev/null || echo <otherwise>)
const cat = (f: string, otherwise: string): string => { const s = read(f); return s === undefined ? otherwise : s.replace(/\n+$/, ''); };
const echo = (f: string, s: string | number): void => writeFileSync(bytes(f), bytes(`${s}\n`));

// observe_tick: squad starts each observer pass itself, while a task is open: the first pass, after new marks, and at
// least every observe_minutes when there is new work. A pass after a loss over 30 min runs on observer_deep_model.
export function observeTick(t: Team): void {
  const seat = t.conf.seats.find((s) => s.role === 'observer');
  if (seat === undefined) return;
  const name = seat.name;
  const dir = `${t.teamDir}/observer`;
  mkdirSync(bytes(dir), { recursive: true });
  const state = seatState(agentList(t.teamDir), name) ?? 'unknown';
  if (state !== 'idle' && state !== 'done') return;
  if (!seatMayTypeIO(t, 'message', name)) return; // nothing is typed into a seat that shows a dialog or its limit
  const now = nowS();
  const last = String(pastTime(String(numIn(read(`${dir}/.last-pass`))), now));
  const text = read(`${t.teamDir}/events.log`) ?? '';
  const lines = readLines(t.teamDir);
  const marks = observeMarks(text);
  const work = observeWork(lines);
  if (!teamHasWork(lines, isLink(`${heavyDir()}/lock`))) {
    if (last !== '0') { echo(`${dir}/.last-pass`, now); echo(`${dir}/.last-marks`, marks); echo(`${dir}/.last-work`, work); }
    return;
  }
  const minutes = Number(setting(t, 'observe_minutes', '20'));
  let due = observeDue({ last, prevMarks: cat(`${dir}/.last-marks`, '0'), lastWork: cat(`${dir}/.last-work`, '-') }, marks, work, now, minutes);
  if (due === '') return;
  const pass = numIn(read(`${dir}/.pass`)) + 1;
  const wait = Number(process.env.SQUAD_MODEL_WAIT || '2');
  // ticket 041: each pass starts with an empty conversation (what the observer knows is in its files); before a change of
  // model, which reads the whole conversation again
  const clear = clearCmd(seat.kind);
  if ((last !== '0' || pass > 1) && clear !== '-') { // also when the time of the last pass is not known
    if (seatSend(t, 'command', name, clear) !== 0) return;
    sleep(wait); if (!waitReady(t, name, seat.kind, 10)) return;
  }
  // a team from before .last-line: from its last pass on
  const lastLine = read(`${dir}/.last-line`);
  // the last pass did not finish (no line in passes.log): its lines again. .last-line: the lines at the last pass, and those before its first
  const began = /^[ \t]*[^ \t\n]+[ \t]+([0-9]+)(?:[ \t]|\n|$)/.exec(lastLine ?? '')?.[1];
  const finished = (read(`${dir}/passes.log`) ?? '').split('\n').some((l) => Number(/pass[ #*_:]*([0-9]+)/i.exec(l)?.[1] ?? NaN) === pass - 1); // the first "pass <number>" of a line: another pass can be named after it
  const from = (began !== undefined && !finished ? num(began) : lastLine !== undefined ? numIn(lastLine) : lines.reduce((n, l) => (l.event === 'OBSERVE' ? l.nr : n), 0)) + 1;
  const deepModel = setting(t, 'observer_deep_model', '');
  if (existsSync(bytes(`${dir}/.deep`))) { // back to the seat's own model after a deep pass
    seatSend(t, 'command', name, `/model ${seatModelArg(seat.args)}`);
    rmSync(bytes(`${dir}/.deep`), { force: true }); sleep(wait);
  } else {
    const loss = largestLoss(read(`${dir}/NOW.md`) ?? '');
    const keys = (read(`${dir}/.deep-keys`) ?? '').split('\n');
    if (deepModel !== '' && seatModelArg(seat.args) !== '' && Number(loss.minutes || '0') > 30 && cat(`${dir}/.deep-for`, '') !== String(pass - 1)
        && (loss.key === '' || !keys.includes(loss.key))) { // one deep pass per loss
      if (loss.key !== '') appendFileSync(bytes(`${dir}/.deep-keys`), bytes(`${loss.key}\n`));
      seatSend(t, 'command', name, `/model ${deepModel}`);
      writeFileSync(bytes(`${dir}/.deep`), ''); echo(`${dir}/.deep-for`, pass - 1); sleep(wait);
      due = `deep pass: pass ${pass - 1} found a loss of ${loss.minutes} min; find its cause and the change that prevents it`;
    }
  }
  if (seatSend(t, 'message', name, `Observer pass ${pass} (${due}). First read your NOW.md, SUGGESTIONS.md and the end of passes.log, if they are there: your conversation is new. Follow 'A pass' in your role file. events.log is new from line ${from}.`) !== 0) return;
  echo(`${dir}/.last-line`, `${text.replace(/\n$/, '').split('\n').length} ${from - 1}`);
  echo(`${dir}/.pass`, pass); echo(`${dir}/.last-pass`, now); echo(`${dir}/.last-marks`, marks); echo(`${dir}/.last-work`, work);
  log(t, name, '-', 'OBSERVE', `pass=${pass} ${due}`);
}
