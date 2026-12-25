// Differential test of the internal commands the smoke test uses (ticket 048e): `_machine` (the machine's identity and
// boot) and `_owner-filter` (a template's owner sections). Compared: exit, stdout, stderr.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const SQ = join(import.meta.dirname, '../../bin/squad');

interface Case { args: string[]; input?: string; uname?: boolean }

test('_machine and _owner-filter: squad-ts does what bash does', () => {
  const root = mkdtempSync(join(tmpdir(), 'sqts-int-'));
  try {
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin/uname'), '#!/bin/sh\necho other-name\n'); chmodSync(join(root, 'bin/uname'), 0o755);
    const run = (who: 'bash' | 'ts', c: Case) => {
      const env = { ...process.env, LC_ALL: 'C', PATH: c.uname ? `${join(root, 'bin')}:${process.env.PATH}` : process.env.PATH };
      const r = who === 'bash' ? spawnSync('bash', [SQ, ...c.args], { cwd: root, env, input: c.input ?? '', encoding: 'latin1' })
        : spawnSync(process.execPath, [TS, ...c.args], { cwd: root, env, input: c.input ?? '', encoding: 'latin1' });
      return { code: r.status, out: r.stdout, err: r.stderr.replaceAll(SQ, 'PROG').replaceAll(TS, 'PROG') };
    };
    const ok = 'a\n<!-- owner:visual -->\nnew\n<!-- /owner:visual -->\n<!-- owner:full -->\nold\n<!-- /owner:full -->\nb\n';
    const cases: Record<string, Case> = {
      '_machine': { args: ['_machine'] },
      '_machine: not the network name': { args: ['_machine'], uname: true },
      '_owner-filter: keeps its mode': { args: ['_owner-filter', 'visual'], input: ok },
      '_owner-filter: the other mode': { args: ['_owner-filter', 'full'], input: ok },
      '_owner-filter: visual by default': { args: ['_owner-filter'], input: ok },
      '_owner-filter: nested': { args: ['_owner-filter', 'visual'], input: 'a\n<!-- owner:visual -->\n<!-- owner:full -->\nleak\n<!-- /owner:full -->\n<!-- /owner:visual -->\n' },
      '_owner-filter: test_once on': { args: ['_owner-filter', 'visual', 'on'], input: 'a\n<!-- test_once:off -->\nb\n<!-- /test_once:off -->\n<!-- test_once:on -->\nc\n<!-- /test_once:on -->\n<!-- owner:visual -->\nd\n<!-- /owner:visual -->\n' },
      '_owner-filter: test_once is off by default': { args: ['_owner-filter', 'visual'], input: 'a\n<!-- test_once:off -->\nb\n<!-- /test_once:off -->\n<!-- test_once:on -->\nc\n<!-- /test_once:on -->\n' },
      '_owner-filter: test_once closed by owner': { args: ['_owner-filter', 'visual', 'on'], input: '<!-- test_once:on -->\nc\n<!-- /owner:visual -->\n' },
      '_owner-filter: never closed': { args: ['_owner-filter', 'visual'], input: 'a\n<!-- owner:visual -->\nb\n' },
      '_owner-filter: closes another': { args: ['_owner-filter', 'visual'], input: '<!-- owner:visual -->\nb\n<!-- /owner:full -->\n' },
      '_owner-filter: a marker not alone': { args: ['_owner-filter', 'visual'], input: 'a\nx <!-- owner:visual -->\n' },
      '_owner-filter: no last newline': { args: ['_owner-filter', 'visual'], input: 'a\nb' },
    };
    for (const [name, c] of Object.entries(cases)) {
      const b = run('bash', c), t = run('ts', c);
      assert.equal(t.code, b.code, `${name}: exit`);
      assert.equal(t.out, b.out, `${name}: stdout`);
      assert.equal(t.err, b.err, `${name}: stderr`);
    }
    assert.match(run('bash', cases['_machine']!).out, /^\S+ \S+\n$/); // the test is not empty
  } finally { rmSync(root, { recursive: true, force: true }); }
});
