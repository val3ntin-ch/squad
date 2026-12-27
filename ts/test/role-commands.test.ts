// The commands in the files that a team's agents read (templates, rendered): each one names the team's own program by its
// full path. A bare `squad` can be another program: on a team of squad-ts, bash's refuses it. Both programs render alike.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseConf } from '../src/core/conf.ts';
import { renderPairs, subst } from '../src/core/render.ts';

const T = join(import.meta.dirname, '../../templates');
const files = ['PROTOCOL.md', 'TASK.md', ...readdirSync(join(T, 'roles')).map((f) => `roles/${f}`)];
// named in the text for the human, who types them, or as squad's own work: no agent runs these
const HUMAN = new Set(['up', 'watch', 'feedback']);

test('every command of an agent has the full path, once', () => {
  const conf = parseConf('seat lead claude lead\n');
  assert.ok(conf.ok);
  let seen = 0;
  for (const f of files) {
    const text = subst(readFileSync(join(T, f), 'latin1'), renderPairs(conf.team, '/t/.team', '/bin/PROG'));
    seen += text.split('/bin/PROG ').length - 1;
    assert.doesNotMatch(text, /squad \/bin\/PROG/, `${f}: 'squad' before the path is an unknown command`);
    // after `--`, `squad timed` and `squad heavy` run another command, which can be squad's
    assert.doesNotMatch(text, /PROG (?!(timed|heavy) [^`\n]*-- \/bin\/PROG git push)[^`\n]{0,20}\/bin\/PROG/, `${f}: the path twice in one command`);
    // `squad done` alone names the command in a sentence; with words after it, or one that needs none, an agent runs it
    for (const m of text.matchAll(/`squad ([a-z-]+) |`squad (nightly|report)`/g)) assert.ok(HUMAN.has(m[1] ?? m[2]!), `${f}: bare \`squad ${m[1] ?? m[2]}\``);
  }
  assert.ok(seen > 40, `${seen} commands`);
});
