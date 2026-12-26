// squad heavy (bash's src/heavy.sh): one heavy run at a time on this machine. A queue file per waiter (the order:
// heavyOrder); the lock is a link that names its owner; a run over its limit, or with no output and no CPU for
// heavy_silent_minutes, is stopped with its whole process group; a lock or a waiter whose process is gone is cleared
// by the next caller. A dev's run happens in a snapshot of its commit; a candidate's run writes the receipt.
import { Effect } from 'effect';
import { spawnSync } from 'node:child_process';
import { Die } from './die.ts';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, utimesSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { basename, dirname } from 'node:path';
import { cksum } from '../core/hook.ts';
import { checkLines, cpuSeconds, HEAVY_USAGE, heavyArgs, heavyOrder, heavyStatus, pollSeconds, quietSeconds, readsExit, shardOf, wokeSeconds, type Waiter } from '../core/heavy.ts';
import { entries, heavyDir, heavyMe } from './busy.ts';
import { transactSync, stamp } from './ledger.ts';
import { mutex } from './mutex.ts';
import { nowS, type Team } from './seat.ts';
import { alive, hm } from './watch.ts';
import { allToOs, toOs } from './bytes.ts';
import { cannotRun, spawnCommand } from './proc.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const realL = (p: string): string => realpathSync(B(p), { encoding: 'buffer' }).toString('latin1'); // a real path as latin1-held bytes
const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const cat = (f: string): string | undefined => { try { return readFileSync(B(f)).toString('latin1').replace(/\n+$/, ''); } catch { return undefined; } };
const isFile = (f: string): boolean => { try { return statSync(B(f)).isFile(); } catch { return false; } };
const rm = (...fs: string[]): void => { for (const f of fs) rmSync(B(f), { force: true }); };
const out = (s: string): void => { process.stdout.write(B(s)); };
const err = (s: string): void => { process.stderr.write(B(s)); };
const git = (args: readonly string[], stdio: 'pipe' | 'inherit' = 'pipe') => spawnSync('git', allToOs(args), { encoding: 'latin1', maxBuffer: Infinity, stdio: ['ignore', 'pipe', stdio === 'inherit' ? 'inherit' : 'pipe'] });
const sha256 = (f: string): string | undefined => { try { return createHash('sha256').update(readFileSync(B(f))).digest('hex'); } catch { return undefined; } };

class HeavyDie extends Error { constructor(m: string) { super(m); } }
const die = (m: string): never => { throw new HeavyDie(m); };

const owner = (): string => { try { return readlinkSync(B(`${heavyDir()}/lock`), 'latin1'); } catch { return ''; } };
const procStart = (pid: string, env: Record<string, string> = { LC_ALL: 'C', TZ: 'UTC0' }): string => pid === '' ? '' : (spawnSync('ps', ['-o', 'lstart=', '-p', pid], { encoding: 'latin1', env: { ...process.env, ...env } }).stdout ?? '').replace(/ +/g, ' ').split('\n').map((l) => l.replace(/^ /, '').replace(/ $/, '')).join('\n').replace(/\n$/, ''); // bash: tr -s ' ' | sed 's/^ //; s/ $//'
const groupAlive = (pg: number | string): boolean => spawnSync('pgrep', ['-g', String(pg)], { stdio: 'ignore' }).status === 0;
const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const signal = (pid: number, sig: NodeJS.Signals): void => { try { process.kill(pid, sig); } catch { /* gone */ } };
const children = (pid: number): number[] => (spawnSync('pgrep', ['-P', String(pid)], { encoding: 'latin1' }).stdout ?? '').split('\n').filter((x) => x !== '').map(Number);
const killTree = (pid: number, sig: NodeJS.Signals): void => { for (const c of children(pid)) killTree(c, sig); signal(pid, sig); };
const grace = (): number => Number(process.env.SQUAD_STOP_GRACE || 10);

