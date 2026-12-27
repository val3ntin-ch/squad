// putFile and bash's put: a link that a seat puts at the place of the temp file is not followed (ticket 061)
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { putFile } from '../src/shell/files.ts';

// what a seat can put where the temp file was when its name had only the process number: a link, a pipe, a folder
const PLANTS = ['ln -s owner "$t"', 'mkfifo "$t"', 'mkdir "$t"'];

// a function of bash's base.sh, with the time limit that it uses
const fn = (name: string): string => ['soon', name].map((n) => new RegExp(`^${n}\\(\\) \\{[\\s\\S]*?^\\}$`, 'm').exec(readFileSync(new URL('../../src/base.sh', import.meta.url), 'utf8'))?.[0] ?? '').join('\n');

test('putFile writes the file whatever lies at a name of its process number (061)', () => {
  for (const plant of PLANTS) {
    const d = mkdtempSync(join(tmpdir(), 'sqts-'));
    try { // in a process of its own: an opened pipe would wait for ever
      writeFileSync(join(d, 'owner'), 'mine\n');
      const mod = new URL('../src/shell/files.ts', import.meta.url).href;
      const code = `import { spawnSync } from 'node:child_process'; import { putFile } from '${mod}'; spawnSync('sh', ['-c', 't=$1; ${plant}', 'x', '.tmp.' + process.pid + '.f']); putFile('f', 'text\\n');`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: d, encoding: 'utf8', timeout: 10_000 });
      assert.equal(r.status, 0, `${plant}: ${r.stderr}`); assert.ok(lstatSync(join(d, 'f')).isFile());
      assert.deepEqual([readFileSync(join(d, 'f'), 'utf8'), readFileSync(join(d, 'owner'), 'utf8'), readdirSync(d).length], ['text\n', 'mine\n', 3], plant);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});

test('putFile refuses a folder at its place, and leaves no temp file (061)', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-'));
  try { mkdirSync(join(d, 'dir')); assert.throws(() => putFile(join(d, 'dir'), 'x')); assert.deepEqual([readdirSync(join(d, 'dir')), readdirSync(d)], [[], ['dir']]); } finally { rmSync(d, { recursive: true, force: true }); }
});

