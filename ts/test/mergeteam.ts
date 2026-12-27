// The team of the merge tests (ticket 048c): CANDIDATE-1 (T-1 and T-2, approved by the lead) built by bash's own
// `squad candidate` with fixed git dates, so every copy has the same commits; the runner's receipt is written here
// (`squad heavy` takes a machine-wide lock) and the tester's PASS names its build.
import './env.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const BASH = join(here, '../../bin/squad');
export const TS = join(here, '../dist/squad-ts.mjs');
const HERDR = (() => {
  const m = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(here, '../../test/smoke.sh'), 'utf8'));
  assert.ok(m, 'test/smoke.sh has its herdr stand-in');
  return `${m[1]}\n`;
})();
const GIT_ENV = {
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_AUTHOR_DATE: '2026-12-07T10:00:00Z', GIT_COMMITTER_DATE: '2026-12-07T10:00:00Z', GIT_CONFIG_NOSYSTEM: '1',
};
export const D = '2026-12-07 09:00:00';

export interface Team { readonly root: string; readonly repo: string; readonly I: string; readonly env: NodeJS.ProcessEnv }

export function sh(cwd: string, env: NodeJS.ProcessEnv, cmd: string, ...args: string[]): string {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'latin1' });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
const hash = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

// The mark of a team of squad-ts (decision 3): squad-ts changes only such a team
export function tsTeam<T extends { repo: string }>(t: T): T { symlinkSync('squad-ts', join(t.repo, '.team/.runtime')); return t; }

// A team whose CANDIDATE-1 (T-1 and T-2, approved by the lead) is built, run (one check, passed) and passed by the tester
export function team(conf = ''): Team {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-merge-')));
  const repo = join(root, 'repo'); const I = join(root, 'repo-team/integration');
  mkdirSync(join(root, 'bin')); mkdirSync(join(root, 'home'));
  writeFileSync(join(root, 'bin/herdr'), HERDR); chmodSync(join(root, 'bin/herdr'), 0o755);
  const env = { ...process.env, ...GIT_ENV, PATH: `${root}/bin:${process.env.PATH}`, HOME: join(root, 'home'), MOCK_LOG: join(root, 'log'), TEAM_ROLE: '', LC_ALL: 'C' };
  const git = (cwd: string, ...a: string[]) => sh(cwd, env, 'git', ...a);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'a\n'); git(repo, 'add', 'a.txt'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'branch', 'team/integration');
  git(repo, 'worktree', 'add', '-q', I, 'team/integration');
  const heads: Record<string, string> = {};
  for (const t of ['T-1', 'T-2']) {
    git(repo, 'switch', '-q', '-c', `task/${t}`, 'team/integration');
    writeFileSync(join(repo, `${t}.txt`), `${t}\n`); if (t === 'T-2') writeFileSync(join(repo, 'a.txt'), 'a2\n');
    git(repo, 'add', '-u'); git(repo, 'add', `${t}.txt`); git(repo, 'commit', '-qm', t);
    heads[t] = git(repo, 'rev-parse', 'HEAD');
  }
  git(repo, 'switch', '-q', 'main');
  const team = join(repo, '.team');
  mkdirSync(join(team, 'tasks'), { recursive: true });
  writeFileSync(join(repo, '.git/info/exclude'), '.team/\n', { flag: 'a' });
  writeFileSync(join(team, 'team.conf'), `seat lead claude lead\nseat dev-a claude dev\nseat tester codex tester\n${conf}`);
  writeFileSync(join(team, 'events.log'), Object.entries(heads).map(([t, h]) => `${D} lead ${t} APPROVE head=${h}\n`).join(''));
  writeFileSync(join(team, 'tasks/CANDIDATE-1.md'), '# CANDIDATE-1\n## Acceptance\n| # | Check |\n|---|---|\n| 1 | the suite passes |\n');
  writeFileSync(join(team, 'tasks/CANDIDATE-1.checks'), 'true\n');
  sh(repo, env, 'bash', BASH, 'candidate', 'CANDIDATE-1', 'T-1', 'T-2');
  const rec = join(team, 'candidates/CANDIDATE-1');
  const sha = /^sha=(.*)$/m.exec(readFileSync(rec, 'latin1'))![1]!;
  mkdirSync(join(team, 'receipts/CANDIDATE-1'), { recursive: true });
  writeFileSync(join(team, 'receipts/CANDIDATE-1/receipt'), `build=${hash(rec)}\nsha=${sha}\nchecks=${hash(join(team, 'tasks/CANDIDATE-1.checks'))}\nsteps=1\nstep1=0\n`);
  appendFileSync(join(team, 'events.log'), `${D} tester CANDIDATE-1 PASS build=${hash(rec)}\n`);
  return { root, repo, I, env };
}

