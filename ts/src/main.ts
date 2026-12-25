// squad-ts: the commands of bin/squad as a typed program. The core decides; this shell reads files, runs git, prints.
// Every string here is bytes held as latin1, as bash and awk see them: arguments, git's output and the files come in
// unchanged, and go out unchanged (a log line that is not UTF-8 prints as it is in the log).
import { leadClearTick } from './shell/lead-clear.ts';
import { Effect } from 'effect';
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync, accessSync, constants, existsSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { parseLog } from './core/codec.ts';
import { parseConf } from './core/conf.ts';
import { check, taskState, type Team } from './core/project.ts';
import { diagram } from './core/table.ts';

import { Die, die } from './shell/die.ts';
import { dispatch } from './shell/dispatch.ts';
import { merge, repairMerges } from './shell/merge.ts';
import { queueWaiter } from './shell/queue.ts';
import { mine, owner } from './shell/runtime.ts';
import { intentsTick, leadLinesTick, noticesTick } from './shell/watch.ts';
import { watchOnce } from './shell/look.ts';
import { seatsTick } from './shell/seats.ts';
import { watch } from './shell/loop.ts';
import { Out, startSeatCmd } from './shell/up.ts';
import { config, init, newProject, presetFlag, presets, renderCmd, updateConfCmd, userConf, writeRoster } from './shell/init.ts';
import { brief, clean, down, requireHerdr, timed, up } from './shell/team.ts';
import { renderTeamFiles } from './shell/render.ts';
import { selfScript, squadHome } from './shell/self.ts';
import { ownerFilter } from './core/render.ts';
import { machineId } from './shell/mutex.ts';
import { doctor, permissions, toolLines, uiSetup } from './shell/machine.ts';
import type { Conf } from './core/conf.ts';

// a command that says as it goes and stops with a Die: its output, or the Die with what it said before
const io = (f: (o: Out) => void) => Effect.suspend(() => {
  const o = new Out();
  return Effect.try({
    try: () => { f(o); return o.text; },
    catch: (e) => { if (e instanceof Die) return e; const d = systemDie(e); return new Die({ message: d.message, code: d.code, out: o.text }); }, // a bug keeps its stack trace
  });
});
import { notifyRule, seen, waitOwner } from './shell/leadcmds.ts';
import { done, doneArgs } from './shell/done.ts';
import { candidate } from './shell/candidate.ts';
import { decisions, feedback } from './shell/records.ts';
import { queue } from './shell/queuecmd.ts';
import { consult, consultDetached, plan } from './shell/plan.ts';
import { heavyCmd } from './shell/heavy.ts';
import { gitCmd, herdrCmd } from './shell/passthrough.ts';
import { tokens } from './shell/tokens.ts';
import { report } from './shell/report.ts';
import { defectRefusal, herdrLine, status, statusline, usage } from './shell/read.ts';
import { helpText, VERSION } from './core/help.ts';
import { readLines, transactSync } from './shell/ledger.ts';
import { hookNeedsTeam, seatHook, sessionId, waitAlert } from './shell/hook.ts';
import { ownerAlert } from './shell/alert.ts';
import { agentList } from './shell/herdr.ts';
import { nightly, nightlyTick, observeTick, ownerWaitTick, readyTick } from './shell/watch-b.ts';
import { lostRequestsTick, uiSyncTick, watchdogTick } from './shell/watch-a.ts';
import { envL, toOs } from './shell/bytes.ts';

const USAGE = 'usage: squad state <task> | squad state --check [log] | squad state --diagram | squad state --seats';

const bytes = (s: string): Buffer => Buffer.from(s, 'latin1');
const read = (path: string): string => readFileSync(bytes(path)).toString('latin1');

const findRepo = Effect.gen(function* () {
  const probe = spawnSync('git', ['rev-parse', '--git-dir'], { encoding: 'latin1' });
  if (probe.error) return yield* die('git is required but not installed. ');
  if (probe.status !== 0) return yield* die("not inside a git repository. Use 'squad new <dir>' to start a project.");
  const list = spawnSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'latin1', maxBuffer: Infinity }).stdout ?? '';
  const first = list.split('\n')[0] ?? '';
  const repo = first.startsWith('worktree ') ? first.slice('worktree '.length) : '';
  if (repo === '') return yield* die('could not find the repository root.');
  return repo;
});

