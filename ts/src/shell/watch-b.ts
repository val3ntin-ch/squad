// The watch's ticks for the owner's wait, the nightly run and the observer's passes (ticket 048d2), as src/watch.sh.
import { Effect } from 'effect';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { failedJobs, nightlyNames, nightlyOld, nightlyRun, numIn, readOwnerWait, reminderDue, waitDispatched } from '../core/watch-b.ts';
import { allToOs, toOs } from './bytes.ts';
import { notify } from './herdr.ts';
import { logEvent, readLines } from './ledger.ts';
import { leadLine } from './queue.ts';
import { nowS, sleep, type Team } from './seat.ts';

const bytes = (s: string): Buffer => Buffer.from(s, 'latin1');
const read = (f: string): string | undefined => { try { return readFileSync(bytes(f)).toString('latin1'); } catch { return undefined; } };
const setting = (t: Team, k: string, d: string): string => t.conf.settings.get(k) ?? d;
const log = (t: Team, seat: string, task: string, event: string, detail = ''): void => Effect.runSync(logEvent(t.teamDir, t.conf, seat, task, event, detail));

// put: a new file in one step (a reader never sees half of it)
function put(f: string, ...lines: string[]): void {
  const tmp = `${dirname(f)}/.tmp.${process.pid}.${basename(f)}`;
  writeFileSync(bytes(tmp), bytes(lines.map((l) => `${l}\n`).join('')));
  renameSync(bytes(tmp), bytes(f));
}

// v_notify: an answer other than "shown" goes to events.log
function vNotify(t: Team, title: string, body: string): void {
  const r = notify(title, body, setting(t, 'notify_os', 'on') === 'on');
  if (r !== 'shown') log(t, t.conf.lead, '-', 'NOTIFY_NOT_SHOWN', `${r}: ${title}`);
}

// fmt_hm: the local hour and minute of a time in seconds, '?' when it is no time
const fmtHm = (at: string): string => {
  if (!/^[0-9]+$/.test(at)) return '?';
  const d = new Date(Number(at) * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const repoName = (t: Team): string => basename(dirname(t.teamDir));

// owner_wait_tick: a new dispatch ends the wait; else the owner is reminded every owner_reminder_hours
export function ownerWaitTick(t: Team): void {
  const f = `${t.teamDir}/owner-wait`;
  const now = nowS();
  const text = read(f);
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
  vNotify(t, `squad: ${repoName(t)} still waits for you`, `${w.what} (since ${fmtHm(w.at)})`);
}

const onPath = (cmd: string): boolean => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', toOs(cmd)], { stdio: 'ignore' }).status === 0;

// gh_limited: gh in its own process group, in the repository, for at most SQUAD_GH_LIMIT s; its output, or undefined
function ghLimited(repo: string, gh: string, args: readonly string[]): string | undefined {
  const limit = Number(process.env.SQUAD_GH_LIMIT ?? '30');
  // run_in_group: perl makes the group (macOS has no setsid); without perl, no group
  const group = onPath('perl') ? ['perl', '-e', 'setpgrp(0, 0) or die "setpgrp: $!\\n"; exec { $ARGV[0] } @ARGV or die "squad heavy: cannot run $ARGV[0]: $!\\n"', '--'] : [];
  const argv = [...group, toOs(gh), ...allToOs(args)];
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd: toOs(repo), encoding: 'latin1', timeout: limit * 1000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error !== undefined || r.status !== 0) {
    if (group.length > 0 && r.pid) { try { process.kill(-r.pid, 'SIGKILL'); } catch { /* the group is gone */ } }
    return undefined;
  }
  return (r.stdout ?? '').replace(/\n+$/, '');
}

// cmd_nightly without its printed lines (the watch's call): one event, one line and one notification per run
function nightlyCheck(t: Team, gh: string): void {
  const wf = setting(t, 'nightly_workflow', '');
  const repo = dirname(t.teamDir);
  const list = ghLimited(repo, gh, ['run', 'list', '--workflow', wf, '--event', 'schedule', '--limit', '1', '--json', 'databaseId,headSha,conclusion,status,createdAt,url']);
  if (list === undefined) return;
  const r = nightlyRun(list);
  if (r === undefined || r.status !== 'completed') return;
  const res = r.concl === 'success' ? 'PASS' : 'FAIL';
  const jobs = res === 'FAIL' ? failedJobs(ghLimited(repo, gh, ['run', 'view', r.id, '--json', 'jobs']) ?? '') : [];
  const old = nightlyOld(r.ts, nowS());
  // the run's marker is made in one step: only the caller that made it logs and tells
  mkdirSync(bytes(`${t.teamDir}/observer/.nightly-runs`), { recursive: true });
  try { writeFileSync(bytes(`${t.teamDir}/observer/.nightly-runs/${r.id}`), '', { flag: 'wx' }); } catch { return; }
  const names = nightlyNames(jobs, r.url);
  log(t, t.conf.lead, '-', 'NIGHTLY', `${res} run=${r.id} workflow_commit=${r.sha} date=${r.at} url=${r.url}${names === '' ? '' : ` failed: ${names}`}`);
  if (res === 'PASS') return;
  leadLine(t, `[squad] The nightly run of ${r.at}${old} (${wf}) failed: ${names || 'see the run'}. Run: ${r.url}. Make a fix task for each failure (PROTOCOL, "The fast gate and the nightly full run"). (Notification: first finish what you were doing.)`);
  vNotify(t, 'squad: the nightly run failed', `${repoName(t)}, ${r.at}: ${names || 'see the run'}. ${r.url}`);
}

// nightly_tick: the same check, silent, once per SQUAD_NIGHTLY_POLL s
export function nightlyTick(t: Team): void {
  const f = `${t.teamDir}/observer/.nightly-asked`;
  const now = nowS();
  const gh = process.env.SQUAD_GH ?? 'gh';
  if (setting(t, 'nightly_workflow', '') === '' || !onPath(gh)) return;
  if (now - numIn(read(f)) < Number(process.env.SQUAD_NIGHTLY_POLL ?? '600')) return;
  mkdirSync(bytes(`${t.teamDir}/observer`), { recursive: true });
  put(f, String(now));
  try { nightlyCheck(t, gh); } catch { /* as bash: ( cmd_nightly ) || true */ }
}
