// Small rules of the watch and the hooks (ticket 048d2), each found by a review of PR 53.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { jqCompact } from '../src/core/hook.ts';
import { herdrLimitMs } from '../src/shell/herdr.ts';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');

test('jq -cS sorts keys by code point', () => {
  // U+E000 is before U+10000 by code point; by UTF-16 code unit it is after
  assert.equal(jqCompact({ '\u{10000}': 1, '': 2, b: 3, a: 4 }, true), '{"a":4,"b":3,"":2,"\u{10000}":1}');
});

test('a herdr time limit that is empty, 0 or not a number is the default', () => {
  const was = process.env.SQUAD_HERDR_LIMIT;
  try {
    for (const v of ['', '0', 'abc', '-5']) { process.env.SQUAD_HERDR_LIMIT = v; assert.equal(herdrLimitMs(['agent', 'list']), 60_000, `"${v}"`); }
    process.env.SQUAD_HERDR_LIMIT = '7';
    assert.equal(herdrLimitMs(['agent', 'list']), 7_000);
    assert.equal(herdrLimitMs(['agent', 'start', 'x', '--timeout', '90000']), 120_000);
  } finally { if (was === undefined) delete process.env.SQUAD_HERDR_LIMIT; else process.env.SQUAD_HERDR_LIMIT = was; }
});

test("a failing stall check does not stop the look's other ticks", () => {
  const repo = teamRepo('seat lead claude lead\nseat dev-a claude dev\n', '');
  const bin = join(repo, '..', `${repo.split('/').pop()}-bin`);
  try {
    mkdirSync(bin);
    writeFileSync(join(bin, 'herdr'), `#!/bin/sh\necho "herdr $*" >>"${bin}/log"\ncase "$1 $2" in "agent list") echo '{"result":{"agents":[{"name":"lead","agent_status":"idle"}]}}' ;; *) echo '{}' ;; esac\n`);
    chmodSync(join(bin, 'herdr'), 0o755);
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    mkdirSync(join(repo, '.team/observer/.lead-lines'), { recursive: true });
    writeFileSync(join(repo, '.team/observer/.lead-lines/1765000001-1-1'), '[squad] kept\n');
    writeFileSync(join(repo, '.team/observer/.watchdog'), 'not a folder'); // the stall check's mkdir fails
    const r = spawnSync('node', [TS, 'watch', '--once'], { cwd: repo, encoding: 'latin1', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: bin, NO_COLOR: '1' } });
    assert.equal(r.status, 0);
    assert.match(existsSync(join(bin, 'log')) ? readFileSync(join(bin, 'log'), 'latin1') : '', /agent prompt lead \[squad\] kept/, 'the kept line still went to the lead');
  } finally { rmSync(repo, { recursive: true, force: true }); rmSync(bin, { recursive: true, force: true }); }
});