// the repository root as findRepo finds it, without git (a hook runs after every tool: two git calls are half its time).
// A worktree's .git file names its git folder, whose commondir names the main one; anything else: git itself
const L = (p: string): string => Buffer.from(p, 'utf8').toString('latin1'); // a path as git's latin1-held bytes
const hookRepo = Effect.suspend(() => {
  if (process.env.GIT_DIR !== undefined || process.env.GIT_WORK_TREE !== undefined) return findRepo;
  try {
    for (let d = process.cwd(); ; d = dirname(d)) {
      const g = `${d}/.git`;
      if (existsSync(g)) {
        if (statSync(g).isDirectory()) return existsSync(`${g}/HEAD`) ? Effect.succeed(L(d)) : findRepo;
        const m = /^gitdir: (.+)\n?$/.exec(readFileSync(g, 'utf8'));
        if (!m) return findRepo;
        const wt = resolve(d, m[1]!);
        const common = resolve(wt, readFileSync(`${wt}/commondir`, 'utf8').trim());
        return basename(common) === '.git' && existsSync(`${common}/HEAD`) ? Effect.succeed(L(dirname(common))) : findRepo;
      }
      if (d === dirname(d)) return findRepo;
    }
  } catch { return findRepo; }
});

const isFile = (p: string): boolean => { try { return statSync(bytes(p)).isFile(); } catch { return false; } };
const exists = (p: string): boolean => { try { statSync(bytes(p)); return true; } catch { return false; } };
const readable = (p: string): boolean => { try { accessSync(bytes(p), constants.R_OK); return true; } catch { return false; } };

const loadConf = (teamDir: string) => Effect.gen(function* () {
  const conf = `${teamDir}/team.conf`;
  if (!isFile(conf)) return yield* die(`${conf} not found. Run 'squad init' first.`);
  const r = parseConf(yield* Effect.try({ try: () => read(conf), catch: () => new Die({ message: `cannot read ${conf}.`, code: 1 }) }));
  if (!r.ok) return yield* die(r.message);
  return r.team;
});

// path null: standard input, read as fd 0 (on Linux it can be a socket, which /dev/stdin cannot open)
const readLog = (path: string | null, code: number) =>
  Effect.try({
    try: () => (path === null ? readFileSync(0).toString('latin1') : read(path)),
    catch: () => new Die({ message: `cannot read ${path ?? 'standard input'}.`, code }),
  });

// squad state --seats: each seat's state as the watch last saw it, and for how long
function seatList(teamDir: string, team: Team, now: number): { out: string; error: string } {
  let out = '';
  for (const { name } of team.seats) {
    let st = '', at = '';
    try {
      const first = read(`${teamDir}/seats/${name}.state`).split('\n')[0]!.replace(/^[ \t]+/, '');
      const m = /^([^ \t]*)[ \t]*(.*?)[ \t]*$/.exec(first)!;
      st = m[1]!; at = m[2]!;
    } catch { /* no state yet */ }
    let s: string;
    if (!/^[0-9]+$/.test(at)) { st = '-'; s = '-'; }
    else {
      // bash arithmetic: a leading 0 is octal, and 8 or 9 in it is an error that ends the command
      if (/^0[0-9]*[89]/.test(at)) return { out, error: `${at}: value too great for base (error token is "${at}")` };
      const d = now - (at.length > 1 && at.startsWith('0') ? parseInt(at, 8) : Number(at));
      s = d < 60 ? `${d} s` : d < 3600 ? `${Math.trunc(d / 60)} min` : `${Math.trunc(d / 3600)} h ${Math.trunc((d % 3600) / 60)} min`;
    }
    out += `${name.padEnd(16)} ${st.padEnd(9)} ${s}\n`;
  }
  return { out, error: '' };
}