// stop_tree: the run's group (and any child that left it): TERM, up to the grace, then KILL
async function stopTree(pid: number): Promise<void> {
  signal(-pid, 'SIGTERM'); killTree(pid, 'SIGTERM');
  for (let k = 0; (pidAlive(pid) || groupAlive(pid)) && k < grace(); k++) await sleepMs(1000);
  if (pidAlive(pid) || groupAlive(pid)) { signal(-pid, 'SIGKILL'); killTree(pid, 'SIGKILL'); }
}
// stop_group: TERM, up to the grace, then KILL; returns once the group is empty
async function stopGroup(pg: number): Promise<void> {
  signal(-pg, 'SIGTERM');
  for (let k = 0; groupAlive(pg) && k < grace(); k++) await sleepMs(1000);
  if (groupAlive(pg)) signal(-pg, 'SIGKILL');
}
// tree_cpu: CPU seconds of the group and of every descendant of the root (a runner's workers in their own group)
function treeCpu(pg: number, root: number): string {
  const pids = new Set((spawnSync('pgrep', ['-g', String(pg)], { encoding: 'latin1' }).stdout ?? '').split('\n').filter((x) => x !== ''));
  const par = new Map<string, string>();
  for (const l of (spawnSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'latin1', maxBuffer: Infinity }).stdout ?? '').split('\n')) { const [p, pp] = l.trim().split(/\s+/); if (p && pp) par.set(p, pp); }
  for (const q of par.keys()) { let x = q; for (let d = 0; par.has(x) && d < 64; d++) { if (par.get(x) === String(root)) { pids.add(q); break; } x = par.get(x)!; } }
  if (pids.size === 0) return '0';
  return cpuSeconds(spawnSync('ps', ['-o', 'time=', '-p', [...pids].join(',')], { encoding: 'latin1' }).stdout ?? '').toFixed(2);
}

const POLL = (): number => pollSeconds(process.env.SQUAD_HEAVY_POLL);
const QUIET = (): number => quietSeconds(process.env.SQUAD_HEAVY_QUIET, POLL());

export class Heavy {
  private readonly dir = heavyDir();
  private me = ''; private val = ''; private lockMine = false; private cpid = 0; private cancelled = false; private timer: NodeJS.Timeout | undefined; private log = ''; private pos = 0; private atLimit = false;
  private readonly t: Team; private readonly repo: string;
  constructor(t: Team, repo: string) { this.t = t; this.repo = repo; }
  private setting = (k: string, d: string): string => this.t.conf.settings.get(k) ?? d;
  private event(seat: string, task: string, ev: string, detail: string): void {
    transactSync(this.t.teamDir, this.t.conf, () => ({ ok: true, events: [{ seat, task, event: ev, detail }] }));
  }
  status(): string[] {
    const w = this.waiters(), order = heavyOrder(w, nowS(), QUIET());
    return heavyStatus(owner(), cat(`${this.dir}/lock.cmd`) ?? '', order, w.map((x) => x.name).filter((n) => !order.includes(n)), hm);
  }

  private waiters(): Waiter[] {
    const q = `${this.dir}/queue`;
    return entries(q).flatMap((name) => {
      try { return [{ name, text: (cat(`${q}/${name}`) ?? '').split('\n')[0]!, beatAge: nowS() - Math.floor(statSync(B(`${q}/${name}`)).mtimeMs / 1000) }]; } catch { return []; } // gone: its run started
    });
  }

  // heavy_clear_stale: a waiter whose process is gone, and a lock whose owner is gone or over its time
  private async clearStale(): Promise<void> {
    for (const f of entries(`${this.dir}/queue`)) if (isFile(`${this.dir}/queue/${f}`) && !alive(f.split('-')[1] ?? '')) rm(`${this.dir}/queue/${f}`);
    const v = owner();
    if (v === '') return;
    const [seat = '', pid = '', since = '', lim0 = ''] = v.split(':');
    const lim = lim0 !== '' ? Number(lim0) : Number(this.setting('heavy_timeout', '20')) * 60;
    if (alive(pid) && nowS() - Number(since || 0) <= lim + 300) return;
    const clean = `${this.dir}/clean`;
    const m = mutex(clean); if (m !== '') die(m);
    try {
      if (owner() !== v) return; // another caller cleared it, and a new run may hold the lock now
      const rec = /^[ \t]*(\S*)[ \t]*(.*?)[ \t]*$/.exec((cat(`${this.dir}/lock.pgid`) ?? '').split('\n')[0]!)!; const pg0 = rec[1]!, pgstart = rec[2]!; // bash's read -r pg pgstart: the start keeps its spaces
      let pg = pg0;
      const st = procStart(pg);
      if (pg !== '' && st !== '' && st !== pgstart && procStart(pg, {}) !== pgstart) pg = ''; // a living leader with another start: a reused pid (an older squad wrote the local time)
      writeFileSync(B(`${this.dir}/stopped.${pid}`), ''); // an owner that still lives never reports a pass
      if (pg !== '' && groupAlive(pg)) await stopGroup(Number(pg));
      rm(`${this.dir}/lock`, `${this.dir}/lock.cmd`, `${this.dir}/lock.pgid`);
      this.event(seat, '-', 'HEAVY_STALE', 'lock cleared: owner process gone or over time');
    } finally { rm(clean); }
  }

