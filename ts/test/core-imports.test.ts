// The core decides and the shell acts (architecture 1): no file in src/core imports a module of Node, effect or the
// shell, or reads the clock, the process or Buffer. A rule broken here fails this test, with the file and the line.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CORE = join(import.meta.dirname, '../src/core');
const IMPURE: [RegExp, string][] = [
  [/^\s*(?:(?:import|export)\b.*\bfrom|\}\s*from|import)\s*['"](?!\.\/)/, 'an import from outside the core'], // also "..." quotes, and import 'x'
  [/\bimport\s*\(/, 'a dynamic import'],
  [/\brequire\(/, 'require'],
  [/\bDate\b(?!\.UTC\()|\bperformance\./, 'the clock'], // any use of Date but Date.UTC(...), which reads no clock
  [/\bprocess\./, 'the process'],
  [/\bBuffer\./, 'Buffer'],
];

export function impure(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [f, text] of Object.entries(files)) {
    text.split('\n').forEach((l, i) => {
      const code = l.replace(/\/\/.*$/, '');
      // a word in a text is no call; the code in a template's ${...} is code
      const bare = code.replace(/`(?:\\.|[^`\\])*`/g, (m) => ` ${[...m.matchAll(/(?<!\\)\$\{([^}]*)\}/g)].map((x) => x[1]).join(' ')} `)
        .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, "''");
      for (const [re, what] of IMPURE) if (re.test(what.startsWith('an import') ? code : bare)) out.push(`${f}:${i + 1}: ${what}`);
    });
  }
  return out;
}

test('the core imports nothing impure', () => {
  const files = Object.fromEntries(readdirSync(CORE).filter((f) => f.endsWith('.ts')).map((f) => [f, readFileSync(join(CORE, f), 'utf8')]));
  assert.ok(Object.keys(files).length >= 10, 'the core has its files');
  assert.deepEqual(impure(files), []);
});

test('the check finds a wrong import and a clock read', () => {
  assert.deepEqual(impure({ 'x.ts': "import { readFileSync } from 'node:fs';\nconst t = Date.now();\nimport { a } from './a.ts';\nconst m = 'end that process.';\nconst a = arg(l, 'from');\nimport { b } from \"effect\";\nimport 'node:os';\nconst d = Date();\nconst m2 = await import(\"node:fs\");\nconst e = 'import(`./example.ts`) and Date in a text';\nconst t2 = new Date;\nconst u = Date.UTC(2026, 0, 1);\nconst v = `${await import(\"node:fs\")} at ${Date.now()}`;\nconst w = `an escaped \\${Date.now()} is text`;\n" }),
    ['x.ts:1: an import from outside the core', 'x.ts:2: the clock', 'x.ts:6: an import from outside the core', 'x.ts:7: an import from outside the core', 'x.ts:8: the clock', 'x.ts:9: a dynamic import', 'x.ts:11: the clock', 'x.ts:13: a dynamic import', 'x.ts:13: the clock']);
});
