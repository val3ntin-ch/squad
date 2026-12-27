// putFile and bash's put: a link that a seat puts at the place of the temp file is not followed (ticket 061)
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { putFile } from '../src/shell/files.ts';

test('putFile writes the file and leaves alone what a link at its temp file points to (061)', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-'));
  try {
    writeFileSync(join(d, 'owner'), 'mine\n'); symlinkSync('owner', join(d, `.tmp.${process.pid}.f`));
    putFile(join(d, 'f'), 'text\n');
    assert.deepEqual([readFileSync(join(d, 'owner'), 'utf8'), readFileSync(join(d, 'f'), 'utf8'), readdirSync(d).sort()], ['mine\n', 'text\n', ['f', 'owner']]);
    mkdirSync(join(d, 'dir')); assert.throws(() => putFile(join(d, 'dir'), 'x')); assert.deepEqual([readdirSync(join(d, 'dir')), readdirSync(d).sort()], [[], ['dir', 'f', 'owner']], 'a folder at its place: refused, no temp file stays');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('putFile opens no pipe at the place of its temp file (061)', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-'));
  try { // in a process of its own: an opened pipe would wait for ever
    const mod = new URL('../src/shell/files.ts', import.meta.url).href;
    const code = `import { spawnSync } from 'node:child_process'; import { putFile } from '${mod}'; spawnSync('mkfifo', ['.tmp.' + process.pid + '.f']); putFile('f', 'text\\n');`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: d, encoding: 'utf8', timeout: 10_000 });
    assert.equal(r.status, 0, r.stderr); assert.ok(lstatSync(join(d, 'f')).isFile()); assert.deepEqual([readFileSync(join(d, 'f'), 'utf8'), readdirSync(d)], ['text\n', ['f']]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("bash's put opens no link or pipe at its temp file, and replaces a link to a folder at its place (061)", () => {
  const base = readFileSync(new URL('../../src/base.sh', import.meta.url), 'utf8'), put = /^put\(\) \{[\s\S]*?^\}$/m.exec(base)![0];
  for (const perl of ['', 'command() { return 1; }; ']) for (const trap of ['ln -s owner "$t"', 'mkfifo "$t"', 'ln -s out f']) { // the second: a machine without perl
    const d = mkdtempSync(join(tmpdir(), 'sqts-'));
    try {
      writeFileSync(join(d, 'owner'), 'mine\n'); mkdirSync(join(d, 'out'));
      const r = spawnSync('bash', ['-c', `set -euo pipefail\n${put}\nt=.tmp.$$.f; ${trap}; ${perl}put f 'a b' '' '%s\\n'`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
      assert.deepEqual([r.status, r.stderr, readFileSync(join(d, 'owner'), 'utf8'), readdirSync(join(d, 'out')), readdirSync(d).sort().filter((n) => perl === '' || !n.startsWith('.tmp.'))], [0, '', 'mine\n', [], ['f', 'out', 'owner']], trap); // without perl the name is another one, and what lies there stays
      if (perl) assert.equal(readdirSync(d).filter((n) => n.startsWith('.tmp.')).length, trap.includes('$t') ? 1 : 0, trap);
      assert.ok(lstatSync(join(d, 'f')).isFile(), trap); assert.equal(readFileSync(join(d, 'f'), 'utf8'), 'a b\n\n%s\\n\n', trap);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
  for (const perl of ['', 'command() { return 1; }; ']) { const d = mkdtempSync(join(tmpdir(), 'sqts-'));
  try { // a folder at its place: refused, and no temp file is left behind it
    mkdirSync(join(d, 'f'));
    const r = spawnSync('bash', ['-c', `${put}\n${perl}put f x`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
    assert.equal(r.status, 1); assert.deepEqual([readdirSync(join(d, 'f')), readdirSync(d)], [[], ['f']]);
  } finally { rmSync(d, { recursive: true, force: true }); } }
});

test('readPlain reads a plain file, and nothing else, without waiting (061)', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-'));
  try {
    writeFileSync(join(d, 'f'), 'text\n'); symlinkSync('f', join(d, 'link')); mkdirSync(join(d, 'dir')); spawnSync('mkfifo', [join(d, 'pipe')]);
    const mod = new URL('../src/shell/files.ts', import.meta.url).href; // in a process of its own: a read of a pipe would wait for ever
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { readPlain } from '${mod}'; console.log(JSON.stringify(['f', 'link', 'dir', 'pipe', 'none'].map(readPlain)))`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
    assert.equal(r.stdout, '["text\\n","","","",""]\n', r.stderr);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("bash's put without perl makes a file with the mode of every other one (061)", () => {
  const put = /^put\(\) \{[\s\S]*?^\}$/m.exec(readFileSync(new URL('../../src/base.sh', import.meta.url), 'utf8'))![0];
  const d = mkdtempSync(join(tmpdir(), 'sqts-put-'));
  try {
    for (const mask of ['022', '077']) for (const perl of ['', 'command() { return 1; }; ']) {
      const r = spawnSync('bash', ['-c', `${put}\numask ${mask}; ${perl}put f x`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
      assert.deepEqual([r.status, (lstatSync(join(d, 'f')).mode & 0o777).toString(8)], [0, mask === '022' ? '644' : '600'], r.stderr);
    }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("bash's put without perl leaves no temp file when the move fails (061)", () => {
  const put = /^put\(\) \{[\s\S]*?^\}$/m.exec(readFileSync(new URL('../../src/base.sh', import.meta.url), 'utf8'))![0];
  const d = mkdtempSync(join(tmpdir(), 'sqts-put-'));
  try {
    writeFileSync(join(d, 'f'), 'old\n');
    const r = spawnSync('bash', ['-c', `${put}\ncommand() { return 1; }; mv() { return 1; }; put f x`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
    assert.deepEqual([r.status, readFileSync(join(d, 'f'), 'utf8'), readdirSync(d)], [1, 'old\n', ['f']]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("bash's put is silent under a locale that is not installed (061)", () => {
  const put = /^put\(\) \{[\s\S]*?^\}$/m.exec(readFileSync(new URL('../../src/base.sh', import.meta.url), 'utf8'))![0];
  const d = mkdtempSync(join(tmpdir(), 'sqts-put-'));
  try {
    // set inside the shell: bash's own warning about the name is not put's
    const r = spawnSync('bash', ['-c', `${put}\nexport LC_ALL=xx_XX.UTF-8 2>/dev/null; put f 'é x'`], { cwd: d, encoding: 'utf8', timeout: 10_000, env: { PATH: process.env.PATH } });
    assert.equal(r.status, 0, r.stderr); assert.doesNotMatch(r.stderr, /perl/); assert.equal(readFileSync(join(d, 'f'), 'utf8'), 'é x\n');
  } finally { rmSync(d, { recursive: true, force: true }); }
});
