// Differential test of a team's setup commands (ticket 048e): bash's bin/squad and squad-ts, `init`, `new`,
// `update-conf`, `config`, `presets` and `_render`, on two copies of the same repository with the real templates and
// presets. A team that squad-ts sets up gets the mark .team/.runtime -> squad-ts (decision 3; left out of the files
// compared, and checked by itself). squad-ts names itself where bash names bin/squad: those paths are compared as PROG.
// bash 5.2 and later expand the ~ of init's "(from ~/...)" back to the home folder (bash 3.2 does not; squad-ts writes
// ~): the home folder is compared as ~. Compared: exit, stdout, stderr, the team's files, the repository's git exclude file, the user's default team.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HOME_WT = resolve(import.meta.dirname, '../..');
const SQ = join(HOME_WT, 'bin/squad');

interface Case { steps: string[][]; files?: Record<string, string>; conf?: string; home?: Record<string, string>; cwd?: string }
interface Out { code: (number | null)[]; out: string; err: string; files: string[]; mark: string }

function walk(root: string, d = ''): string[] {
  const p = join(root, d);
  if (!existsSync(p)) return [];
  return readdirSync(p).sort().flatMap((n) => {
    const r = d === '' ? n : `${d}/${n}`;
    if (r === '.runtime' || r.endsWith('.lock') || r === '.lock.db') return [];
    const st = lstatSync(join(root, r));
    if (st.isSymbolicLink()) return [`${r} -> ${readlinkSync(join(root, r))}`];
    if (st.isDirectory()) return [`${r}/`, ...walk(root, r)];
    return [`${r}: ${readFileSync(join(root, r), 'latin1')}`];
  });
}

