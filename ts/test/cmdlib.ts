// A command of bin/squad and of squad-ts on two copies of one team, with the smoke test's herdr stand-in (ticket 048e):
// what each printed, its exit, the herdr calls, the new events and the files of .team. Epochs near now, minutes
// before the run, clock times and the team's temporary folder name are written alike, so two runs compare.
import { asBash, herdrLog } from './herdrlog.ts';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const SQUAD = join(import.meta.dirname, '../../bin/squad');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(import.meta.dirname, '../../test/smoke.sh'), 'utf8'))![1]!;
export const nowS = (): number => Math.floor(Date.now() / 1000);
export const ago = (min: number): number => nowS() - min * 60 - 30;
export const day = (min: number): string => { const d = new Date((nowS() - min * 60) * 1000); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };

export interface Case {
  args: string[];
  conf?: string;
  log?: () => string;
  files?: () => Record<string, string>; // under .team; a value '-> x' is a symbolic link to x
  repoFiles?: () => Record<string, string>; // under the repository, committed
  env?: Record<string, string>;
  stdin?: string;
  role?: string; // TEAM_ROLE
  setup?: (repo: string) => void;
  probe?: (repo: string) => string; // more state to compare after the command (git refs, worktrees) // before the files: git branches, worktrees
  wt?: string[]; // worktree folders <repo>-team/<name> (a seat's working directory)
  bin?: Record<string, string>; // more stand-ins on PATH, by name
  prefix?: string; // of the repository's folder name
  program?: string; // another copy of squad-ts
  settle?: boolean; // a detached part runs on: wait until herdr's log and events.log are quiet for 4 s
  unordered?: boolean; // bash walks seats in awk's hash order: the herdr calls and output lines compare as sets
}
export interface Out { code: number | null; out: string; err: string; herdr: string; events: string[]; kept: string[] }

let t0 = 0;
let repoName = '';
export const norm = (s: string): string => (repoName ? asBash(s).split(repoName).join('REPO') : asBash(s))
  .replace(/\b1[0-9]{9}\b/g, (x) => (Math.abs(Number(x) - nowS()) < 120 ? 'NOW' : Math.abs(Number(x) - t0) < 30 * 86400 ? `T-${Math.round((t0 - Number(x)) / 60)}m` : x))
  .replace(/[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}/g, 'DATE').replace(/\b[0-9]{2}:[0-9]{2}\b/g, 'HH:MM');
const SKIP = new Set(['events.log', '.runtime', '.lock.db', '.lock.db-journal', '.lock.db-wal', '.lock.db-shm', 'team.conf']);
function walk(root: string, d = ''): string[] {
  const p = join(root, d);
  if (!existsSync(p)) return [];
  return readdirSync(p).sort().filter((n) => d !== '' || !SKIP.has(n)).flatMap((n) => {
    const r = d === '' ? n : `${d}/${n}`;
    const st = lstatSync(join(root, r));
    if (st.isSymbolicLink()) return [norm(`${r} -> ${readlinkSync(join(root, r))}`)];
    if (st.isDirectory()) return walk(root, r);
    return [norm(`${r.replace(/^(observer\/\.lead-lines\/[0-9]+)-[0-9]+-[0-9]+$/, '$1-PID-N')}: ${asBash(readFileSync(join(root, r), 'latin1'))}`)]; // a kept line's name has its process and a random number
  });
}

