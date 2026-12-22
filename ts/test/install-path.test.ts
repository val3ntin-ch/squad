// squad-ts installed under a non-ASCII path (ticket 048e, CodeRabbit): the templates and presets are found, and the
// team files name the program by its real path's bytes, as bash's do.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, writeFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SRC = resolve(import.meta.dirname, '../..');

// the detached shell of 'up' and its squad-ts: their process group (the stand-in herdr records it), not this test's own
function stopGroups(root: string): void {
  const mine = spawnSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).stdout.trim();
  const groups = existsSync(join(root, 'groups')) ? [...new Set(readFileSync(join(root, 'groups'), 'utf8').split(/\s+/).filter((g) => /^[0-9]+$/.test(g) && g !== mine))] : [];
  for (const g of groups) { try { process.kill(-Number(g), 'SIGKILL'); } catch { /* gone */ } }
}

test('squad-ts under a non-ASCII install path: presets, init, feedback', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-inst-')));
  try {
    const home = join(root, "café o'neil-squad"), prog = join(home, 'ts/dist/squad-ts.mjs');
    mkdirSync(join(home, 'ts/dist'), { recursive: true });
    copyFileSync(join(SRC, 'ts/dist/squad-ts.mjs'), prog);
    for (const d of ['templates', 'presets']) symlinkSync(join(SRC, d), join(home, d));
    const repo = join(root, 'repo'); mkdirSync(join(root, 'h'));
    spawnSync('git', ['init', '-q', repo]);
    const env = { ...process.env, LC_ALL: 'C', HOME: join(root, 'h'), XDG_CONFIG_HOME: '' };
    delete (env as Record<string, unknown>).SQUAD_HOME; delete (env as Record<string, unknown>).SQUAD_PRESETS;
    const run = (...a: string[]) => spawnSync(process.execPath, [prog, ...a], { cwd: repo, env, encoding: 'utf8' });
    const p = run('presets');
    assert.equal(p.status, 0, p.stderr); assert.match(p.stdout, /seats/, 'the presets are listed');
    const i = run('init');
    assert.equal(i.status, 0, `init: ${i.stderr}`);
    assert.ok(readFileSync(join(repo, '.team/PROTOCOL.md'), 'utf8').includes(`'${prog.replace("'", "'\\''")}' done `), 'the protocol names the program by its path, quoted for a shell');
    assert.ok(readFileSync(join(repo, '.team/roles/lead.md'), 'utf8').length > 0, 'a role file');
    rmSync(join(repo, '.team/FEEDBACK.md'), { force: true }); // feedback copies it again from the templates
    const f = run('feedback', 'a note');
    assert.equal(f.status, 0, `feedback: ${f.stderr}`);
    assert.ok(readFileSync(join(repo, '.team/FEEDBACK.md'), 'utf8').includes('a note'), 'feedback wrote its note');
    // up from outside herdr starts the team in a detached shell: the program's path reaches it whole (a quote, its bytes)
    const bin = join(root, 'bin'); mkdirSync(bin);
    writeFileSync(join(bin, 'herdr'), `#!/bin/sh\nps -o pgid= -p $$ >>"${join(root, 'groups')}"\necho "$*" >>"${join(root, 'herdr.log')}"\nif [ "$1 $2" = "workspace list" ]; then n=$(cat "${join(root, 'n')}" 2>/dev/null || echo 0); echo $((n + 1)) >"${join(root, 'n')}"; [ "$n" -ge 1 ] || exit 1; fi\necho '{"result":{}}'\n`);
    chmodSync(join(bin, 'herdr'), 0o755);
    const u = spawnSync(process.execPath, [prog, 'up'], { cwd: repo, env: { ...env, PATH: `${bin}:${process.env.PATH}`, SQUAD_NO_ATTACH: '1', HERDR_ENV: '' }, encoding: 'utf8' });
    assert.equal(u.status, 0, `up: ${u.stderr}`);
    const log = join(repo, '.team/up.log');
    const end = Date.now() + 30_000;
    const calls = (): string[] => (existsSync(join(root, 'herdr.log')) ? readFileSync(join(root, 'herdr.log'), 'utf8') : '').split('\n').filter((l) => l !== '');
    const before = calls().length; // up's own calls; then the detached shell's wait and squad-ts up's calls
    while (Date.now() < end && calls().length < before + 3) spawnSync('sleep', ['0.5']);
    const up = existsSync(log) ? readFileSync(log, 'utf8') : '';
    assert.doesNotMatch(up, /unterminated|not found|Cannot find|No such file|Syntax error/i, `the detached shell ran the program: ${up}`);
    assert.ok(calls().slice(before).some((l) => l !== 'workspace list'), `squad-ts up called herdr from the detached shell: ${up} / herdr: ${readFileSync(join(root, 'herdr.log'), 'utf8')}`);
    // herdr's config is TOML: the backslash of the quoted path is escaped in its string
    const ui = spawnSync(process.execPath, [prog, 'ui-setup'], { cwd: repo, env: { ...env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert.equal(ui.status, 0, `ui-setup: ${ui.stderr}`);
    assert.ok(readFileSync(join(root, 'h/.config/herdr/config.toml'), 'utf8').includes(`'${prog.replace("'", "'\\\\''")}' herdr-line"`), 'the path in the TOML string');
  } finally { stopGroups(root); rmSync(root, { recursive: true, force: true }); }
});

// a symbolic link to squad-ts on PATH (as install.sh --link puts one for bash's squad): it follows it to its folder, as bash does
test('squad-ts run through a symbolic link finds its presets and templates', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-link-')));
  try {
    const home = join(root, 'share'), prog = join(home, 'ts/dist/squad-ts.mjs'), link = join(root, 'bin/squad-ts');
    mkdirSync(join(home, 'ts/dist'), { recursive: true }); mkdirSync(join(root, 'bin'));
    copyFileSync(join(SRC, 'ts/dist/squad-ts.mjs'), prog);
    for (const d of ['templates', 'presets']) symlinkSync(join(SRC, d), join(home, d));
    symlinkSync(prog, link);
    const repo = join(root, 'repo'); mkdirSync(join(root, 'h'));
    spawnSync('git', ['init', '-q', repo]);
    const env = { ...process.env, LC_ALL: 'C', HOME: join(root, 'h'), XDG_CONFIG_HOME: '' };
    delete (env as Record<string, unknown>).SQUAD_HOME; delete (env as Record<string, unknown>).SQUAD_PRESETS;
    const run = (...a: string[]) => spawnSync(process.execPath, [link, ...a], { cwd: repo, env, encoding: 'utf8' });
    const p = run('presets');
    assert.equal(p.status, 0, p.stderr); assert.match(p.stdout, /default/, 'the presets are listed');
    const i = run('init');
    assert.equal(i.status, 0, `init: ${i.stderr}`);
    assert.ok(readFileSync(join(repo, '.team/PROTOCOL.md'), 'utf8').includes(prog), 'the protocol names the real path, as bash names $SQUAD_HOME/bin/squad');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// a release (ticket 040): every path squad gives away is <share>/current/..., which stays when a new release is installed
test('squad-ts in a release folder names <share>/current, as bash names <share>/current/bin/squad', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-rel-')));
  try {
    const share = join(root, 'share'), rel = join(share, 'v9.9.9');
    mkdirSync(join(rel, 'ts/dist'), { recursive: true });
    copyFileSync(join(SRC, 'ts/dist/squad-ts.mjs'), join(rel, 'ts/dist/squad-ts.mjs'));
    for (const d of ['templates', 'presets']) symlinkSync(join(SRC, d), join(rel, d));
    writeFileSync(join(rel, '.tag'), 'v9.9.9\n');
    symlinkSync('v9.9.9', join(share, 'current'));
    const repo = join(root, 'repo'); mkdirSync(join(root, 'h'));
    spawnSync('git', ['init', '-q', repo]);
    const env = { ...process.env, LC_ALL: 'C', HOME: join(root, 'h'), XDG_CONFIG_HOME: '' };
    delete (env as Record<string, unknown>).SQUAD_HOME; delete (env as Record<string, unknown>).SQUAD_PRESETS;
    const i = spawnSync(process.execPath, [join(share, 'current/ts/dist/squad-ts.mjs'), 'init'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(i.status, 0, `init: ${i.stderr}`);
    const p = readFileSync(join(repo, '.team/PROTOCOL.md'), 'utf8');
    assert.ok(p.includes(join(share, 'current/ts/dist/squad-ts.mjs')), 'the protocol names <share>/current');
    assert.ok(!p.includes(join(rel, 'ts/dist')), 'and not the release folder itself');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
