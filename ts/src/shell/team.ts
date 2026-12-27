// A team's life in herdr (bash's up, brief, down, clean, timed): worktrees, the workspace and its layout, the seats'
// starts and briefs; down closes the workspace, clean removes the worktrees.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, rmSync, rmdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Conf, Seat } from '../core/conf.ts';
import { loadsRole, seatCwd } from '../core/start.ts';
import { Die } from './die.ts';
import { allToOs, toOs, envL } from './bytes.ts';
import { cannotRun, spawnCommand } from './proc.ts';
import { init, markNew, updateConfIO, writeRoster } from './init.ts';
import { transactSync } from './ledger.ts';
import { mutex } from './mutex.ts';
import { exec } from './passthrough.ts';
import { codexNote } from './machine.ts';
import { renderTeamFiles } from './render.ts';
import { SEAT_NOW, seatSend, type Team } from './seat.ts';
import { roleFile, seatOptions, restartNote } from './seats.ts';
import { paths, startSeat, type Paths } from './start.ts';
import { selfPath } from './self.ts';
import { newTab, Out, observePane, observerTab, planTab, split } from './up.ts';
import { linkHeld } from './busy.ts';
import { socketCall } from './watch-a.ts';
import { parseConf } from '../core/conf.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const cat = (f: string): string | undefined => { try { return readFileSync(B(f)).toString('latin1'); } catch { return undefined; } };
const isDir = (f: string): boolean => { try { return statSync(B(f)).isDirectory(); } catch { return false; } };
const isFile = (f: string): boolean => { try { return statSync(B(f)).isFile(); } catch { return false; } };
const json = (s: string): unknown => { try { return JSON.parse(s.split('\n').find((l) => l.trim() !== '') ?? ''); } catch { return undefined; } };
const at = (v: unknown, ...ks: string[]): unknown => ks.reduce<unknown>((o, k) => (o !== null && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), v);
const list = (v: unknown, ...ks: string[]): unknown[] => { const x = at(v, ...ks); return Array.isArray(x) ? x : []; };
const str = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const fail = (o: Out, message: string): Die => new Die({ message, code: 1, out: o.text });
const has = (cmd: string): boolean => spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;
const git = (repo: string, args: string[]): { ok: boolean; err: string } => {
  const r = spawnSync('git', allToOs(['-C', repo, ...args]), { encoding: 'latin1', stdio: ['ignore', 'ignore', 'pipe'] });
  return { ok: r.status === 0, err: r.stderr ?? '' };
};

export function requireHerdr(o: Out): void {
  if (!has('herdr')) throw fail(o, 'herdr is required but not installed. See https://herdr.dev');
  if (!has('jq')) throw fail(o, 'jq is required but not installed. (brew install jq / apt install jq)');
  if (process.env.HERDR_ENV !== '1') throw fail(o, "run this from a pane inside herdr (start 'herdr' in the repository first).");
}

const label = (repo: string): string => `${basename(repo)} team`;
const plain = (args: string[]): { ok: boolean; out: string; err: string } => { // bash's plain herdr (its socket from the environment)
  const r = spawnSync('herdr', allToOs(args), { encoding: 'latin1', maxBuffer: Infinity, stdio: ['ignore', 'pipe', 'pipe'] });
  return { ok: r.status === 0, out: r.stdout ?? '', err: r.stderr ?? '' };
};

// squad down: close the team's workspace; worktrees, branches and .team stay
export function down(o: Out, t: Pick<Team, 'teamDir'>, repo: string): void {
  const ws = str(at(list(json(plain(['workspace', 'list']).out), 'result', 'workspaces').find((w) => at(w, 'label') === label(repo)), 'workspace_id'));
  try { socketCall(t, 'agent.view.clear', { source: 'squad:view' }); } catch { /* as bash: || true */ }
  rmSync(B(`${t.teamDir}/observer/.ui`), { recursive: true, force: true });
  const d = `${envL('HOME')}/.config/squad/teams`; // the tab bar line stops counting this team
  let ns: string[] = []; try { ns = readdirSync(B(d), { encoding: 'buffer' }).map((b) => b.toString('latin1')).filter((n) => !n.startsWith('.')).sort(); } catch { /* none */ }
  for (const n of ns) if (isFile(`${d}/${n}`) && (cat(`${d}/${n}`) ?? '').replace(/\n+$/, '') === t.teamDir) rmSync(B(`${d}/${n}`), { force: true });
  if (ws === '') { o.say('No team workspace is open.'); return; }
  if (!plain(['workspace', 'close', ws]).ok) throw fail(o, `herdr could not close workspace ${ws}.`);
  for (const n of readdirSafe(`${t.teamDir}/.briefed`)) rmSync(B(`${t.teamDir}/.briefed/${n}`), { force: true });
  o.say(`Team stopped (workspace ${ws} closed). Worktrees and branches are kept; 'squad clean' removes the worktrees.`);
}
const readdirSafe = (d: string): string[] => { try { return readdirSync(B(d), { encoding: 'buffer' }).map((b) => b.toString('latin1')).filter((n) => !n.startsWith('.')).sort(); } catch { return []; } };