  private ticket(): string {
    const l = `${this.dir}/seq.lock`;
    const m = mutex(l); if (m !== '') die(m);
    const n = Number(cat(`${this.dir}/seq`) ?? '0') + 1;
    writeFileSync(B(`${this.dir}/seq`), `${n}\n`); rm(l);
    return String(n).padStart(12, '0');
  }

  // heavy_stream: what the run wrote since the last call
  private stream(): boolean {
    let size = 0; try { size = statSync(B(this.log)).size; } catch { return false; }
    if (size <= this.pos) return false;
    const fd = openSync(B(this.log), 'r'); const buf = Buffer.alloc(size - this.pos);
    try { readSync(fd, buf, 0, buf.length, this.pos); } finally { closeSync(fd); }
    process.stdout.write(buf); this.pos = size;
    return true;
  }

  // a signal: nothing more starts (a setup that ends well on TERM included), then the run is released
  cancel(): Promise<void> { this.cancelled = true; return this.release(); }

  async release(): Promise<void> {
    if (this.me !== '') rm(this.me);
    if (this.cpid !== 0) await stopTree(this.cpid);
    if (this.cpid !== 0 && groupAlive(this.cpid)) await stopGroup(this.cpid);
    if (this.timer) clearTimeout(this.timer);
    if (this.lockMine && owner() === this.val) rm(`${this.dir}/lock`, `${this.dir}/lock.cmd`, `${this.dir}/lock.pgid`);
    this.cpid = 0; this.timer = undefined; this.me = '';
    if (this.log !== '') rm(this.log);
  }