export function run(who: 'bash' | 'ts', c: Case, conf: string): Out {
  t0 = nowS();
  const log = c.log?.() ?? '';
  const repo = teamRepo(c.conf ?? conf, log, c.prefix);
  repoName = repo.split('/').pop()!;
  const root = join(repo, '..', `${repoName}-bin`);
  try {
    mkdirSync(join(root, 'bin'), { recursive: true }); mkdirSync(join(root, 'home'), { recursive: true });
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    for (const [n, text] of Object.entries(c.bin ?? {})) { writeFileSync(join(root, 'bin', n), text); chmodSync(join(root, 'bin', n), 0o755); }
    const rf = c.repoFiles?.() ?? {};
    if (Object.keys(rf).length) {
      for (const [n, text] of Object.entries(rf)) { const f = join(repo, n); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text); }
      spawnSync('git', ['-C', repo, 'add', '-A', ...Object.keys(rf)]);
      spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'files']);
    }
    c.setup?.(repo);
    for (const w of c.wt ?? []) mkdirSync(`${repo}-team/${w}`, { recursive: true });
    if (who === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    for (const [n, text] of Object.entries(c.files?.() ?? {})) {
      const f = join(repo, '.team', n); mkdirSync(join(f, '..'), { recursive: true });
      if (text.startsWith('-> ')) symlinkSync(text.slice(3), f); else writeFileSync(f, text);
    }
    const e: Record<string, string | undefined> = { ...process.env, LC_ALL: 'C', PATH: `${root}/bin:${process.env.PATH}`, HOME: join(root, 'home'), XDG_CACHE_HOME: join(root, 'home/.cache'),
      SQUAD_HEAVY_DIR: join(root, 'heavy'), MOCK_LOG: join(root, 'log'), HERDR_ENV: '1', NO_COLOR: '1', TEAM_ROLE: c.role, ...c.env };
    if (c.role === undefined) delete e.TEAM_ROLE;
    const r = who === 'bash'
      ? spawnSync('bash', [SQUAD, ...c.args], { cwd: repo, encoding: 'latin1', env: e, input: c.stdin ?? '' })
      : spawnSync('node', [c.program ?? TS, ...c.args], { cwd: repo, encoding: 'latin1', env: e, input: c.stdin ?? '' });
    if (c.settle) {
      let last = '', still = 0;
      for (let i = 0; i < 300 && still < 20; i++) {
        const n = [join(root, 'log'), join(repo, '.team/events.log')].map((f) => (existsSync(f) ? readFileSync(f).length : 0)).join(' ');
        still = n === last ? still + 1 : 0; last = n;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      }
    }
    const herdr = existsSync(join(root, 'log')) ? norm(herdrLog(readFileSync(join(root, 'log'), 'latin1'))) : '';
    const all = readFileSync(join(repo, '.team/events.log'), 'latin1').split('\n').filter((l) => l !== '');
    const events = all.slice(log.split('\n').filter((l) => l !== '').length).map((l) => norm(l.slice(20)));
    return { code: r.status, out: norm(r.stdout), err: norm(r.stderr), herdr, events, kept: [...walk(join(repo, '.team')), ...(c.probe ? [norm(c.probe(repo))] : [])] };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); rmSync(`${repo}-team`, { recursive: true, force: true }); }
}

// runs every case in both programs and returns how many events and herdr calls bash made (a test that is not empty)
export function compare(cases: Record<string, Case>, conf: string, assert: typeof import('node:assert/strict')): { effects: number; refused: number } {
  let effects = 0, refused = 0;
  for (const [name, c] of Object.entries(cases).filter(([n]) => n.includes(process.env.ONLY ?? ''))) { // ONLY: a part of the case names, to run fewer
    const b = run('bash', c, conf);
    const t = run('ts', c, conf);
    assert.equal(t.code, b.code, `${name}: exit`);
    const set = (x: string): string => (c.unordered ? x.split('\n').sort().join('\n') : x);
    assert.equal(set(t.out), set(b.out), `${name}: output`);
    // known limits of 048b: herdr's own error text, and a shell error of bash's own (its script and line), squad-ts does not print
    const own = (x: string): string => x.split('\n').filter((l) => !l.startsWith('{"error"') && !/\/bin\/squad: line [0-9]+: /.test(l)).join('\n');
    assert.equal(own(t.err), own(b.err), `${name}: errors`);
    assert.equal(set(t.herdr), set(b.herdr), `${name}: herdr calls`);
    assert.deepEqual(t.events, b.events, `${name}: events`);
    assert.deepEqual(t.kept, b.kept, `${name}: files`);
    effects += b.events.length + (b.herdr.match(/agent prompt |notification show /g) ?? []).length;
    if (b.code !== 0) refused++;
  }
  return { effects, refused };
}