// squad clean: remove the team's worktrees (git refuses one with uncommitted changes); exit 1 when one is kept
export function clean(o: Out, repo: string, teamDir: string): number {
  const wt = `${repo}-team`;
  if (!isDir(wt)) { o.say('No team worktrees to remove.'); return 0; }
  for (const n of readdirSafe(`${wt}/.runs`)) { // the dev snapshots first: nothing but committed code
    if (isDir(`${wt}/.runs/${n}`) && git(repo, ['worktree', 'remove', '--force', `${wt}/.runs/${n}`]).ok) o.say(`  removed snapshot .runs/${n}`);
  }
  try { rmdirSync(B(`${wt}/.runs`)); } catch { /* not empty, or none */ }
  let kept = 0;
  for (const n of readdirSafe(wt)) {
    if (!isDir(`${wt}/${n}`)) continue;
    if (git(repo, ['worktree', 'remove', `${wt}/${n}`]).ok) o.say(`  removed ${n}`);
    else { o.say(`  kept    ${n} (has uncommitted changes, or is not a worktree)`); kept = 1; }
  }
  try { rmdirSync(B(wt)); } catch { /* not empty */ }
  const base = (cat(`${teamDir}/team.conf`) ?? '').split('\n').map((l) => /^base  *(.*)$/.exec(l)?.[1]).find((x) => x !== undefined) ?? '';
  o.say(`Branches were not deleted. Your work is on '${base}' and the task/* branches.`);
  return kept;
}

