// Decision 3 (12 Dec 2026): a team names the program that runs it, `.team/.runtime`, a symbolic link to `squad-ts`; no
// link is a team of bash. `squad-ts` changes only a team of `squad-ts`: on any other team its commands that change
// something exit 1 before they touch a file, the lock, git or herdr. `state` reads every team.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, lstatSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { TS, sh, team, type Team } from './mergeteam.ts';
import { teamRepo } from './bashlib.ts';

// every file of the team folder, the refs and the worktree's files, and herdr's calls: one hash
function snapshot(t: Team): string {
  const h = createHash('sha256');
  const walk = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n); const s = lstatSync(p);
      h.update(`${p}\0`);
      if (s.isDirectory()) walk(p); else if (s.isFile()) h.update(readFileSync(p));
    }
  };
  walk(join(t.repo, '.team'));
  h.update(sh(t.repo, t.env, 'git', 'for-each-ref'));
  h.update(sh(t.I, t.env, 'git', 'status', '--porcelain'));
  h.update(existsSync(join(t.root, 'log')) ? readFileSync(join(t.root, 'log')) : '');
  return h.digest('hex');
}

const run = (t: Team, ...a: string[]) => spawnSync('node', [TS, ...a], { cwd: t.repo, env: t.env, encoding: 'latin1', timeout: 30_000 });

const CHANGES: readonly (readonly string[])[] = [['dispatch', 'dev-a', 'T-1'], ['merge', 'CANDIDATE-1'], ['_repair'], ['_queue', 'dev-a', 'T-1']];
const MARKS: readonly { name: string; make: (dir: string) => void; why: RegExp }[] = [
  { name: 'no mark (a team of bash)', make: () => {}, why: /^squad: this team runs on squad \(bash\)/ },
  { name: 'a link to another program', make: (d) => symlinkSync('squad-x', join(d, '.runtime')), why: /^squad: this team's mark .*\.runtime/ },
  { name: 'a plain file', make: (d) => writeFileSync(join(d, '.runtime'), 'squad-ts\n'), why: /^squad: this team's mark .*\.runtime/ },
];

for (const m of MARKS) {
  test(`squad-ts changes nothing on a team with ${m.name}`, () => {
    for (const c of CHANGES) {
      const t = team(); m.make(join(t.repo, '.team'));
      const before = snapshot(t);
      const r = run(t, ...c);
      assert.equal(r.status, 1, `${c.join(' ')}: exit (stderr: ${r.stderr})`);
      assert.match(r.stderr, m.why, c.join(' '));
      assert.equal(snapshot(t), before, `${c.join(' ')}: the team, git and herdr are as before`);
      assert.equal(existsSync(join(t.repo, '.team/.lock.db')), false, `${c.join(' ')}: no lock file made`);
      rmSync(t.root, { recursive: true, force: true });
    }
  });
}

test('squad-ts state reads a team of bash, and squad-ts merges on its own team', () => {
  const t = team();
  const s = run(t, 'state', '--check');
  assert.equal(s.status, 0, s.stderr);
  symlinkSync('squad-ts', join(t.repo, '.team/.runtime'));
  const r = run(t, 'merge', 'CANDIDATE-1');
  assert.equal(r.status, 0, r.stderr);
  rmSync(t.root, { recursive: true, force: true });
});

test("a command that squad-ts does not have names bash only on bash's team", () => {
  const t = team();
  assert.match(run(t, '_install-release').stderr, /run it with squad\.$/m);
  symlinkSync('squad-ts', join(t.repo, '.team/.runtime'));
  const r = run(t, '_install-release');
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /run it with squad/);
  rmSync(join(t.repo, '.team/.runtime'));
  symlinkSync('squad-x', join(t.repo, '.team/.runtime')); // an unknown mark: neither program changes the team
  assert.doesNotMatch(run(t, '_install-release').stderr, /run it with squad/, 'unknown mark');
  rmSync(join(t.repo, '.team/.runtime'));
  writeFileSync(join(t.repo, '.team/.runtime'), 'squad-ts\n');
  assert.doesNotMatch(run(t, '_install-release').stderr, /run it with squad/, 'a plain file as the mark');
  rmSync(t.root, { recursive: true, force: true });
});

// git and herdr check the mark by the team folder's bytes: a repository under a non-ASCII path is no way around it
test("squad-ts git and herdr refuse bash's team under a non-ASCII path", () => {
  const repo = teamRepo('seat lead claude lead\n', '', 'café-sqts-');
  try {
    for (const c of [['git', 'commit', '-q', '--allow-empty', '-m', 'x'], ['herdr', 'agent', 'list']]) {
      const r = spawnSync('node', [TS, ...c], { cwd: repo, encoding: 'latin1', timeout: 30_000 });
      assert.equal(r.status, 1, `${c[0]}: exit (stderr: ${r.stderr})`);
      assert.match(r.stderr, /^squad: this team runs on squad \(bash\)/, c[0]!);
    }
    assert.notEqual(spawnSync('git', ['-C', repo, 'rev-parse', '-q', '--verify', 'HEAD']).status, 0, 'no commit made');
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(`${repo}-team`, { recursive: true, force: true }); }
});