  // one step: the command in its own process group, streamed, stopped at the limit or when hung; its exit code
  private async step(seat: string, task: string, cmdv: readonly string[], dir: string, shard: string, limit: number, minutes: number, silent: number): Promise<number> {
    this.log = `${this.dir}/run.${process.pid}.log`; writeFileSync(B(this.log), ''); this.pos = 0;
    const fd = openSync(B(this.log), 'a');
    const start = nowS();
    let rc: number;
    const child = spawnCommand(cmdv, { cwd: toOs(dir), detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, SQUAD_SHARD: shard } });
    closeSync(fd);
    const done = new Promise<number>((res) => {
      child.on('error', (e: NodeJS.ErrnoException) => { const f = cannotRun(cmdv[0]!, e); appendFileSync(B(this.log), f.line); res(f.code); });
      child.on('exit', (code, sig) => res(code ?? 128 + (sig ? (sigNum(sig)) : 0)));
    });
    this.cpid = child.pid ?? 0;
    if (this.cpid !== 0) writeFileSync(B(`${this.dir}/lock.pgid`), `${this.cpid} ${procStart(String(this.cpid))}\n`);
    const tdev = this.setting('heavy_timeout_dev', '');
    this.atLimit = false;
    this.timer = setTimeout(() => {
      if (!existsSync(B(`${this.dir}/stopped.${process.pid}`))) this.atLimit = true;
      writeFileSync(B(`${this.dir}/stopped.${process.pid}`), '');
      err(`squad heavy: stopped after ${minutes} min (heavy_timeout${tdev ? ' / heavy_timeout_dev' : ''} in team.conf, or --limit)\n`);
      if (this.cpid !== 0) void stopTree(this.cpid);
    }, limit * 1000);
    // heavy_watch: stream, the seat's heartbeat (a live run makes it busy, not stalled), and the hung check
    const hb = `${this.t.teamDir}/seats/${seat}.heartbeat`;
    mkdirSync(B(`${this.t.teamDir}/seats`), { recursive: true });
    let finished: number | undefined;
    void done.then((c) => { finished = c; });
    let last = nowS(), tick = 0, prev = '';
    const tickMs = Number(process.env.SQUAD_WATCH_TICK || 1) * 1000;
    while (finished === undefined && this.cpid !== 0 && pidAlive(this.cpid)) {
      await sleepMs(tickMs);
      if (this.stream()) last = nowS();
      tick++;
      if (tick % 10 === 1) {
        writeFileSync(B(hb), `${nowS()}\n`);
        const cpu = treeCpu(this.cpid, this.cpid);
        if (cpu !== prev) { prev = cpu; last = nowS(); }
      }
      if (silent > 0 && nowS() - last >= silent && !existsSync(B(`${this.dir}/stopped.${process.pid}`))) { // not when the limit stops it already
        err(`squad heavy: no output and no CPU time for ${Math.trunc(silent / 60)} min ${silent % 60} s: stopped as hung (heavy_silent_minutes).\n`);
        writeFileSync(B(`${this.dir}/stopped.${process.pid}`), '');
        this.event(seat, task, 'HUNG', `no output and no CPU for ${silent}s`);
        await stopGroup(this.cpid); await stopTree(this.cpid);
        break;
      }
    }
    rm(hb);
    rc = await done;
    const pg = this.cpid; this.cpid = 0;
    if (this.timer) clearTimeout(this.timer); this.timer = undefined;
    if (pg !== 0 && groupAlive(pg)) await stopGroup(pg); // what is left in its group ends before the last output is read
    this.stream();
    if (this.cancelled || existsSync(B(`${this.dir}/stopped.${process.pid}`))) rc = 124; // a stopped or cancelled run never passes
    else if (nowS() - start >= limit) { rc = 124; this.atLimit = true; }
    rm(`${this.dir}/stopped.${process.pid}`);
    return rc;
  }

  async run(args: readonly string[]): Promise<number> {
    const t = this.t, dir = this.dir;
    const a = heavyArgs(args, (p) => isFile(p));
    if (typeof a === 'string') die(a);
    const { seat, task, sample } = a as Exclude<typeof a, string>;
    let { limit: limitOpt, cmd } = a as Exclude<typeof a, string>;
    let batch = (a as Exclude<typeof a, string>).batch;
    if (batch !== '') batch = `${realL(dirname(batch))}/${basename(batch)}`;
    let batchv: string[] = [], bsnap = '';
    if (batch !== '') {
      bsnap = `${t.teamDir}/heavy/checks.${process.pid}`; mkdirSync(B(`${t.teamDir}/heavy`), { recursive: true });
      try { copyFileSync(B(batch), B(bsnap)); } catch { die(`cannot read ${batch}.`); } // one snapshot: what runs is what is hashed
      batchv = checkLines(readFileSync(B(bsnap)).toString('latin1'));
      if (batchv.length === 0) die(`--batch: ${batch} has no command.`);
      if (sample) die('--sample and --batch do not go together: a candidate runs everything.');
      if (cmd[0] === '--') die('--batch takes its commands from the file, not after --.');
      cmd = ['bash', '-o', 'pipefail', '-c', batchv[0]!];
    } else {
      if (cmd[0] !== '--') die(HEAVY_USAGE);
      cmd = cmd.slice(1);
      if (cmd.length === 0) die('squad heavy: no command after --');
    }
    const s = t.conf.seats.find((x) => x.name === seat) ?? (bsnap !== '' && rm(bsnap), die(`no seat named '${seat}' in this team.`));
    const crec = s.role === 'tester' && task.startsWith('CANDIDATE-') && isFile(`${t.teamDir}/candidates/${task}`) ? `${t.teamDir}/candidates/${task}` : '';
    const built = crec !== '' && bsnap !== '' && readFileSync(B(crec)).toString('latin1').split('\n').includes(`checks=${sha256(bsnap)}`);
    for (const hid of [...batchv, cmd.join(' ')]) if (readsExit(hid)) { if (bsnap !== '') rm(bsnap); die(`the command reads the exit code of a test ($? or PIPESTATUS), so it can end with another code and a failed test would count as passed. Leave that out: squad records the exit code of the run. Join several commands with &&; for a pipe use bash -o pipefail -c; to see a log after a failure: l=$(mktemp); <test> >"$l" 2>&1 || { tail -40 "$l"; exit 1; }.${!built ? '' : ` ${task} was built with this list, so a changed list is refused too: build a new candidate with a corrected list.`} The command: ${hid}`); }
    const wtRoot = `${this.repo}-team`;
    const wt = ['lead', 'reviewer', 'observer', 'planner', 'critic'].includes(s.role) ? `${wtRoot}/integration` : `${wtRoot}/${s.name}`;
    let minutes = Number(this.setting('heavy_timeout', '20'));
    const tdev = this.setting('heavy_timeout_dev', '');
    if (s.role === 'dev') {
      if (tdev !== '') minutes = Number(tdev);
      if (limitOpt !== '') die("--limit is for the tester's candidate runs; a dev's run keeps heavy_timeout_dev.");
      if (git(['-C', wt, 'rev-parse', '--verify', '-q', 'HEAD']).status !== 0) die(`${seat}'s worktree (${wt}) is missing or has no commit: run 'squad up' first.`);
      const dirty = (git(['-C', wt, 'status', '--porcelain']).stdout ?? '').split('\n').filter((l) => l !== '' && !/ \.agents-verify-off$/.test(l));
      if (dirty.length) { err(`${dirty.slice(0, 10).join('\n')}\n`); die(`commit first: ${seat}'s worktree has uncommitted changes (above). A WIP commit is fine; a diagnostic variant is a commit or a separate test file, never an edit inside the run.`); }
    }
    let cbuild = '', cchecks = '', csha = '', runDir = '';
    if (crec !== '') {
      const rec = readFileSync(B(crec)).toString('latin1');
      cbuild = sha256(crec) ?? ''; csha = rec.split('\n').filter((l) => l.startsWith('sha=')).map((l) => l.slice(4)).join('\n');
      cchecks = sha256(bsnap) ?? '';
      const want = rec.split('\n').filter((l) => l.startsWith('checks=')).map((l) => l.slice(7)).join('\n');
      if (!(batch !== '' && cchecks === want)) die(`${task} runs its check list: --batch ${t.teamDir}/tasks/${task}.checks (unchanged since 'squad candidate').`);
      runDir = Buffer.from(realpathSync(B(wt), { encoding: 'buffer' })).toString('latin1');
    }
    const head = (d: string): string => { const r = git(['-C', d, 'rev-parse', 'HEAD']); return `${r.stdout ?? ''}${r.status === 0 ? '' : '?\n'}`.replace(/\n+$/, ''); }; // $(git rev-parse HEAD || echo "?"): with no commit, "HEAD" and "?"
    let full = head(wt), sha = full.slice(0, 7);
    let shard = '';
    if (sample) shard = shardOf(cksum(new Uint8Array(B(`${seat}:${task}`))), Number(this.setting('sample_percent', '10')));
    const cmdv = cmd.map((x) => { if (!x.includes('{shard}')) return x; if (shard === '') die('{shard} is only for --sample runs.'); return x.split('{shard}').join(shard); });
    if (shard !== '' && cmdv.join(' ') === cmd.join(' ')) die('--sample needs {shard} where the test runner takes its shard, e.g. -- npx vitest run --shard={shard} (vitest, jest and playwright take --shard=k/n).');
    if (limitOpt !== '') minutes = Number(limitOpt);
    if (crec === '') runDir = realL('.');
    let snapName = '';
    const limit = Number(process.env.SQUAD_HEAVY_LIMIT_SECONDS || minutes * 60);
    const nsteps = batch === '' ? 1 : batchv.length;
    const flake = this.setting('flake_rerun', '1') === '1';
    let budget = limit * nsteps; if (batch !== '' && flake) budget *= 2;
    const q = `${dir}/queue`;
    const wait0 = nowS();
    mkdirSync(B(q), { recursive: true }); mkdirSync(B(`${t.teamDir}/heavy`), { recursive: true });
    const rank = s.role === 'tester' ? '0' : '';
    const me = heavyMe(seat, this.repo);
    this.me = `${q}/${rank}${this.ticket()}-${process.pid}-${me}`;
    writeFileSync(B(this.me), `060 ${nowS()}\n`); // its arrival; each poll touches the file (heavyOrder)
    this.val = `${me}:${process.pid}:${nowS()}:${budget}`;
    let waited = false;
    const poll = POLL();
    let polled = nowS(), grace = 0;
    for (;;) {
      await this.clearStale();
      if (!existsSync(B(this.me))) { this.me = ''; die('your place in the heavy queue was removed (by a stale-lock cleanup or by hand); nothing ran. Run the command again.'); }
      try { utimesSync(B(this.me), new Date(), new Date()); } catch { /* cleared: the next look says so */ }
      // after a sleep of the machine every waiter looks quiet: 15 s, more than the longest poll, for the others to be seen again. The time is read after the order
      const first = heavyOrder(this.waiters(), nowS(), QUIET())[0], woke = nowS() - polled;
      polled += woke;
      if (woke > wokeSeconds(QUIET()) || grace > polled + 15) grace = polled + 15; // never more than 15 s away, also when the clock goes back
      if (polled >= grace && first === basename(this.me)) {
        try { symlinkSync(B(this.val), B(`${dir}/lock`)); this.lockMine = true; break; } catch { /* held */ }
      }
      if (!waited) { const st = this.status().map((l) => `${l} `).join(''); out(`squad heavy: waiting (${st})\n`); waited = true; this.event(seat, task, 'HEAVY_WAIT', st); }
      await sleepMs(poll * 1000);
      this.val = `${me}:${process.pid}:${nowS()}:${budget}`;
    }
    rm(this.me); this.me = '';
    let wsecs = waited ? String(nowS() - wait0) : '';
    if (s.role !== 'dev' && crec === '') { full = head(runDir); sha = full.slice(0, 7); }
    if (crec !== '') {
      const dirty = wtChanges(wt);
      if (dirty !== '') { err(`${dirty.split('\n').slice(0, 10).join('\n')}\n`); die(`the tester's worktree (${wt}) has uncommitted changes (above): commit or clean it before a candidate run.`); }
      if (git(['-C', wt, 'checkout', '-q', '--detach', csha], 'inherit').status !== 0) die(`git could not check out ${task} in ${wt}.`);
      sha = git(['-C', wt, 'rev-parse', '--short', 'HEAD']).stdout.replace(/\n$/, ''); full = head(wt);
    }
    if (s.role === 'dev') {
      const snap = await this.snapshot(seat, sha, limit, wtRoot);
      if (snap === undefined) die(`could not prepare the snapshot of ${sha} for ${seat} (log: .team/heavy/${seat}.setup.log).`);
      if (owner() !== this.val) die('the heavy lock was taken from this run during the snapshot setup; nothing ran.');
      const real = Buffer.from(realpathSync(B(wt), { encoding: 'buffer' })).toString('latin1');
      const rel = `${runDir}/`.startsWith(`${real}/`) ? runDir.slice(real.length) : '';
      runDir = `${snap}${rel}`;
      try { if (!statSync(B(runDir)).isDirectory()) runDir = snap!; } catch { runDir = snap!; }
      snapName = snap!.startsWith(`${wtRoot}/`) ? snap!.slice(wtRoot.length + 1) : snap!;
    }
    let step = 0, worst = 0, changed = false, retried = 0, rcs = '', flakes = '', failed = '', ldir = '';
    if (crec !== '') {
      ldir = `${t.teamDir}/receipts/${task}`;
      try { if (!statSync(B(ldir)).isDirectory()) rm(ldir); } catch { /* none */ }
      mkdirSync(B(ldir), { recursive: true });
      for (const f of entries(ldir)) if (/^step-.*\.log$/.test(f)) rm(`${ldir}/${f}`);
      rm(`${ldir}/receipt`);
    }
    const silent = Number(process.env.SQUAD_SILENT_SECONDS || Number(this.setting('heavy_silent_minutes', '5')) * 60);
    let cur = cmdv;
    for (;;) {
      if (this.cancelled) await new Promise<never>(() => {}); // the signal's exit ends the process
      writeFileSync(B(`${dir}/lock.cmd`), `@${sha} (${minutes} min): ${cur.join(' ')}\n`);
      const start = nowS();
      this.event(seat, task, 'HEAVY_START', `sha=${full} limit=${minutes}m${wsecs ? ` waited=${wsecs}s` : ''}${shard ? ` sample=${shard}` : ''}${snapName ? ` in=${snapName}` : ''}${batch ? ` step=${step + 1}/${nsteps}` : ''} ${cur.join(' ')}`);
      wsecs = '';
      rm(`${dir}/stopped.${process.pid}`);
      let rc = await this.step(seat, task, cur, runDir, shard, limit, minutes, silent);
      const stopped = this.atLimit ? ' stopped=limit' : '';
      if (this.cancelled) await new Promise<never>(() => {}); // as bash's trap: no HEAVY_END, no receipt
      if (ldir !== '') copyFileSync(B(this.log), B(`${ldir}/step-${step + 1}.log`)); // no rename: the heavy folder can be on another file system
      rm(this.log);
      this.log = '';
      this.event(seat, task, 'HEAVY_END', `rc=${rc} ${Math.trunc((nowS() - start + 30) / 60)}m${batch ? ` step=${step + 1}/${nsteps}` : ''}${stopped}`);
      if (crec !== '' && (head(wt) !== full || wtChanges(wt) !== '')) changed = true;
      if (batch !== '' && flake && retried === 0 && rc !== 0 && rc !== 124) {
        retried = rc;
        if (ldir !== '') renameSync(B(`${ldir}/step-${step + 1}.log`), B(`${ldir}/step-${step + 1}.first.log`));
        out(`squad heavy: step ${step + 1}/${nsteps} failed (exit ${rc}); it runs once more alone (flake_rerun).\n`);
        continue;
      }
      if (retried !== 0 && rc === 0) {
        flakes += ` ${step + 1}`;
        this.event(seat, task, 'FLAKE', `step=${step + 1}/${nsteps} rc=${retried} then rc=0: ${batchv[step]}`);
        appendFileSync(B(`${t.teamDir}/flakes.log`), `${stamp()} ${seat} ${task} step=${step + 1}/${nsteps} sha=${full} rc=${retried} then rc=0: ${batchv[step]}\n`);
      }
      retried = 0;
      if (rc !== 0 && worst === 0) worst = rc;
      step++; rcs += ` step${step}=${rc}`;
      if (rc !== 0) failed += `${failed ? '\n' : ''}failed=step${step} rc=${rc} log=step-${step}.log`;
      if (!(batch !== '' && step < nsteps)) break;
      if (rc === 124) break; // a hung or timed-out step ends the batch
      cur = ['bash', '-o', 'pipefail', '-c', batchv[step]!];
      rc = 0;
    }
    if (crec !== '') { // the runner's receipt: written by this run, never by the seat that reports PASS
      if (!changed && head(wt) === full && wtChanges(wt) === '' && sha256(crec) === cbuild) {
        const lines = [`build=${cbuild}`, `sha=${full}`, `checks=${cchecks}`, `steps=${step}`, ...rcs.trim().split(/\s+/).filter((x) => x !== ''), `flakes=${flakes.replace(/^ /, '')}`];
        if (failed) lines.push(failed);
        writeFileSync(B(`${ldir}/receipt.tmp`), `${lines.join('\n')}\n`); renameSync(B(`${ldir}/receipt.tmp`), B(`${ldir}/receipt`));
      } else {
        err(`squad heavy: the tester's worktree or ${task}'s build changed during the run; no receipt for ${task}.\n`);
        if (worst === 0) worst = 1;
      }
    }
    if (bsnap !== '') rm(bsnap);
    await this.release();
    return worst;
  }

  // prepare_snapshot: <repo>-team/.runs/<seat>, a detached worktree at the commit under test; the setup runs again only
  // when a lockfile changed
  private async snapshot(seat: string, sha: string, limit: number, wtRoot: string): Promise<string | undefined> {
    const t = this.t, snap = `${wtRoot}/.runs/${seat}`;
    mkdirSync(B(`${t.teamDir}/heavy`), { recursive: true });
    let isDir = false; try { isDir = statSync(B(snap)).isDirectory(); } catch { /* none */ }
    if (!isDir) {
      mkdirSync(B(`${wtRoot}/.runs`), { recursive: true });
      if (spawnSync('git', allToOs(['-C', this.repo, 'worktree', 'add', '-q', '--detach', snap, sha]), { stdio: ['ignore', 2, 2] }).status !== 0) return undefined;
      rm(`${t.teamDir}/heavy/${seat}.setup`);
    } else {
      if (spawnSync('git', allToOs(['-C', snap, 'checkout', '-q', '--detach', '-f', sha]), { stdio: ['ignore', 2, 2] }).status !== 0) return undefined;
      if (spawnSync('git', allToOs(['-C', snap, 'clean', '-qfd']), { stdio: ['ignore', 2, 2] }).status !== 0) return undefined;
    }
    if (this.setting('verify_hook', 'on') === 'off') writeFileSync(B(`${snap}/.agents-verify-off`), '');
    const setup = this.setting('setup', '');
    if (setup !== '') {
      let locks = '';
      for (const f of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'uv.lock', 'poetry.lock', 'Gemfile.lock']) { try { locks += readFileSync(B(`${snap}/${f}`)).toString('latin1'); } catch { /* none */ } }
      const h = `${cksum(new Uint8Array(B(locks)))} ${B(locks).length}`;
      if (h !== (cat(`${t.teamDir}/heavy/${seat}.setup`) ?? '')) {
        err(`squad heavy: running setup in ${snap.slice(wtRoot.length + 1)} (log: .team/heavy/${seat}.setup.log)\n`);
        if (await this.runLimited(Number(process.env.HV_LIMIT ?? limit) || 1200, snap, ['bash', '-c', setup], `${t.teamDir}/heavy/${seat}.setup.log`) !== 0) return undefined;
        if (this.cancelled) await new Promise<never>(() => {}); // a stopped setup that exits 0 is not done
        writeFileSync(B(`${t.teamDir}/heavy/${seat}.setup`), `${h}\n`);
      }
    }
    return snap;
  }

  // run_limited: in its own group, recorded for the stale cleanup, stopped at the limit
  private async runLimited(secs: number, d: string, cmd: readonly string[], logf: string): Promise<number> {
    const fd = openSync(B(logf), 'w');
    const c = spawnCommand(cmd, { cwd: toOs(d), detached: true, stdio: ['ignore', fd, fd] });
    closeSync(fd);
    this.cpid = c.pid ?? 0; // a signal meanwhile: release() stops its group before the lock is free (bash does not: ticket 051)
    let code: number | undefined;
    c.on('exit', (x, sig) => { code = x ?? 128 + (sig ? sigNum(sig) : 0); });
    c.on('error', (e: NodeJS.ErrnoException) => { const f = cannotRun(cmd[0]!, e); appendFileSync(B(logf), f.line); code = f.code; });
    writeFileSync(B(`${this.dir}/lock.pgid`), `${c.pid} ${procStart(String(c.pid))}\n`);
    for (let k = 0; code === undefined; k++) {
      if (k >= secs) { await stopGroup(c.pid!); await stopTree(c.pid!); this.cpid = 0; return 124; }
      await sleepMs(1000);
    }
    this.cpid = 0;
    return code;
  }
}