// squad timed <seconds> -- <command...>: run it in its own process group, stop the group after the seconds
export async function timed(args: readonly string[]): Promise<number> {
  const secs = args[0] ?? '';
  const usage = (): number => { process.stderr.write('squad: usage: squad timed <seconds> -- <command...>\n'); return 1; };
  if (!/^[1-9][0-9]{0,4}$/.test(secs)) return usage();
  let cmd = args.slice(1);
  if (cmd[0] === '--') cmd = cmd.slice(1);
  if (cmd.length === 0) return usage();
  if (!has('perl')) { process.stderr.write('squad: squad timed needs perl (it gives the command its own process group, so all of it can be stopped).\n'); return 1; }
  const c = spawnCommand(cmd, { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
  let stopped = false;
  const kill = (sig: NodeJS.Signals): void => { try { process.kill(-c.pid!, sig); } catch { try { c.kill(sig); } catch { /* gone */ } } };
  const groupAlive = (): boolean => { try { process.kill(-c.pid!, 0); return true; } catch { return false; } };
  const stopGroup = async (): Promise<void> => { // TERM, a grace, then KILL: a child that ignored TERM ends too
    kill('SIGTERM');
    for (let k = 0; groupAlive() && k < Number(process.env.SQUAD_STOP_GRACE || 10); k++) await new Promise((r) => setTimeout(r, 1000));
    if (groupAlive()) kill('SIGKILL');
  };
  const t1 = setTimeout(() => { stopped = true; kill('SIGTERM'); }, Number(secs) * 1000);
  const t2 = setTimeout(() => kill('SIGKILL'), Number(secs) * 1000 + 5000);
  let signalled = false; // bash: trap 'exit 130' INT TERM HUP, and its EXIT trap stops the group
  const onSignal = (): void => { signalled = true; clearTimeout(t1); clearTimeout(t2); void stopGroup(); };
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(s, onSignal);
  const rc = await new Promise<number>((res) => {
    c.on('error', (e: NodeJS.ErrnoException) => { const f = cannotRun(cmd[0]!, e); process.stderr.write(B(f.line)); res(f.code); });
    c.on('exit', (code, sig) => res(code ?? 128 + (sig ? ({ SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 } as Record<string, number>)[sig] ?? 0 : 0)));
  });
  if (groupAlive()) await stopGroup(); // the deadline still counts while the command's children end
  clearTimeout(t1); clearTimeout(t2);
  if (signalled) return 130;
  if (stopped) { process.stdout.write(`squad timed: stopped after ${secs} s\n`); return 124; }
  return rc;
}

const markBriefed = (teamDir: string, n: string): void => { mkdirSync(B(`${teamDir}/.briefed`), { recursive: true }); writeFileSync(B(`${teamDir}/.briefed/${n}`), ''); };
const SPEC_OK = (teamDir: string): boolean => (cat(`${teamDir}/SPEC.md`) ?? '').split('\n').some((l) => /^Status: *APPROVED/.test(l));
const why = (): string => SEAT_NOW;

// brief [seats]: none: every seat; the lead goes last and is not waited on. 1: a seat was not briefed
export function brief(o: Out, t: Team, want: readonly string[], resumed: readonly string[], wtRoot: string): number {
  const td = t.teamDir, lead = t.conf.lead;
  const wanted = (n: string): boolean => want.length === 0 || want.includes(n);
  let failed = 0;
  for (const s of t.conf.seats) {
    if (s.role === 'lead' || !wanted(s.name)) continue;
    if (loadsRole(s.kind)) { markBriefed(td, s.name); continue; } // its role is its system prompt: nothing to type
    if (seatSend(t, 'message', s.name, `You are '${s.name}' on an agent team. Read ${td}/PROTOCOL.md and ${roleFile(td, s.role)} now. Do not start any work yet. Reply with the single word READY.`, ['--wait', '--timeout', '180000']) === 0) {
      o.say(`  briefed ${s.name}`); markBriefed(td, s.name);
    } else { o.say(`  could not brief ${s.name} (${why()}; see the error above; open its pane and check it)`); failed = 1; }
  }
  if (!wanted(lead)) return failed;
  const ls = t.conf.seats.find((s) => s.name === lead)!;
  let msg = SPEC_OK(td)
    ? `You are the lead of an agent team that is resuming after a restart; nobody remembers earlier work, it is all in files. Read ${td}/PROTOCOL.md, ${td}/ROSTER.md and ${roleFile(td, 'lead')}, then follow "After a restart" in the role file (${td}/SPEC.md is already approved). Tell me in a few lines where things stand and what you will do next, then continue Phase 3 from the current state: never redo merged tasks, and check git for work on task branches that TASKS.md does not show yet.`
    : `You are the lead of an agent team. Read ${td}/PROTOCOL.md, ${td}/ROSTER.md and ${roleFile(td, 'lead')} now, then begin Phase 1: read ${td}/GOAL.md (ask me for the goal only if it is empty), write the spec and continue without waiting for me.`;
  if (loadsRole(ls.kind)) {
    msg = SPEC_OK(td) ? 'Resume after a restart: follow "After a restart" in your role file (SPEC.md is approved), tell me where things stand, then continue from the current state.'
      : 'Start: read GOAL.md (ask me for the goal only if it is empty), write the spec, then run the team until everything is green.';
  }
  if (resumed.includes(lead)) msg = restartNote(td, wtRoot, true);
  rmSync(B(`${td}/observer/.lead-clear`), { force: true }); // this start replaces a clear that a stopped watch left
  if (seatSend(t, 'message', lead, msg) === 0) { o.say(`  briefed ${lead}`); markBriefed(td, lead); }
  else { o.say(`  could not brief ${lead} (${why()}; open its pane and check it)`); failed = 1; }
  return failed;
}

// session_socket: the socket of this team's herdr session (it may not run yet)
function sessionSocket(name: string): string {
  const found: string[] = [];
  const walk = (v: unknown): void => {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      if (o.name === name) { const s = [o.socket, o.socket_path].find((x) => x !== undefined && x !== null && x !== false); if (s !== undefined) found.push(str(s)); }
    }
    if (v !== null && typeof v === 'object') for (const x of Object.values(v as object)) walk(x);
  };
  walk(json(plain(['session', 'list', '--json']).out));
  return found[0] || `${envL('HERDR_CONFIG_DIR') || `${envL('XDG_CONFIG_HOME') || `${envL('HOME')}/.config`}/herdr`}/sessions/${name}/herdr.sock`;
}
export const sessionName = (conf: Conf, repo: string): string => conf.settings.get('session') || basename(repo).replace(/[^A-Za-z0-9._\n-]/g, '-');

function upLock(o: Out, teamDir: string, repo: string): void {
  const f = `${teamDir}/up.lock`;
  mkdirSync(B(teamDir), { recursive: true });
  for (;;) {
    try { symlinkSync(String(process.pid), B(f)); break; } catch { /* taken */ }
    let pid = ''; try { pid = readlinkSync(B(f), 'latin1'); } catch { /* gone */ }
    if (linkHeld(f)) throw fail(o, `another 'squad up' for this team is running (pid ${pid}; started from outside herdr, it logs to .team/up.log). Wait for it to finish; the team appears in herdr's workspace '${label(repo)}'.`);
    const m = mutex(`${teamDir}/.up.clean`); if (m !== '') throw fail(o, m);
    try { let now = ''; try { now = readlinkSync(B(f), 'latin1'); } catch { /* gone */ } if (now === pid) rmSync(B(f), { force: true }); } finally { rmSync(B(`${teamDir}/.up.clean`), { force: true }); }
  }
  process.on('exit', () => { try { if (readlinkSync(B(f), 'latin1') === String(process.pid)) rmSync(B(f), { force: true }); } catch { /* gone */ } });
}

const setupMark = (teamDir: string, dir: string): string => `${teamDir}/.setup/${basename(dir)}`; // there until the setup has ended well: the next `up` runs it again
function setupWorktree(o: Out, conf: Conf, p: Paths, dir: string): void {
  const { repo, teamDir, wtRoot } = p;
  const cmd = conf.settings.get('setup') ?? '';
  if (cmd === '') return;
  const m = setupMark(teamDir, dir);
  mkdirSync(B(dirname(m)), { recursive: true }); writeFileSync(B(m), '');
  o.say(`  running setup in ${dir.startsWith(`${wtRoot}/`) ? dir.slice(wtRoot.length + 1) : dir}`);
  process.stdout.write(B(o.text)); o.text = ''; // the setup's own output comes after this line
  // bash evals it in squad's own shell: pipefail, nounset and squad's folders apply, and its children do not get them
  const run = 'set -uo pipefail; REPO=$1 TEAM_DIR=$2 WT_ROOT=$3 GIT_COMMON=$4 TEAM_BASE=$5; eval "$6"';
  const args = [repo, teamDir, wtRoot, p.gitCommon, conf.settings.get('base') || 'team/integration', cmd];
  if (spawnSync('bash', allToOs(['-c', run, 'squad', ...args]), { cwd: toOs(dir), stdio: 'inherit' }).status !== 0) throw fail(o, `the setup command failed in ${dir}: squad up runs it again`);
  rmSync(B(m), { force: true });
}

const ratio = (r: number): string => (1 / r).toFixed(3);
function layRow(t: Team, o: Out, p: Paths, panes: Map<string, string>, first: string, dir: string, seats: Seat[]): void {
  let pane = first;
  seats.forEach((s, k) => {
    if (k === 0) panes.set(s.name, pane);
    else { pane = split(t, o, pane, dir, seatCwd(s, p.wtRoot), ratio(seats.length - k + 1)); panes.set(s.name, pane); } // keep 1/(remaining) for what is there
  });
}
function reportTab(t: Team, o: Out, p: Paths, ws: string, self: readonly string[]): void {
  const pane = newTab(t, o, ws, 'report', `${p.wtRoot}/integration`);
  plain(['pane', 'rename', pane, 'report']);
  if (!plain(['pane', 'run', pane, `${selfPath(self)} report --live`]).ok) throw new Die({ message: '', code: 1, out: o.text });
}

function watchStrip(t: Team, o: Out, p: Paths, above: string, ratio: string, self: readonly string[]): void {
  const strip = split(t, o, above, 'down', `${p.wtRoot}/integration`, ratio);
  if (!plain(['pane', 'rename', strip, 'watch']).ok) process.stderr.write("  herdr refused the name of the watch pane: close that pane before the next 'squad up', which adds one\n"); // it runs all the same: no watch, no alerts
  if (!plain(['pane', 'run', strip, `${selfPath(self)} watch`]).ok) throw new Die({ message: '', code: 1, out: o.text });
}

function makeLayout(t: Team, o: Out, p: Paths, ws: string, tab: string, root: string, panes: Map<string, string>, self: readonly string[]): void {
  const seats = t.conf.seats;
  const devs = seats.filter((s) => s.role === 'dev'), others = seats.filter((s) => s.role === 'reviewer' || s.role === 'tester');
  const obs = [...seats].reverse().find((s) => s.role === 'observer'), plnr = [...seats].reverse().find((s) => s.role === 'planner'), crt = [...seats].reverse().find((s) => s.role === 'critic');
  const area = at(json(plain(['pane', 'layout', '--pane', root]).out), 'result', 'layout', 'area');
  const width = str(at(area, 'width')), height0 = str(at(area, 'height'));
  const w = Number(width) || 0;
  let mode = process.env.SQUAD_LAYOUT ?? '';
  if (mode === '') mode = w >= 220 ? 'mission' : w > 0 && w < 120 ? 'focus' : 'talk'; // no client attached yet: width 0
  plain(['tab', 'rename', tab, 'team']);
  const height = /^[0-9]+$/.test(height0) && Number(height0) > 0 ? Number(height0) : 40;
  const r = Math.min(0.95, Math.max(0.75, 1 - 6 / height));
  watchStrip(t, o, p, root, r.toFixed(3), self);
  panes.set(t.conf.lead, root);
  const leadSeat = seats.find((s) => s.name === t.conf.lead)!;
  if (mode === 'mission') {
    const q = split(t, o, root, 'right', seatCwd(devs[0] ?? leadSeat, p.wtRoot), '0.4');
    if (devs.length > 0) layRow(t, o, p, panes, q, 'right', devs);
    if (others.length > 0) {
      const q2 = split(t, o, panes.get((devs.at(-1) ?? leadSeat).name)!, 'right', seatCwd(others[0]!, p.wtRoot), '0.5');
      layRow(t, o, p, panes, q2, 'down', others);
    }
  } else if (mode === 'focus') {
    if (devs.length > 0) layRow(t, o, p, panes, newTab(t, o, ws, 'devs', seatCwd(devs[0]!, p.wtRoot)), 'down', devs);
    if (others.length > 0) layRow(t, o, p, panes, newTab(t, o, ws, 'review', seatCwd(others[0]!, p.wtRoot)), 'down', others);
  } else {
    mode = 'talk';
    if (devs.length > 0) layRow(t, o, p, panes, split(t, o, root, 'right', seatCwd(devs[0]!, p.wtRoot), '0.6'), 'down', devs);
    if (others.length > 0) layRow(t, o, p, panes, newTab(t, o, ws, 'review', seatCwd(others[0]!, p.wtRoot)), 'right', others);
  }
  if (has('lazygit')) {
    const q = newTab(t, o, ws, 'changes', `${p.wtRoot}/integration`);
    plain(['pane', 'rename', q, 'changes']);
    if (!plain(['pane', 'run', q, 'lazygit']).ok) throw new Die({ message: '', code: 1, out: o.text });
  }
  if (plnr) {
    panes.set(plnr.name, planTab(t, o, p, ws, plnr));
    if (crt) panes.set(crt.name, split(t, o, panes.get(plnr.name)!, 'right', `${p.wtRoot}/integration`, '0.5')); // the critic beside the planner
  }
  if (obs) panes.set(obs.name, observerTab(t, o, p, ws, obs, self));
  reportTab(t, o, p, ws, self);
  for (const s of seats) { const q = panes.get(s.name); if (q) plain(['pane', 'rename', q, s.name]); } // a seat held back is found by its label
  o.say(`  layout: ${mode} (${width || '?'} columns; SQUAD_LAYOUT=talk|mission|focus to choose)`);
}

// revive_helpers: after a herdr restart a helper pane holds only its shell: run its program again
function reviveHelpers(t: Team, o: Out, panesJson: string, self: readonly string[]): void {
  for (const l of ['watch', 'observe', 'report', 'changes']) {
    if (t.conf.seats.some((s) => s.name === l)) continue; // a seat with that name is an agent's pane
    const pane = str(list(json(panesJson), 'result', 'panes').map((x) => (at(x, 'label') === l ? at(x, 'pane_id') : undefined)).find((x) => x !== undefined));
    if (pane === '') continue;
    const r = plain(['pane', 'process-info', '--pane', pane]);
    const fg = list(json(r.out), 'result', 'process_info', 'foreground_processes').map((x) => str(at(x, 'cmdline')));
    if (!(r.ok && fg.length > 0 && fg.every((c) => /^-?([^ ]*\/)?(zsh|bash|sh|fish)$/.test(c)))) continue;
    const c = l === 'watch' ? `${selfPath(self)} watch` : l === 'observe' ? `${selfPath(self)} watch --observe` : l === 'report' ? `${selfPath(self)} report --live` : has('lazygit') ? 'lazygit' : '';
    if (c === '') continue;
    if (plain(['pane', 'run', pane, c]).ok) o.say(`  restarted the ${l} pane`);
  }
}

// team_restored: herdr restored the team after its session stopped: the lead and another seat run, none has its squad options and none is at work
function teamRestored(t: Team, agents: string): boolean {
  if (list(json(agents), 'result', 'agents').some((a) => at(a, 'agent_status') === 'working')) return false;
  const names = new Set(list(json(agents), 'result', 'agents').map((a) => at(a, 'name')));
  const run = t.conf.seats.filter((s) => names.has(s.name) && loadsRole(s.kind));
  return run.length >= 2 && run.some((s) => s.role === 'lead') && run.every((s) => seatOptions(t, agents, s.name, s.kind) === 'no');
}

function bareSeat(t: Team, o: Out, agents: string, s: Seat): boolean {
  if (!(loadsRole(s.kind) && seatOptions(t, agents, s.name, s.kind) === 'no')) return false;
  o.say(`  ${s.name} runs without its squad options: herdr restored it. End its agent in its pane when its work is finished, then run 'squad up' again. To stop this for good: resume_agents_on_restore = false in herdr's config.toml ([session]).`);
  return true;
}

const load = (o: Out, teamDir: string): Conf => { const r = parseConf(cat(`${teamDir}/team.conf`) ?? ''); if (!r.ok) throw fail(o, r.message); return r.team; };

// squad up: start or resume the team in this repository's own herdr session
export function up(o: Out, repo: string, args: readonly string[], self: readonly string[], owner: () => string): number | Promise<number> {
  if (args[0] === '--fresh') { if (args.length > 1) process.env.SQUAD_FRESH_SEATS = ` ${args.slice(1).join(' ')} `; else process.env.SQUAD_FRESH = '1'; }
  const teamDir = `${repo}/.team`;
  o.live = true;
  markNew(o, teamDir, owner);
  if (process.env.HERDR_ENV === '1') upLock(o, teamDir, repo);
  if (isFile(`${teamDir}/team.conf`)) updateConfIO(o, teamDir, repo); else init(o, repo, [], self, () => 'squad-ts');
  let conf = load(o, teamDir);
  for (const s of (process.env.SQUAD_FRESH_SEATS ?? '').split(/\s+/).filter((x) => x !== '')) if (!conf.seats.some((x) => x.name === s)) throw fail(o, `squad up --fresh: '${s}' is not a seat of this team.`);
  if (!process.env.SQUAD_HEADLESS) codexNote(o, conf, self); // headless: the 'up' in the owner's terminal has said it
  if (process.env.HERDR_ENV !== '1') return upFromOutside(o, conf, repo, teamDir, self);
  requireHerdr(o);
  const here = envL('HERDR_SOCKET_PATH') ?? '';
  const name = sessionName(conf, repo);
  if (here !== '' && here !== sessionSocket(name) && (cat(`${teamDir}/herdr.sock`) ?? '').replace(/\n+$/, '') !== here) {
    throw fail(o, `this herdr session is not '${name}', the session of ${basename(repo)}. Each repository runs in its own session: run 'squad up' from a terminal outside herdr, or 'herdr session attach ${name}' and 'squad up' there. (To keep this session, add 'session <its name>' to .team/team.conf.)`);
  }
  const t: Team = { teamDir, conf };
  mkdirSync(B(`${teamDir}/reports`), { recursive: true });
  const err = renderTeamFiles(t, self);
  if (err !== '') { process.stderr.write(B(`${err}\n`)); throw new Die({ message: '', code: 1, out: o.text }); }
  writeFileSync(B(`${teamDir}/herdr.sock`), B(`${here}\n`));
  writeRoster(teamDir, conf);
  const p = paths(repo);
  if (!git(repo, ['rev-parse', '--verify', '-q', 'HEAD']).ok) throw fail(o, "the repository has no commits yet. Make a first commit, then run 'squad up'.");
  o.say(`Preparing worktrees under ${p.wtRoot}`);
  mkdirSync(B(p.wtRoot), { recursive: true });
  const base = conf.settings.get('base') || 'team/integration';
  const wtAdd = (a: string[], why: string): void => {
    process.stdout.write(B(o.text)); o.text = '';
    const r = spawnSync('git', allToOs(['-C', repo, 'worktree', 'add', ...a]), { stdio: ['ignore', 'ignore', 'inherit'] });
    if (r.status !== 0) throw fail(o, why);
  };
  if (!isDir(`${p.wtRoot}/integration`)) {
    if (git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${base}`]).ok) wtAdd([`${p.wtRoot}/integration`, base], 'git could not create the integration worktree (see the error above).');
    else wtAdd(['-b', base, `${p.wtRoot}/integration`, 'HEAD'], 'git could not create the integration worktree (see the error above).');
    setupWorktree(o, conf, p, `${p.wtRoot}/integration`);
  } else if (existsSync(B(setupMark(teamDir, 'integration')))) setupWorktree(o, conf, p, `${p.wtRoot}/integration`);
  for (const s of conf.seats) {
    if (s.role !== 'dev' && s.role !== 'tester') continue;
    if (isDir(`${p.wtRoot}/${s.name}`)) { if (existsSync(B(setupMark(teamDir, s.name)))) setupWorktree(o, conf, p, `${p.wtRoot}/${s.name}`); continue; }
    wtAdd(['--detach', `${p.wtRoot}/${s.name}`, base], `git could not create the worktree for ${s.name} (see the error above).`);
    setupWorktree(o, conf, p, `${p.wtRoot}/${s.name}`);
  }
  // apply_verify_switch: verify_hook off writes the file the owner's global Stop hook honours into every worktree
  const off = (conf.settings.get('verify_hook') ?? 'on') === 'off';
  for (const n of readdirSafe(p.wtRoot)) { if (!isDir(`${p.wtRoot}/${n}`)) continue; if (off) writeFileSync(B(`${p.wtRoot}/${n}/.agents-verify-off`), ''); else rmSync(B(`${p.wtRoot}/${n}/.agents-verify-off`), { force: true }); }
  if (off) { mkdirSync(B(`${p.gitCommon}/info`), { recursive: true }); if (!(cat(`${p.gitCommon}/info/exclude`) ?? '').split('\n').includes('.agents-verify-off')) appendFileSync(B(`${p.gitCommon}/info/exclude`), '.agents-verify-off\n'); }
  // herdr agent names are unique per herdr session, not per workspace
  const al = plain(['agent', 'list']); if (!al.ok) throw fail(o, "herdr did not answer 'agent list'.");
  const wl = plain(['workspace', 'list']); if (!wl.ok) throw fail(o, "herdr did not answer 'workspace list'.");
  let agents = al.out.replace(/\n+$/, '');
  let ws = str(at(list(json(wl.out), 'result', 'workspaces').find((w) => at(w, 'label') === label(repo)), 'workspace_id'));
  let A = list(json(agents), 'result', 'agents');
  for (const s of conf.seats) {
    const other = str(at(A.find((a) => at(a, 'name') === s.name && at(a, 'workspace_id') !== ws), 'pane_id'));
    const dash = Buffer.from('\u2014', 'utf8').toString('latin1');
    if (A.some((a) => at(a, 'name') === s.name && at(a, 'workspace_id') !== ws)) throw fail(o, `an agent named '${s.name}' already runs in another workspace of this herdr session (pane ${other}) ${dash} probably another project's team. Run this team in its own session: herdr --session ${basename(repo)}`);
  }
  if (ws !== '' && teamRestored(t, agents)) {
    if ((process.env.HERDR_PANE_ID ?? '').startsWith(`${ws}:`)) o.say("herdr restored the seats without their squad options. Run 'squad up' from a terminal outside herdr: it starts them all again."); // the close would end this command too
    else {
      o.say('herdr restored the seats without their squad options (its session had stopped): each one starts again in its conversation.');
      if (!plain(['workspace', 'close', ws]).ok) throw fail(o, `herdr could not close workspace ${ws}.`);
      ws = ''; agents = '{"result":{"agents":[]}}'; A = [];
    }
  }
  const panes = new Map<string, string>();
  if (ws === '') {
    o.say('Creating the team workspace');
    for (const n of readdirSafe(`${teamDir}/.briefed`)) rmSync(B(`${teamDir}/.briefed/${n}`), { force: true }); // new agents: nobody is briefed
    const c = plain(['workspace', 'create', '--cwd', `${p.wtRoot}/integration`, '--label', label(repo), '--focus']);
    if (!c.ok) throw fail(o, 'unexpected response from herdr while creating the workspace.');
    const root = at(json(c.out), 'result', 'root_pane', 'pane_id');
    if (root === undefined || root === null || root === false) throw fail(o, 'unexpected response from herdr while creating the workspace.');
    ws = str(at(json(c.out), 'result', 'workspace', 'workspace_id'));
    makeLayout(t, o, p, ws, str(at(json(c.out), 'result', 'tab', 'tab_id')), str(root), panes, self);
  } else { // resume: panes carry their seat name as label
    o.say(`Resuming the team workspace (${ws})`);
    const pl = plain(['pane', 'list', '--workspace', ws]); if (!pl.ok) throw fail(o, "herdr did not answer 'pane list'.");
    const P = list(json(pl.out), 'result', 'panes');
    const byLabel = (l: string): string => str(P.map((x) => (at(x, 'label') === l ? at(x, 'pane_id') : undefined)).find((x) => x !== undefined));
    for (const s of conf.seats) panes.set(s.name, byLabel(s.name));
    const obs = panes.get(conf.seats.find((s) => s.role === 'observer')?.name ?? '');
    if (obs && byLabel('observe') === '') { if (observePane(t, o, p, obs, self)) o.say('  added the observe pane'); } // without it no pass starts
    const pLead = panes.get(conf.lead) || str(at(P[0], 'pane_id'));
    for (const s of conf.seats) {
      if (panes.get(s.name)) continue;
      const plnr = conf.seats.find((x) => x.role === 'planner');
      if (s.role === 'observer') panes.set(s.name, observerTab(t, o, p, ws, s, self));
      else if (s.role === 'planner') panes.set(s.name, planTab(t, o, p, ws, s));
      else if (s.role === 'critic' && panes.get(plnr?.name ?? conf.seats[0]!.name)) panes.set(s.name, split(t, o, panes.get(plnr?.name ?? conf.seats[0]!.name)!, 'right', `${p.wtRoot}/integration`, '0.5'));
      else panes.set(s.name, split(t, o, pLead, 'down', seatCwd(s, p.wtRoot)));
      o.say(`  added a pane for ${s.name}`);
    }
    if (byLabel('report') === '') { reportTab(t, o, p, ws, self); o.say('  added the report tab'); }
    if (byLabel('watch') === '') { watchStrip(t, o, p, pLead, '0.850', self); o.say('  added the watch strip'); } // no watch: no alerts, no kept lines sent, no repair
    reviveHelpers(t, o, pl.out, self);
  }
  for (const n of readdirSafe(`${teamDir}/observer/.watchdog`).filter((x) => /^(restart-|defer-|held-restart-)/.test(x))) rmSync(B(`${teamDir}/observer/.watchdog/${n}`), { force: true }); // the owner ran squad up: the watch may restart again
  o.say('Starting agents');
  const started: string[] = [], resumed: string[] = [];
  let failed = false; let trust = ' ';
  for (const s of conf.seats) {
    const pane = panes.get(s.name) ?? '';
    const rs = `${teamDir}/seats/${s.name}.resumed`;
    if (A.some((a) => at(a, 'name') === s.name)) {
      if (bareSeat(t, o, agents, s)) continue;
      if (isFile(`${teamDir}/.briefed/${s.name}`)) o.say(`  ${s.name} already running`);
      else { o.say(`  ${s.name} already running, not briefed yet`); started.push(s.name); }
      if (isFile(rs)) resumed.push(s.name); // resumed by a run that stopped before the restart note was sent
      continue;
    }
    // an agent herdr detected in the seat's pane but never named (its start timed out on a dialog answered later)
    const det = str(at(A.find((a) => at(a, 'pane_id') === pane && (at(a, 'name') ?? null) === null), 'agent'));
    if (det !== '' && plain(['agent', 'rename', pane, s.name]).ok) {
      o.say(`  adopted the running ${det} in ${s.name}'s pane`);
      const j = json(agents) as { result?: { agents?: Record<string, unknown>[] } } | undefined;
      for (const a of j?.result?.agents ?? []) if (a.pane_id === pane) a.name = s.name;
      if (bareSeat(t, o, JSON.stringify(j), s)) continue;
      started.push(s.name);
      if (isFile(rs)) resumed.push(s.name);
      continue;
    }
    if (trust.includes(` ${s.kind} `)) { o.say(`  ${s.name} waits: answer ${s.kind}'s trust dialog once (above), it covers this seat too`); failed = true; continue; }
    const r = startSeat(t, p, s, pane, self);
    o.add(r.out); if (r.err) process.stderr.write(B(r.err));
    if (r.failed === 'stopped') throw new Die({ message: '', code: 1, out: o.text });
    if (r.failed === 1) { failed = true; if (r.trust) trust += `${s.kind} `; }
    else { started.push(s.name); if (r.resumed) resumed.push(s.name); }
  }
  if (failed) {
    o.say(''); o.say('Some agents need attention (see above). Answer them in their panes, then run'); o.say("'squad up' again: it keeps what runs and starts only what is missing.");
    return 1;
  }
  conf = t.conf;
  if (started.length > 0) {
    o.say('Briefing agents');
    if (brief(o, t, started, resumed, p.wtRoot) !== 0) throw fail(o, "some seats were not briefed. Fix them, then run 'squad brief'.");
  }
  if (resumed.length > 0) {
    transactSync(teamDir, conf, () => ({ ok: true, events: [{ seat: 'squad', task: '-', event: 'RESTART', detail: `resumed: ${resumed.join(' ')}` }] }));
    for (const n of resumed) { // the restart note: the observer, and a lead that brief did not reach in this run
      const s = conf.seats.find((x) => x.name === n); if (!s) continue;
      const rs = `${teamDir}/seats/${n}.resumed`;
      if (s.role === 'observer') { if (seatSend(t, 'message', n, `${restartNote(teamDir, p.wtRoot)} Write that as your next pass.`) === 0) rmSync(B(rs), { force: true }); }
      else if (s.role === 'lead') { if (started.includes(n)) rmSync(B(rs), { force: true }); else if (seatSend(t, 'message', n, restartNote(teamDir, p.wtRoot, true)) === 0) rmSync(B(rs), { force: true }); }
      else rmSync(B(rs), { force: true });
    }
  }
  o.say(''); o.say(`Team is up. The '${conf.lead}' pane reads .team/GOAL.md (or asks you for the goal once),`);
  o.say('writes the spec, runs the team and reviews every task. It calls you when'); o.say('.team/READY.md says everything is green.');
  return 0;
}

// up from a terminal outside herdr: the team starts inside its own herdr session, which then opens here
function upFromOutside(o: Out, conf: Conf, repo: string, teamDir: string, self: readonly string[]): number | Promise<number> {
  if (!has('herdr')) throw fail(o, 'herdr is required but not installed. See https://herdr.dev');
  if (!has('jq')) throw fail(o, 'jq is required but not installed. (brew install jq / apt install jq)');
  const name = sessionName(conf, repo), sock = sessionSocket(name);
  mkdirSync(B(teamDir), { recursive: true });
  const env = { ...process.env, HERDR_SOCKET_PATH: toOs(sock) };
  if (spawnSync('herdr', ['workspace', 'list'], { env, stdio: 'ignore' }).status === 0) {
    o.say(`herdr session '${name}' is running: bringing the team up in it.`);
    process.stdout.write(B(o.text)); o.text = '';
    if (spawnSync(toOs(self[0]!), [...allToOs(self.slice(1)), 'up'], { env: { ...env, HERDR_ENV: '1', SQUAD_HEADLESS: '1' }, stdio: 'inherit' }).status !== 0) {
      const w = spawnSync('herdr', ['workspace', 'list'], { env, encoding: 'latin1' });
      if (`${w.stdout}${w.stderr}`.includes('"server_not_running"')) return 1; // herdr stopped: said above
      o.say('(see the messages above; the session opens anyway)');
    }
  } else {
    o.say(`Starting herdr session '${name}'; the team starts in it (log: .team/up.log).`);
    const log = `${teamDir}/up.log`;
    const sh = `for _ in $(seq 1 60); do herdr workspace list >/dev/null 2>&1 && break; sleep 1; done; HERDR_ENV=1 SQUAD_HEADLESS=1 ${self.map((w) => `'${w.replace(/'/g, `'\\''`)}'`).join(' ')} up`;
    const fd = openSync(B(log), 'w'); // one descriptor for both, as bash's >log 2>&1: no line overwrites another
    spawn('sh', ['-c', toOs(sh)], { env, detached: true, stdio: ['ignore', fd, fd] }).unref();
  }
  if (process.env.SQUAD_NO_ATTACH === '1') return 0;
  delete process.env.SQUAD_FRESH; delete process.env.SQUAD_FRESH_SEATS; // of this start only: a pane of the session would hand them to every later start
  process.stdout.write(B(o.text)); o.text = '';
  return exec('herdr', ['session', 'attach', name]);
}
