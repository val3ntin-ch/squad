// install.sh installs squad-ts next to bash's squad (ticket 048 scope; review of the typescript branch): a launcher that
// runs the built bundle with the node it was built with, under a path with a quote and a space.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SRC = resolve(import.meta.dirname, '../..');

test('install.sh --link: squad-ts runs the checkout\'s bundle, by the node that built it', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-install-')));
  try {
    const co = join(root, "o'neil checkout"), bin = join(root, 'bin');
    mkdirSync(join(co, 'bin'), { recursive: true }); mkdirSync(join(co, 'ts/node_modules'), { recursive: true });
    writeFileSync(join(co, 'ts/package-lock.json'), '{}'); writeFileSync(join(co, 'ts/node_modules/.package-lock.json'), '{}'); // installed already: no npm ci
    mkdirSync(join(co, 'ts/node_modules/.bin')); writeFileSync(join(co, 'ts/node_modules/.bin/esbuild'), ''); chmodSync(join(co, 'ts/node_modules/.bin/esbuild'), 0o755);
    copyFileSync(join(SRC, 'install.sh'), join(co, 'install.sh'));
    writeFileSync(join(co, 'bin/squad'), '#!/bin/sh\n');
    // a stand-in build: the bundle prints its arguments
    writeFileSync(join(co, 'ts/package.json'), JSON.stringify({ scripts: { build: `mkdir -p dist && printf '%s\\n' 'console.log(JSON.stringify(process.argv.slice(2)))' >dist/squad-ts.mjs` } }));
    const r = spawnSync('bash', [join(co, 'install.sh'), '--link'], { env: { ...process.env, SQUAD_BIN_DIR: bin, HOME: root }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const launcher = readFileSync(join(bin, 'squad-ts'), 'utf8');
    const node = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).stdout.trim(); // the node install.sh finds on PATH
    assert.ok(launcher.includes(node.replace(/'/g, "'\\''")), `the real node path is recorded: ${launcher}`);
    const s = spawnSync(join(bin, 'squad-ts'), ['a b', "c'd"], { encoding: 'utf8' });
    assert.equal(s.status, 0, s.stderr);
    assert.equal(s.stdout, `${JSON.stringify(['a b', "c'd"])}\n`, 'the arguments reach the bundle whole');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('install.sh --link with no node of 24 or newer: squad is installed, squad-ts is not, and it says so', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-install-')));
  try {
    const co = join(root, 'co'), bin = join(root, 'bin'), fake = join(root, 'fake');
    mkdirSync(join(co, 'bin'), { recursive: true }); mkdirSync(join(co, 'ts'), { recursive: true }); mkdirSync(fake);
    copyFileSync(join(SRC, 'install.sh'), join(co, 'install.sh'));
    writeFileSync(join(co, 'bin/squad'), '#!/bin/sh\n'); writeFileSync(join(co, 'ts/package.json'), '{}');
    // a node 18: it names its own path, and its version check says false; npm is there
    writeFileSync(join(fake, 'node'), `#!/bin/sh\ncase "$2" in process.execPath) echo "${join(fake, 'node')}" ;; *) echo false ;; esac\n`); chmodSync(join(fake, 'node'), 0o755);
    writeFileSync(join(fake, 'npm'), '#!/bin/sh\nexit 0\n'); chmodSync(join(fake, 'npm'), 0o755);
    mkdirSync(bin); writeFileSync(join(bin, 'squad-ts'), '#!/bin/sh\necho old\n'); // a launcher of an earlier install
    const r = spawnSync('bash', [join(co, 'install.sh'), '--link'], { env: { ...process.env, SQUAD_BIN_DIR: bin, HOME: root, PATH: `${fake}:/usr/bin:/bin` }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /squad-ts is not installed: it needs Node 24/);
    assert.ok(readFileSync(join(bin, 'squad'), 'utf8') !== undefined);
    assert.throws(() => readFileSync(join(bin, 'squad-ts')), 'the old launcher is gone: it would run another squad-ts');
    // a launcher of this checkout whose node still runs stays; one whose node is gone does not
    const install = (): ReturnType<typeof spawnSync> => spawnSync('bash', [join(co, 'install.sh'), '--link'], { env: { ...process.env, SQUAD_BIN_DIR: bin, HOME: root, PATH: `${fake}:/usr/bin:/bin` }, encoding: 'utf8' });
    mkdirSync(join(co, 'ts/dist')); writeFileSync(join(co, 'ts/dist/squad-ts.mjs'), '');
    const own = (node: string): string => `#!/bin/sh\nexec '${node}' '${join(co, 'ts/dist/squad-ts.mjs')}' "$@"\n`;
    writeFileSync(join(bin, 'squad-ts'), own(process.execPath)); chmodSync(join(bin, 'squad-ts'), 0o755);
    assert.match(String(install().stderr), /Kept .*squad-ts/);
    assert.equal(readFileSync(join(bin, 'squad-ts'), 'utf8'), own(process.execPath));
    writeFileSync(join(bin, 'squad-ts'), own('/nonexistent/node'));
    install();
    assert.throws(() => readFileSync(join(bin, 'squad-ts')));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('install.sh --link runs npm ci when package-lock.json changed after the last install', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-install-')));
  try {
    const co = join(root, 'co'), bin = join(root, 'bin'), fake = join(root, 'fake');
    mkdirSync(join(co, 'bin'), { recursive: true }); mkdirSync(join(co, 'ts/node_modules'), { recursive: true }); mkdirSync(fake);
    copyFileSync(join(SRC, 'install.sh'), join(co, 'install.sh'));
    writeFileSync(join(co, 'bin/squad'), '#!/bin/sh\n'); writeFileSync(join(co, 'ts/package.json'), '{}');
    writeFileSync(join(co, 'ts/node_modules/.package-lock.json'), '{}');
    writeFileSync(join(co, 'ts/package-lock.json'), '{}');
    const old = new Date(Date.now() - 3600_000); utimesSync(join(co, 'ts/node_modules/.package-lock.json'), old, old); // installed before the change
    // a stand-in npm: it records its calls; its build writes the bundle
    writeFileSync(join(fake, 'npm'), `#!/bin/sh\necho "$*" >>"${join(root, 'npm.log')}"\ncase "$*" in *build*) mkdir -p dist && : >dist/squad-ts.mjs ;; esac\n`); chmodSync(join(fake, 'npm'), 0o755);
    const r = spawnSync('bash', [join(co, 'install.sh'), '--link'], { env: { ...process.env, SQUAD_BIN_DIR: bin, HOME: root, PATH: `${fake}:${process.env.PATH}` }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(root, 'npm.log'), 'utf8'), /^ci --include=dev --ignore-scripts/m, 'npm ci ran, with the build tools also under NODE_ENV=production');
    // an install that left no esbuild is repaired: npm ci runs again
    writeFileSync(join(co, 'ts/node_modules/.package-lock.json'), '{}'); writeFileSync(join(root, 'npm.log'), '');
    spawnSync('bash', [join(co, 'install.sh'), '--link'], { env: { ...process.env, SQUAD_BIN_DIR: bin, HOME: root, PATH: `${fake}:${process.env.PATH}` }, encoding: 'utf8' });
    assert.match(readFileSync(join(root, 'npm.log'), 'utf8'), /^ci /m, 'npm ci ran again');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
