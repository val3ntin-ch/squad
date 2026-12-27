// The commands that the role files name, against the ones that a Codex seat may run without a question (ticket 061)
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');
// these ask on purpose, or no agent runs them
const ASKS: Record<string, string> = {
  candidate: 'a rule holds for every Codex seat on the machine, and only the lead builds one',
  plan: 'its approve is the owner\'s word', nightly: 'it reads GitHub', timed: 'any command can follow it (the lead\'s push has a rule of its own)',
  up: 'the owner starts the team', watch: 'squad runs it', feedback: 'the owner\'s word',
};

test('each squad command that a role file names has a rule for Codex, or a reason why it asks', () => {
  const read = (f: string): string => readFileSync(join(ROOT, f), 'utf8');
  const known = new Set([...read('src/main.sh').matchAll(/^  ([a-z][a-z-]*)\)/gm)].map((m) => m[1]!));
  const named = new Set(['PROTOCOL.md', ...readdirSync(join(ROOT, 'templates/roles')).map((f) => `roles/${f}`)]
    .flatMap((f) => [...read(`templates/${f}`).matchAll(/squad ([a-z][a-z-]+)/g)].map((m) => m[1]!)).filter((c) => known.has(c)));
  const rules = /^CODEX_SUBS="([^"]*)"$/m.exec(read('src/config.sh'))![1]!.split(' ');
  assert.ok(named.has('candidate') && named.has('dispatch') && named.has('done'), [...named].join(' '));
  assert.deepEqual([...named].filter((c) => !rules.includes(c) && !(c in ASKS)), []);
  assert.deepEqual(rules.filter((c) => c in ASKS), []);
  // squad doctor names the ones that an agent runs
  const told = /without asking \((.*) ask\)/.exec(read('src/config.sh'))![1]!;
  for (const c of ['candidate', 'plan', 'nightly', 'timed']) assert.ok(told.includes(`squad ${c}`), `${c}: ${told}`);
});
