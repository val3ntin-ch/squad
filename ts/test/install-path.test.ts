// squad-ts installed under a non-ASCII path (ticket 048e, CodeRabbit): the templates and presets are found, and the
// team files name the program by its real path's bytes, as bash's do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SRC = resolve(import.meta.dirname, '../..');

test('squad-ts under a non-ASCII install path: presets, init, feedback', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-inst-')));
  try {
    const home = join(root, 'café-squad'), prog = join(home, 'ts/dist/squad-ts.mjs');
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
    assert.ok(readFileSync(join(repo, '.team/PROTOCOL.md'), 'utf8').includes(prog), 'the protocol names the program by its path');
    assert.ok(readFileSync(join(repo, '.team/roles/lead.md'), 'utf8').length > 0, 'a role file');
    rmSync(join(repo, '.team/FEEDBACK.md'), { force: true }); // feedback copies it again from the templates
    const f = run('feedback', 'a note');
    assert.equal(f.status, 0, `feedback: ${f.stderr}`);
    assert.ok(readFileSync(join(repo, '.team/FEEDBACK.md'), 'utf8').includes('a note'), 'feedback wrote its note');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