const state = (args: readonly string[]) => Effect.gen(function* () {
  if (args.length < 1 || args.length > 2) return yield* die(USAGE);
  const teamDir = `${yield* findRepo}/.team`;
  const team = yield* loadConf(teamDir);
  const [a, b] = args as [string, string | undefined];
  if (a === '--check') {
    const path = b && b !== '' ? b : `${teamDir}/events.log`;
    // awk's operand: "-", or a variable assignment (name=value), reads standard input
    const stdin = path === '-' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(path);
    return check(parseLog(yield* readLog(stdin ? null : path, 2)), team);
  }
  if (a === '--diagram') return diagram();
  if (a === '--seats') {
    const r = seatList(teamDir, team, Math.floor(Date.now() / 1000));
    return r.error === '' ? r.out : yield* Effect.fail(new Die({ message: r.error, code: 1, out: r.out }));
  }
  if (args.length !== 1) return yield* die(USAGE);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(a)) return yield* die(`task id '${a}' must be letters, digits, '.', '_' or '-' (for example T-001).`);
  const log = `${teamDir}/events.log`;
  if (!exists(log)) return taskState([], team, a); // no event yet: the task is new
  if (!isFile(log) || !readable(log)) return yield* die(`cannot read ${log}.`);
  return taskState(parseLog(yield* readLog(log, 1)), team, a);
});

// how this program runs itself again (the queue's waiter, a queued delivery, a deferred contract)
const self = [L(process.execPath), selfScript()]; // as the shell holds text: toOs where it starts a process

const team = Effect.gen(function* () {
  const repo = yield* findRepo;
  const teamDir = `${repo}/.team`;
  const conf = yield* loadConf(teamDir);
  yield* mine(teamDir); // decision 3: before any file, lock, git or herdr call
  return { repo, t: { teamDir, conf } };
});

// a system error thrown inside a command (a file that cannot be written, the team lock held too long): one squad line, as
// bash's die; any other defect is a bug, and keeps its stack trace
function systemDie(d: unknown): Die {
  const e = d as NodeJS.ErrnoException & { errstr?: string };
  if (e instanceof Error && /database is locked/.test(e.message)) return new Die({ message: 'the team lock (.team/.lock.db) is held by another squad command for over 2 minutes: try again.', code: 1 });
  if (e instanceof Error && typeof e.code === 'string' && typeof e.syscall === 'string') return new Die({ message: `cannot ${e.syscall}${e.path === undefined ? '' : ` ${L(e.path)}`}: ${e.code}.`, code: 1 });
  if (e instanceof Error && e.code === 'ERR_SQLITE_ERROR') return new Die({ message: `cannot use the team lock (.team/.lock.db): ${e.message}.`, code: 1 });
  throw d;
}