function run(cmd: 'bash' | 'ts', c: Case): Out {
  const root = mkdtempSync(join(tmpdir(), 'sqts-init-'));
  const repo = join(root, 'proj');
  const norm = (s: string): string => s.replaceAll(cmd === 'ts' ? 'run: squad-ts permissions' : 'run: squad permissions', 'PERMISSIONS').replaceAll(`${process.execPath} ${TS}`, 'PROG').replaceAll(SQ, 'PROG').replaceAll(repo, 'REPO').replaceAll(`${root}/home/`, '~/').replaceAll(root, 'ROOT')
    .replace(/on [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}/g, 'on DATE');
  try {
    mkdirSync(join(root, 'home'));
    for (const [n, t] of Object.entries(c.home ?? {})) { const f = join(root, 'home', n); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, t); }
    spawnSync('git', ['init', '-q', repo]);
    for (const [n, t] of Object.entries(c.files ?? {})) { const f = join(repo, n); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, t); }
    if (c.conf !== undefined) { mkdirSync(join(repo, '.team'), { recursive: true }); writeFileSync(join(repo, '.team/team.conf'), c.conf); if (cmd === 'ts') symlinkSync('squad-ts', join(repo, '.team/.runtime')); }
    const e = { ...process.env, LC_ALL: 'C', HOME: join(root, 'home'), XDG_CONFIG_HOME: '', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    const code: (number | null)[] = []; let out = '', err = '';
    for (const s of c.steps) {
      const r = cmd === 'bash' ? spawnSync('bash', [SQ, ...s], { cwd: c.cwd === 'root' ? root : repo, encoding: 'latin1', env: e })
        : spawnSync('node', [TS, ...s], { cwd: c.cwd === 'root' ? root : repo, encoding: 'latin1', env: e });
      code.push(r.status); out += r.stdout; err += r.stderr;
    }
    const top = existsSync(join(root, 'new1')) ? join(root, 'new1') : repo;
    let mark = ''; try { mark = readlinkSync(join(top, '.team/.runtime')); } catch { /* no mark */ } // a link to a name, not a file: existsSync follows it
    const exclude = existsSync(join(top, '.git/info/exclude')) ? readFileSync(join(top, '.git/info/exclude'), 'latin1') : '';
    const files = [...walk(join(top, '.team')), `exclude: ${exclude}`, ...walk(join(root, 'home/.config')).map((x) => `config/${x}`)].map(norm);
    return { code, out: norm(out), err: norm(err), files, mark };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('the setup commands: squad-ts does what bash does', () => {
  const small = '# preset: small\nseat lead claude lead - --model x\nseat dev-a claude dev -\n';
  const cases: Record<string, Case> = {
    'init: the default preset': { steps: [['init']] },
    'init --preset small, and a lock file names the setup': { steps: [['init', '--preset', 'small']], files: { 'package-lock.json': '{}' } },
    'init --preset=large': { steps: [['init', '--preset=large']] },
    'init from the user default team': { steps: [['init']], home: { '.config/squad/team.conf': '# mine\nseat lead claude lead\nseat dev-a codex dev\n' } },
    'init twice: the second keeps every file': { steps: [['init'], ['init']] },
    'init --preset with no name': { steps: [['init', '--preset']] },
    'init --preset nosuch': { steps: [['init', '--preset', 'nosuch']] },
    'init --what': { steps: [['init', '--what']] },
    'update-conf: no mark, a codex reviewer and a claude observer': { steps: [['update-conf']], conf: 'seat lead claude lead\nseat dev-a claude dev\nseat dev-b claude dev\nseat rev codex reviewer dev-a  # hers\nseat obs claude observer\n' },
    'update-conf: the small preset, nothing missing but the settings': { steps: [['update-conf']], conf: small },
    'update-conf: upgrade off': { steps: [['update-conf']], conf: `${small}upgrade off\n` },
    'update-conf: a preset squad does not have': { steps: [['update-conf']], conf: '# preset: gone\nseat lead claude lead\n' },
    'update-conf: everything there': { steps: [['update-conf'], ['update-conf']], conf: small },
    'update-conf: a team.conf that does not load': { steps: [['update-conf']], conf: '# preset: small\nseat lead claude boss\n' },
    'presets': { steps: [['presets']] },
    'config: no default team yet, then again': { steps: [['config'], ['config']] },
    'config --preset large': { steps: [['config', '--preset', 'large']], home: { '.config/squad/team.conf': 'old\n' } },
    'new: a project': { steps: [['new', 'new1', '--preset', 'small']], cwd: 'root' },
    'new: the folder exists': { steps: [['new', 'proj']], cwd: 'root' },
    'new: no folder': { steps: [['new']], cwd: 'root' },
    '_render after init': { steps: [['init', '--preset', 'small'], ['_render']] },
  };
  let created = 0;
  for (const [name, c] of Object.entries(cases)) {
    const b = run('bash', c);
    const t = run('ts', c);
    assert.deepEqual(t.code, b.code, `${name}: exit`);
    assert.equal(t.out, b.out, `${name}: stdout`);
    assert.equal(t.err, b.err, `${name}: stderr`);
    assert.deepEqual(t.files, b.files, `${name}: files`);
    if (c.steps[0]![0] === 'init' && b.code[0] === 0) assert.equal(t.mark, 'squad-ts', `${name}: squad-ts marks the team it set up`);
    created += (b.out.match(/ created /g) ?? []).length;
  }
  assert.ok(created >= 20, `bash created ${created} files`); // the test is not empty
});

test('squad-ts init refuses a team of bash', () => {
  const root = mkdtempSync(join(tmpdir(), 'sqts-init-'));
  try {
    spawnSync('git', ['init', '-q', root]);
    mkdirSync(join(root, '.team')); writeFileSync(join(root, '.team/team.conf'), 'seat lead claude lead\n');
    const r = spawnSync('node', [TS, 'init'], { cwd: root, encoding: 'latin1', env: { ...process.env, HOME: root } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /runs on squad \(bash\)/);
    assert.deepEqual(readdirSync(join(root, '.team')), ['team.conf']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