test("bash's put opens no link or pipe at its temp file, and replaces a link to a folder at its place (061)", () => {
  const put = fn('put');
  for (const perl of ['', 'command() { return 1; }; ']) for (const trap of [...PLANTS, 'ln -s out f']) { // the second: a machine without perl
    const d = mkdtempSync(join(tmpdir(), 'sqts-'));
    try {
      writeFileSync(join(d, 'owner'), 'mine\n'); mkdirSync(join(d, 'out'));
      const r = spawnSync('bash', ['-c', `set -euo pipefail\n${put}\nt=.tmp.$$.f; ${trap}; ${perl}put f 'a b' '' '%s\\n'`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
      assert.deepEqual([r.status, r.stderr, readFileSync(join(d, 'owner'), 'utf8'), readdirSync(join(d, 'out')), readdirSync(d).filter((n) => !n.startsWith('.tmp.')).sort()], [0, '', 'mine\n', [], ['f', 'out', 'owner']], trap);
      assert.equal(readdirSync(d).filter((n) => n.startsWith('.tmp.')).length, trap.includes('$t') ? 1 : 0, `${trap}: only what the seat put there`);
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
  const put = fn('put');
  const d = mkdtempSync(join(tmpdir(), 'sqts-put-'));
  try {
    for (const mask of ['022', '077']) for (const perl of ['', 'command() { return 1; }; ']) {
      const r = spawnSync('bash', ['-c', `${put}\numask ${mask}; ${perl}put f x`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
      assert.deepEqual([r.status, (lstatSync(join(d, 'f')).mode & 0o777).toString(8)], [0, mask === '022' ? '644' : '600'], r.stderr);
    }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("bash's put without perl leaves no temp file when the move fails (061)", () => {
  const put = fn('put');
  const d = mkdtempSync(join(tmpdir(), 'sqts-put-'));
  try {
    writeFileSync(join(d, 'f'), 'old\n');
    const r = spawnSync('bash', ['-c', `${put}\ncommand() { return 1; }; mv() { return 1; }; put f x`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
    assert.deepEqual([r.status, readFileSync(join(d, 'f'), 'utf8'), readdirSync(d)], [1, 'old\n', ['f']]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("bash's put is silent under a locale that is not installed (061)", () => {
  const put = fn('put');
  const d = mkdtempSync(join(tmpdir(), 'sqts-put-'));
  try {
    // set inside the shell: bash's own warning about the name is not put's
    const r = spawnSync('bash', ['-c', `${put}\nexport LC_ALL=xx_XX.UTF-8 2>/dev/null; put f 'é x'`], { cwd: d, encoding: 'utf8', timeout: 10_000, env: { PATH: process.env.PATH } });
    assert.equal(r.status, 0, r.stderr); assert.doesNotMatch(r.stderr, /perl/); assert.equal(readFileSync(join(d, 'f'), 'utf8'), 'é x\n');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("bash's put without perl follows no link that takes the place of its temp file or of its target (061)", () => {
  const put = fn('put');
  for (const [plant, code] of [['rm -f "$n"; ln -s owner "$n"', 1], ['ln -s out f', 0]] as const) { // right after mktemp
    const d = mkdtempSync(join(tmpdir(), 'sqts-put-'));
    try {
      writeFileSync(join(d, 'owner'), 'mine\n'); mkdirSync(join(d, 'out'));
      const r = spawnSync('bash', ['-c', `${put}\ncommand() { return 1; }; mktemp() { local n; n=$(env mktemp "$@"); ${plant}; echo "$n"; }; put f x`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
      assert.deepEqual([r.status, readFileSync(join(d, 'owner'), 'utf8'), readdirSync(join(d, 'out'))], [code, 'mine\n', []], plant);
      if (code === 0) assert.ok(lstatSync(join(d, 'f')).isFile(), plant);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});

test("bash's put leaves no temp file when the write fails, as on a full disk (061)", () => {
  const put = fn('put');
  for (const perl of ['', 'command() { return 1; }; ']) {
    const d = mkdtempSync(join(tmpdir(), 'sqts-put-'));
    try { // no file may grow; without the trap the signal would end the shell
      const r = spawnSync('bash', ['-c', `${put}\n${perl}trap '' XFSZ; ulimit -f 0; put f x`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
      assert.deepEqual([r.status, readdirSync(d)], [1, []], perl);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});

test("bash's plain reads a plain file, and nothing else: it waits for no pipe and makes no file (061)", () => {
  const plain = fn('plain');
  const d = mkdtempSync(join(tmpdir(), 'sqts-'));
  try {
    writeFileSync(join(d, 'f'), 'text\xe9\n', 'latin1'); symlinkSync('f', join(d, 'link')); symlinkSync('gone', join(d, 'dangling')); mkdirSync(join(d, 'dir')); spawnSync('mkfifo', [join(d, 'pipe')]);
    const before = readdirSync(d);
    // the last: what a file is swapped for after a look at its type; perl opens it once, so the look tells it nothing
    for (const sh of ['', 'command() { return 1; }; ', '[() { return 0; }; '] ) {
      const r = spawnSync('bash', ['-c', `set -euo pipefail\n${plain}\n${sh}for f in f link dangling dir pipe none; do plain "$f"; echo "<$f>"; done`], { cwd: d, encoding: 'latin1', timeout: 10_000 });
      assert.equal(r.stdout, 'text\xe9\n<f>\n<link>\n<dangling>\n<dir>\n<pipe>\n<none>\n', `${sh}: ${r.stderr}`); assert.deepEqual([r.status, readdirSync(d)], [0, before]);
    }
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("bash's plain without perl gives up on a pipe that takes the file's place after the look (061)", () => {
  const plain = fn('plain');
  const d = mkdtempSync(join(tmpdir(), 'sqts-'));
  try {
    writeFileSync(join(d, 'f'), 'text\n'); spawnSync('mkfifo', [join(d, 'pipe')]);
    // the look says "a plain file, no link" for both
    const r = spawnSync('bash', ['-c', `set -euo pipefail\n${plain}\ncommand() { return 1; }; [() { case "$*" in *-L*) [[ $1 == ! ]];; *) [[ $1 != ! ]];; esac; }\nfor f in f pipe; do plain "$f"; echo "<$f>"; done`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, 'text\n<f>\n<pipe>\n', '']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("bash's put without perl does not wait on a pipe or write into a device that stands at its temp name (061)", () => {
  const put = fn('put');
  for (const plant of ['mkfifo "$n"', 'mkfifo p; ln -s p "$n"', 'ln -s /dev/null "$n"']) {
    const d = mkdtempSync(join(tmpdir(), 'sqts-put-'));
    try {
      writeFileSync(join(d, 'f'), 'old\n');
      const r = spawnSync('bash', ['-c', `${put}\ncommand() { return 1; }; mktemp() { local n; n=$(env mktemp "$@"); ${plant}; echo "$n"; }; put f x`], { cwd: d, encoding: 'utf8', timeout: 10_000 });
      assert.deepEqual([r.status, r.stderr, readFileSync(join(d, 'f'), 'utf8')], [1, 'squad: cannot write f\n', 'old\n'], plant);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }
});