const program = (argv: readonly string[]) => {
  const [cmd0, ...rest] = argv;
  const cmd = cmd0 || 'help'; // bash: ${1:-help}
  if (cmd === 'state') return state(rest);
  if (cmd === 'dispatch') return Effect.gen(function* () { const { repo, t } = yield* team; return yield* dispatch(t, repo, rest, self); });
  if (cmd === 'merge') return Effect.gen(function* () { const { repo, t } = yield* team; return yield* merge(t, repo, rest); });
  if (cmd === 'presets') return io((o) => presets(o));
  if (cmd === 'config') return io((o) => config(o, rest));
  if (cmd === 'new') return io((o) => newProject(o, rest, self, owner));
  // init: its options are checked before the repository, as bash does
  if (cmd === 'init') return Effect.gen(function* () { yield* io((o) => { presetFlag(o, rest); }); const repo = yield* findRepo; return yield* io((o) => init(o, repo, rest, self, () => owner(`${repo}/.team`))); });
  if (cmd === 'update-conf') return Effect.gen(function* () { const repo = yield* findRepo; if (existsSync(bytes(`${repo}/.team/team.conf`))) yield* mine(`${repo}/.team`); return yield* io((o) => updateConfCmd(o, repo)); });
  if (cmd === '_machine') return Effect.succeed(`${machineId()}\n`); // internal: tests
  if (cmd === '_owner-filter') return Effect.gen(function* () { // internal: tests
    const r = ownerFilter(readFileSync(0).toString('latin1'), rest[0] || 'visual');
    return r.error === undefined ? r.out : yield* Effect.fail(new Die({ message: r.error.replace(/^squad: /, ''), code: 1, out: r.out }));
  });
  if (cmd === '_render') return Effect.gen(function* () { const { t } = yield* team; return yield* io((o) => renderCmd(o, t.teamDir, t.conf, self)); });
  if (cmd === 'up') return Effect.gen(function* () {
    const repo = yield* findRepo;
    let end: number | Promise<number> = 0;
    const out = yield* io((o) => { end = up(o, repo, rest, self, () => owner(`${repo}/.team`)); });
    const rc = yield* Effect.promise(async () => end);
    return rc === 0 ? out : yield* Effect.fail(new Die({ message: '', code: rc, out }));
  });
  if (cmd === 'brief') return Effect.gen(function* () {
    yield* io(requireHerdr);
    const { repo, t } = yield* team;
    return yield* io((o) => {
      const err = renderTeamFiles(t, self);
      if (err !== '') { process.stderr.write(bytes(`${err}\n`)); throw new Die({ message: '', code: 1, out: o.text }); }
      writeFileSync(bytes(`${t.teamDir}/herdr.sock`), bytes(`${envL('HERDR_SOCKET_PATH') ?? ''}\n`));
      writeRoster(t.teamDir, t.conf);
      if (brief(o, t, [], [], `${repo}-team`) !== 0) throw new Die({ message: "some seats were not briefed. Fix them, then run 'squad brief' again.", code: 1, out: o.text });
    });
  });
  if (cmd === 'down') return Effect.gen(function* () { // as bash: no team.conf read, so a team.conf that does not load can still be stopped
    yield* io(requireHerdr); const repo = yield* findRepo; const teamDir = `${repo}/.team`;
    if (existsSync(bytes(teamDir))) yield* mine(teamDir); // no team folder: nothing of a team to protect, as bash
    return yield* io((o) => down(o, { teamDir }, repo));
  });
  if (cmd === 'clean') return Effect.gen(function* () {
    const repo = yield* findRepo; if (existsSync(bytes(`${repo}/.team`))) yield* mine(`${repo}/.team`); // no team folder: only worktrees are left
    let rc = 0;
    const out = yield* io((o) => { rc = clean(o, repo, `${repo}/.team`); });
    return rc === 0 ? out : yield* Effect.fail(new Die({ message: '', code: rc, out }));
  });
  if (cmd === 'doctor') return Effect.gen(function* () {
    let conf: Conf | undefined | '' = '';
    if (spawnSync('git', ['rev-parse', '--git-dir'], { stdio: 'ignore' }).status === 0) {
      const teamDir = `${yield* findRepo}/.team`;
      // a team.conf that does not load: bash has printed the tool lines before its error
      conf = isFile(`${teamDir}/team.conf`) ? yield* Effect.mapError(loadConf(teamDir), (e) => new Die({ message: e.message, code: e.code, out: (() => { const o = new Out(); toolLines(o); return o.text; })() })) : undefined;
    }
    let rc = 0;
    const out = yield* io((o) => { rc = doctor(o, conf, self); });
    return rc === 0 ? out : yield* Effect.fail(new Die({ message: '', code: rc, out }));
  });
  if (cmd === 'permissions') return io((o) => permissions(o, self));
  if (cmd === 'ui-setup') return Effect.gen(function* () { yield* team; return yield* io((o) => uiSetup(o, self)); });
  if (cmd === 'upgrade') return Effect.gen(function* () {
    if (rest.length > 1) return yield* die('usage: squad upgrade [<tag>]');
    if ((process.env.TEAM_ROLE ?? '') !== '') return yield* die('only the owner changes the squad that runs (an agent\'s pane cannot).');
    return yield* die(`this squad is a checkout, not a release. Install one first: ${squadHome()}/install.sh`);
  });
  if (cmd === '_load') return Effect.gen(function* () { yield* team; return ''; });
  if (cmd === 'start-seat') return Effect.gen(function* () { const { repo, t } = yield* team; return yield* startSeatCmd(t, repo, rest, self); });
  if (cmd === 'done') return Effect.gen(function* () { yield* doneArgs(rest); const { repo, t } = yield* team; return yield* done(t, repo, rest); });
  if (cmd === 'candidate') return Effect.gen(function* () { const { repo, t } = yield* team; return yield* candidate(t, repo, rest); });
  if (cmd === 'feedback') return Effect.gen(function* () { const { t } = yield* team; return yield* feedback(t, rest); });
  if (cmd === 'decisions') return Effect.gen(function* () { const { t } = yield* team; return yield* decisions(t, rest); });
  if (cmd === 'queue') return Effect.gen(function* () { const { t } = yield* team; return yield* queue(t, rest); });
  if (cmd === 'consult') return Effect.gen(function* () { const { repo, t } = yield* team; return yield* consult(t, repo, rest, self); });
  if (cmd === 'plan') return Effect.gen(function* () { const { repo, t } = yield* team; return yield* plan(t, repo, rest, self); });
  if (cmd === '_consult-run') return Effect.gen(function* () { const { t } = yield* team; consultDetached(t, rest[0] ?? '{}'); return ''; });
  if (cmd === 'seen') return Effect.gen(function* () { const { t } = yield* team; return yield* seen(t, rest); });
  if (cmd === 'wait-owner') return Effect.gen(function* () { const { repo, t } = yield* team; return yield* waitOwner(t, repo, rest); });
  if (cmd === 'notify') return Effect.gen(function* () { const { t } = yield* team; return yield* notifyRule(t, rest); });
  if (cmd === 'nightly') return Effect.gen(function* () { const { t } = yield* team; let out = ''; nightly(t, (l) => { out += `${l}\n`; }); return out; });
  if (cmd === 'watch') return Effect.gen(function* () { const { repo, t } = yield* team; return yield* watch(t, repo, rest, self); });
  // read commands: they read any team (decision 3)
  if (cmd === 'status') return Effect.gen(function* () { const repo = yield* findRepo; const conf = yield* loadConf(`${repo}/.team`); return status(repo, `${repo}/.team`, conf); });
  if (cmd === 'usage') return Effect.sync(() => usage());
  if (cmd === 'statusline') return Effect.gen(function* () { const r = statusline(readFileSync(0).toString('latin1')); return typeof r === 'string' ? r : yield* Effect.fail(new Die({ message: '', code: r })); });
  if (cmd === 'herdr-line') return Effect.sync(() => herdrLine());
  if (cmd === 'defect') return Effect.gen(function* () {
    if (!(rest.length >= 2 && rest[1]!.replace(/ /g, '') !== '')) return yield* die('usage: squad defect <task> "<what>"');
    const [task, ...what] = rest as [string, ...string[]];
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(task)) return yield* die(`task id '${task}' must be letters, digits, '.', '_' or '-' (for example T-001).`);
    const { t } = yield* team;
    const no = defectRefusal(task, readLines(t.teamDir), t.conf.lead);
    if (no !== '') return yield* die(no);
    transactSync(t.teamDir, t.conf, () => ({ ok: true, events: [{ seat: process.env.TEAM_ROLE || 'owner', task, event: 'DEFECT', detail: what.join(' ') }] }));
    return '';
  });
  if (cmd === 'report') return Effect.gen(function* () { const { repo, t } = yield* team; return yield* Effect.tryPromise({ try: () => report(t, repo, rest), catch: (e) => (e instanceof Die ? e : systemDie(e)) }); }); // it writes report.html
  if (cmd === 'tokens') return Effect.gen(function* () { const { t } = yield* team; return tokens(t.teamDir, t.conf); }); // it keeps a cache in the team
  if (cmd === 'metrics') return Effect.gen(function* () { // bash's python program, as bash runs it
    const { repo, t } = yield* team;
    if (spawnSync('sh', ['-c', 'command -v python3'], { stdio: 'ignore' }).status !== 0) return yield* die('squad metrics needs python3.');
    const home = toOs(squadHome());
    const r = spawnSync('python3', ['-I', `${home}/bin/squad-metrics.py`, ...rest.map((a) => Buffer.from(a, 'latin1').toString())], { stdio: 'inherit',
      env: { ...process.env, TEAM_DIR: toOs(t.teamDir), REPO: toOs(repo), SQUAD_HOME: home, SQUAD_SEATS: t.conf.seats.map((s) => ` ${s.name}=${s.role}=${s.kind}`).join('') } });
    return r.status === 0 ? '' : yield* Effect.fail(new Die({ message: '', code: r.status ?? 1 }));
  });
  if (cmd === 'herdr' || cmd === 'git') return Effect.gen(function* () {
    const repo = yield* findRepo;
    const teamDir = `${repo}/.team`;
    if (existsSync(bytes(`${teamDir}/team.conf`))) yield* mine(teamDir); // a repository with no team: no program runs it
    const r = cmd === 'herdr' ? herdrCmd(teamDir, rest) : gitCmd(repo, teamDir, rest, () => {
      const c = parseConf(read(`${teamDir}/team.conf`));
      if (!c.ok) throw new Error(c.message);
      return c.team.settings.get('base') || 'team/integration';
    });
    if (typeof r === 'string') return yield* die(r);
    const code = yield* Effect.promise(() => r);
    return code === 0 ? '' : yield* Effect.fail(new Die({ message: '', code }));
  });
  if (cmd === 'heavy') return Effect.gen(function* () { const { repo, t } = yield* team; return yield* heavyCmd(t, repo, rest); });
  // the watch's repair of merge intents whose process is gone (the TypeScript watch calls it, 048d)
  if (cmd === '_repair') return Effect.gen(function* () { const { repo, t } = yield* team; repairMerges(t, repo); return ''; });
  // one tick of the watch, alone (the tests; the TypeScript watch runs them in bash's order, 048d2)
  if (cmd === '_tick' && rest[0] === 'intents') return Effect.gen(function* () { const { t } = yield* team; intentsTick(t); return ''; });
  if (cmd === '_tick' && rest[0] === 'once') return Effect.gen(function* () { const { repo, t } = yield* team; return watchOnce(t, repo); });
  if (cmd === '_tick' && rest[0] === 'seats') return Effect.gen(function* () { const { repo, t } = yield* team; seatsTick(t, repo, agentList(t.teamDir), self); return ''; });
  if (cmd === '_tick' && rest[0] === 'notices') return Effect.gen(function* () { const { t } = yield* team; noticesTick(t); return ''; });
  if (cmd === '_tick' && rest[0] === 'owner-wait') return Effect.gen(function* () { const { t } = yield* team; ownerWaitTick(t); return ''; });
  if (cmd === '_tick' && rest[0] === 'ready') return Effect.gen(function* () { const { t } = yield* team; readyTick(t); return ''; });
  if (cmd === '_tick' && rest[0] === 'nightly') return Effect.gen(function* () { const { t } = yield* team; nightlyTick(t); return ''; });
  if (cmd === '_tick' && rest[0] === 'observe') return Effect.gen(function* () { const { t } = yield* team; observeTick(t); return ''; });
  if (cmd === '_tick' && rest[0] === 'lead-clear') return Effect.gen(function* () { const { repo, t } = yield* team; leadClearTick(t, repo); return ''; });
  if (cmd === '_tick' && rest[0] === 'lead-lines') return Effect.gen(function* () { const { t } = yield* team; leadLinesTick(t); return ''; });
  if (cmd === '_tick' && rest[0] === 'lost-requests') return Effect.gen(function* () { const { t } = yield* team; lostRequestsTick(t); return ''; });
  if (cmd === '_tick' && rest[0] === 'ui-sync') return Effect.gen(function* () { const { t } = yield* team; uiSyncTick(t); return ''; });
  if (cmd === '_tick' && rest[0] === 'watchdog') return Effect.gen(function* () { const { t } = yield* team; watchdogTick(t); return ''; });
  if (cmd === 'help' || cmd === '-h' || cmd === '--help') return Effect.succeed(helpText(userConf()));
  if (cmd === 'version' || cmd === '-v' || cmd === '--version') return Effect.succeed(`squad ${VERSION} (checkout)\n`); // squad-ts has no release yet
  // bash is named only for a team of bash: a team of squad-ts is changed by squad-ts alone (decision 3)
  if (cmd === '_install-release') return Effect.gen(function* () {
    const repo = yield* Effect.result(findRepo);
    const bash = repo._tag === 'Success' && owner(`${repo.success}/.team`) === 'bash';
    return yield* die(bash ? `'${cmd}' is not in squad-ts yet; run it with squad.` : `'${cmd}' is not in squad-ts yet.`);
  });
  return Effect.sync(() => process.stderr.write(bytes(helpText(userConf())))).pipe(Effect.andThen(die(`unknown command '${cmd}'.`)));
};

