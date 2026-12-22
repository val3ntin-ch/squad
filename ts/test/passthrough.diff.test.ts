// Differential test of squad git and squad herdr (ticket 048e): bash's `squad git|herdr` and squad-ts's on two copies of
// the same team. squad git runs only a Codex seat's git writes, only inside the team, pushes only the integration
// branch and never forces or deletes; squad herdr is herdr bound to the team's session. Compared: exit, stdout,
// stderr, what herdr was called with, the commits and the branches of the repository and of its remote.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const SQ = join(import.meta.dirname, '../../bin/squad');
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t'];

interface Case { args: string[]; conf?: string; setup?: (repo: string) => void; cwd?: (repo: string, other: string) => string; noTeam?: boolean }
interface Out { code: number | null; out: string; err: string; herdr: string; refs: string }

function run(cmd: 'bash' | 'ts', c: Case): Out {
  const repo = teamRepo(c.conf ?? 'seat lead claude lead\n', '');
  const root = mkdtempSync(join(tmpdir(), 'sqts-pt-'));
  const norm = (s: string): string => s.split(repo).join('REPO').split(root).join('ROOT').replace(/\b[0-9a-f]{7,40}\b/g, 'SHA');
  try {
    const g = (...a: string[]) => spawnSync('git', ['-C', repo, ...ID, ...a], { encoding: 'utf8' });
    g('commit', '-q', '--allow-empty', '-m', 'base');
    g('branch', 'team/integration');
    spawnSync('git', ['init', '-q', '--bare', join(root, 'remote.git')]);
    g('remote', 'add', 'origin', join(root, 'remote.git'));
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin/herdr'), `#!/bin/sh\necho "herdr $* sock=\${HERDR_SOCKET_PATH:-}" >>"${join(root, 'log')}"\necho out; echo err >&2\n[ "$1" != fail ] || exit 3\n`);
    chmodSync(join(root, 'bin/herdr'), 0o755);
    if (c.noTeam) rmSync(join(repo, '.team'), { recursive: true, force: true });
    else if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    c.setup?.(repo);
    const other = join(root, 'other'); mkdirSync(other);
    const e = { ...process.env, LC_ALL: 'C', PATH: `${join(root, 'bin')}:${process.env.PATH}`, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: '2026-12-01T10:00:00', GIT_COMMITTER_DATE: '2026-12-01T10:00:00' };
    const cwd = c.cwd?.(repo, other) ?? repo;
    const r = cmd === 'bash' ? spawnSync('bash', [SQ, ...c.args], { cwd, encoding: 'latin1', env: e }) : spawnSync('node', [TS, ...c.args], { cwd, encoding: 'latin1', env: e });
    const refs = ['for-each-ref', '--format=%(refname) %(subject)'];
    const state = `${g(...refs).stdout}remote:\n${spawnSync('git', ['-C', join(root, 'remote.git'), ...refs], { encoding: 'utf8' }).stdout}status:\n${g('status', '--porcelain').stdout}`;
    return { code: r.status, out: norm(r.stdout), err: norm(r.stderr), herdr: existsSync(join(root, 'log')) ? norm(readFileSync(join(root, 'log'), 'latin1')) : '', refs: norm(state) };
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(`${repo}-team`, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
}

test('squad git and squad herdr: squad-ts does what bash does', () => {
  const cases: Record<string, Case> = {
    'herdr: the call, its output and exit code': { args: ['herdr', 'agent', 'list'] },
    "herdr: the team's socket": { args: ['herdr', 'fail', 'x y'], setup: (r) => writeFileSync(join(r, '.team/herdr.sock'), '/tmp/h.sock\n') },
    'git: add and commit': { args: ['git', 'commit', '-q', '--allow-empty', '-m', 'a change'] },
    'git: add a file': { args: ['git', 'add', 'new.txt'], setup: (r) => writeFileSync(join(r, 'new.txt'), 'x\n') },
    'git: a failing git passes its exit code on': { args: ['git', 'switch', 'no-such-branch'] },
    'git: a read is not allowed': { args: ['git', 'status'] },
    'git: nothing': { args: ['git'] },
    'git: delete a branch': { args: ['git', 'branch', '-D', 'team/integration'] },
    'git: refused: delete, joined with force': { args: ['git', 'branch', '-Df', 'team/integration'] },
    'git: refused: delete, the option cut short': { args: ['git', 'branch', '--del', 'team/integration'] },
    'git: refused: rename with force': { args: ['git', 'branch', '-qM', 'team/integration', 'x'] },
    'git: refused: move a branch by force': { args: ['git', 'branch', '-qf', 'team/integration', 'HEAD~0'] },
    'git: refused: force cut short': { args: ['git', 'branch', '--forc', 'team/integration', 'HEAD'] },
    'git: refused: switch resets a branch': { args: ['git', 'switch', '-C', 'team/integration'] },
    'git: refused: switch, joined': { args: ['git', 'switch', '-qf', 'team/integration'] },
    'git: refused: switch throws changes away': { args: ['git', 'switch', '--discard-changes', 'team/integration'] },
    'git: refused: switch throws changes away, cut short': { args: ['git', 'switch', '--di', 'team/integration'] },
    'git: refused: delete after a value that looks like the end of options': { args: ['git', 'branch', '--format', '--', '-D', 'team/integration'] },
    'git: refused: force after a value that looks like the end of options': { args: ['git', 'switch', '--conflict', '--', '-f', 'team/integration'] },
    'git: branch sorted, newest first': { args: ['git', 'branch', '--sort=-committerdate'] },
    'git: refused: a rebase that replays by force': { args: ['git', 'rebase', '--no-ff', 'HEAD'] },
    'git: refused: a command of rebase after two values': { args: ['git', 'rebase', '--keep-base', '-X', '-X', '-x', 'true', 'HEAD'] },
    'git: refused: add, joined': { args: ['git', 'add', '-vf', '.'] },
    'git: force that git itself refuses': { args: ['git', 'stash', 'push', '-m', 'x', '-f'] },
    'git: a message that names -f': { args: ['git', 'commit', '-q', '--allow-empty', '-m', 'drop -f from the script'] },
    'git: a message that is an option': { args: ['git', 'commit', '-q', '--allow-empty', '-m', '-f'] },
    'git: a message in the same word, with an f': { args: ['git', 'commit', '-q', '--allow-empty', '-mfix it'] },
    'git: a new branch': { args: ['git', 'branch', 'feature'] },
    'git: force': { args: ['git', 'switch', '-f', 'team/integration'] },
    'git: refused: rebase runs a command': { args: ['git', 'rebase', '--exec', 'git branch -D x', 'HEAD'] },
    'git: refused: rebase runs a command, joined': { args: ['git', 'rebase', '-qx', 'true', 'HEAD'] },
    'git: refused: a command of rebase after a value that looks like the end of options': { args: ['git', 'rebase', '--strategy', '--', '--exec', 'true', 'HEAD'] },
    'git: refused: force after a value that looks like the end of options (rebase)': { args: ['git', 'rebase', '--strategy-option', '--', '-f', 'HEAD'] },
    'git: refused: a command of rebase after a value that looks like an option with a value': { args: ['git', 'rebase', '--strategy', '--message', '--exec', 'true', 'HEAD'] },
    'git: refused: the same with a short option': { args: ['git', 'rebase', '--strategy-option', '-s', '-x', 'true', 'HEAD'] },
    'git: refused: delete after a value that looks like an option with a value': { args: ['git', 'branch', '--format', '-u', '-D', 'team/integration'] },
    'git: a message, then a path named as an option': { args: ['git', 'commit', '-q', '-m', 'x', '--', '-f'], setup: (r) => { writeFileSync(join(r, '-f'), 'x\n'); spawnSync('git', ['-C', r, 'add', '--', '-f']); } },
    'git: refused: stash export writes a branch': { args: ['git', 'stash', 'export', '--to-ref', 'refs/heads/team/integration'] },
    'git: refused: rebase moves other branches': { args: ['git', 'rebase', '--update-refs', 'HEAD'] },
    'git: refused: stash clear': { args: ['git', 'stash', 'clear'] },
    'git: force with lease': { args: ['git', 'rebase', '--force-with-lease=x'] },
    'git: push with arguments': { args: ['git', 'push', 'origin', 'main'] },
    'git: push from another branch': { args: ['git', 'push'] },
    'git: push of the integration branch': { args: ['git', 'push'], setup: (r) => spawnSync('git', ['-C', r, 'switch', '-q', 'team/integration']) },
    'git: push when the base is main': { args: ['git', 'push'], conf: 'seat lead claude lead\nbase main\n' },
    'git: push when the base is main, then a base line with no text (bash keeps main)': { args: ['git', 'push'], conf: 'seat lead claude lead\nbase main\nbase\n' },
    'git: push when team.conf does not load': { args: ['git', 'push'], conf: 'seat lead claude lead\nplan maybe\n' },
    'git: from a worktree of the team': { args: ['git', 'commit', '-q', '--allow-empty', '-m', 'in the worktree'], setup: (r) => spawnSync('git', ['-C', r, 'worktree', 'add', '-q', `${r}-team/dev-a`, '-b', 'dev-a']), cwd: (r) => `${r}-team/dev-a` },
    "git: from a worktree that is not the team's": { args: ['git', 'commit', '-q', '--allow-empty', '-m', 'outside'], cwd: (r, other) => { spawnSync('git', ['-C', r, 'worktree', 'add', '-q', `${other}/w`, '-b', 'elsewhere']); return `${other}/w`; } },
    'git: a repository with no team': { args: ['git', 'add', '.'], noTeam: true },
  };
  let ran = 0;
  for (const [name, c] of Object.entries(cases)) {
    const b = run('bash', c);
    const t = run('ts', c);
    assert.equal(t.code, b.code, `${name}: exit`);
    assert.equal(t.out, b.out, `${name}: stdout`);
    assert.equal(t.err, b.err, `${name}: stderr`);
    assert.equal(t.herdr, b.herdr, `${name}: herdr`);
    assert.equal(t.refs, b.refs, `${name}: the repository`);
    if (name.startsWith('git: refused: ')) assert.match(t.err, / is not allowed/, `${name}: refused by squad, not by git`);
    if (name.startsWith('git: a message')) assert.equal(t.code, 0, `${name}: ${t.err}`);
    if (b.code === 0) ran++;
  }
  assert.ok(ran >= 5, `bash ran ${ran} of them`); // the test is not empty
});

test('squad herdr stopped by a signal: the program it runs ends too', async () => {
  const repo = teamRepo('seat lead claude lead\n', ''), bin = `${repo}-bin`;
  try {
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    mkdirSync(bin); writeFileSync(join(bin, 'herdr'), `#!/bin/sh\necho $$ >'${bin}/pid'\nexec sleep 30\n`); chmodSync(join(bin, 'herdr'), 0o755);
    const c = spawn(process.execPath, [TS, 'herdr', 'agent', 'wait'], { cwd: repo, stdio: 'ignore', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    const ended = new Promise<number | null>((r) => c.on('exit', (code) => r(code)));
    for (let i = 0; i < 100 && !(existsSync(join(bin, 'pid')) && readFileSync(join(bin, 'pid'), 'utf8').includes('\n')); i++) await new Promise((r) => setTimeout(r, 100));
    const pid = Number(readFileSync(join(bin, 'pid'), 'utf8'));
    c.kill('SIGTERM');
    assert.equal(await ended, 143);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'no orphan');
  } finally { for (const d of [repo, bin, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
});