const sigNum = (sig: NodeJS.Signals): number => (osConstants.signals as Record<string, number>)[sig] ?? 0;

// wt_changes: staged, unstaged and untracked changes; a status git cannot read counts as a change
function wtChanges(wt: string): string {
  const r = spawnSync('git', allToOs(['-C', wt, 'status', '--porcelain', '--untracked-files=all']), { encoding: 'latin1', maxBuffer: Infinity });
  if (r.status !== 0) return '(git status failed)';
  return (r.stdout ?? '').split('\n').filter((l) => l !== '' && !/ \.agents-verify-off$/.test(l)).join('\n');
}

export { HeavyDie };

// squad heavy: --status, or a run; its exit code is the run's (the first step that failed)
export const heavyCmd = (t: Team, repo: string, args: readonly string[]) => Effect.gen(function* () {
  const h = new Heavy(t, repo);
  if (args[0] === '--status') return h.status().map((l) => `${l}\n`).join('');
  const stop = (): void => { void h.cancel().then(() => process.exit(130)); };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, stop);
  const r = yield* Effect.promise(async (): Promise<number | string> => {
    try { return await h.run(args); } catch (e) { await h.release(); if (e instanceof HeavyDie) return e.message; throw e; }
  });
  if (typeof r === 'string') return yield* Effect.fail(new Die({ message: r, code: 1 }));
  return r === 0 ? '' : yield* Effect.fail(new Die({ message: '', code: r }));
});