// a reader that left (squad ... | head; EIO: a closed terminal): end without a word, as bash does on SIGPIPE. heavy and
// merge go on: one holds the machine's lock, the other has moved the branch, and their end must be recorded
for (const s of [process.stdout, process.stderr]) s.on('error', (e: NodeJS.ErrnoException) => {
  if (process.argv[2] === 'heavy' || process.argv[2] === 'merge') return;
  if (e.code !== 'EPIPE' && e.code !== 'EIO') throw e;
  process.exit(141);
});

const argv = process.argv.slice(2).map((a) => Buffer.from(a, 'utf8').toString('latin1'));
// the hooks of a seat: nothing printed, never a failure (Claude Code goes on as without a hook)
const hook = (f: () => Effect.Effect<unknown, Die>): void => {
  try { Effect.runSync(Effect.ignore(f())); } catch { /* a hook never fails */ }
  process.exitCode = 0;
};
const stdin = (): string => { try { return readFileSync(0).toString('latin1'); } catch { return ''; } };
if (argv[0] !== 'herdr' && (argv[1] === '-h' || argv[1] === '--help')) { // a command's help, and nothing else: 'squad plan --help' is no goal
  process.stdout.write(bytes(helpText(userConf())));
} else if (argv[0] === 'seat-hook') {
  const input = stdin();
  hook(() => Effect.gen(function* () {
    const repo = yield* hookRepo;
    if (!hookNeedsTeam(`${repo}/.team`, argv[1] ?? '')) return; // PostToolUse with no open wait: before team.conf is read
    const teamDir = `${repo}/.team`;
    const conf = yield* loadConf(teamDir);
    yield* mine(teamDir);
    const t = { teamDir, conf };
    seatHook(t, argv[1] ?? '', input, self);
  }));
} else if (argv[0] === 'session-id') {
  const input = stdin();
  hook(() => Effect.gen(function* () {
    const teamDir = `${yield* hookRepo}/.team`;
    yield* mine(teamDir);
    sessionId(teamDir, argv[1] ?? '', input);
  }));
} else if (argv[0] === '_wait-alert') { // a hook's alert of a dialog, detached from it
  hook(() => Effect.gen(function* () { const { t } = yield* team; waitAlert(t, argv[1] ?? '', argv[2] ?? '', argv[3] ?? ''); }));
} else if (argv[0] === '_owner-alert') { // a hook's alert, detached from it
  hook(() => Effect.gen(function* () { const { t } = yield* team; ownerAlert(t, argv[1] ?? '', argv[2] ?? '', argv[3] ?? ''); }));
} else if (argv[0] === 'timed') {
  process.exitCode = await timed(argv.slice(1));
} else if (argv[0] === '_queue') { // the queue's waiter: a long, async loop, outside the synchronous run of the commands
  const ctx = Effect.runSync(Effect.result(team));
  if (ctx._tag === 'Success') process.exitCode = await queueWaiter(ctx.success.t, ctx.success.repo, argv.slice(1), self);
  else { process.stderr.write(bytes(`squad: ${ctx.failure.message}\n`)); process.exitCode = 1; }
} else {
  // a promise: the merge's branch move talks with git while it runs (moveBranch); the other commands are synchronous
  process.exitCode = await Effect.runPromise(program(argv).pipe(Effect.catchDefect((d) => Effect.fail(systemDie(d))), Effect.match({
    onFailure: (e) => { if (e.out) process.stdout.write(bytes(e.out)); if (e.message !== '') process.stderr.write(bytes(`squad: ${e.message}\n`)); return e.code; },
    onSuccess: (out) => { if (out !== '') process.stdout.write(bytes(out)); return 0; },
  })));
}
