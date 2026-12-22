// usage_codex's grep | tail -1, read from the file's end (review of the typescript branch): the same line as a read of
// the whole file, also across the read steps (1 MiB) and with no newline at the end.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { lastLineWith } from '../src/shell/usage.ts';

// the module for a child node: a URL in a JS string, whatever the checkout path holds (a quote, a #)
const USAGE = JSON.stringify(pathToFileURL(join(import.meta.dirname, '../src/shell/usage.ts')).href);

const whole = (text: string, mark: string): string | undefined => text.split('\n').filter((l) => l.includes(mark)).at(-1);

test('lastLineWith: the last line with the mark, as grep | tail -1', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-ll-'));
  try {
    const big = 'x'.repeat((1 << 20) + 7);
    const texts = [
      '', 'a\n', '"rate_limits" 1\n', 'a\n"rate_limits" 1\nb\n"rate_limits" 2\nc\n', '"rate_limits" no newline',
      `"rate_limits" é first\n${big}\n${big}\n`, `${big}"rate_limits" in a long line ${big}\nz\n`, `a\n"rate_limits" ${'é'.repeat(700_000)}\n${big}`,
    ];
    for (const [k, t] of texts.entries()) {
      const f = join(d, `f${k}`); writeFileSync(f, t);
      assert.equal(lastLineWith(f, '"rate_limits"'), whole(t, '"rate_limits"'), `text ${k}`);
    }
    assert.equal(lastLineWith(join(d, 'none'), '"rate_limits"'), undefined);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('lastLineWith: a read step that starts with a newline (it ended in a loop)', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-ll-'));
  try {
    const f = join(d, 'f'), step = 1 << 20;
    const head = '"rate_limits" old\n';
    const text = `${head}${'y'.repeat(step * 2 - head.length - 1)}\n${'z'.repeat(step - 1)}`; // the last step starts with \n
    writeFileSync(f, text);
    const r = spawnSync(process.execPath, ['-e', `import(${USAGE}).then((m) => console.log(m.lastLineWith(${JSON.stringify(f)}, '"rate_limits"')))`], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(r.signal, null, 'it ends');
    assert.equal(r.stdout, '"rate_limits" old\n');
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('lastLineWith: reads from the end only (a 200 MB file costs no 200 MB)', () => {
  const d = mkdtempSync(join(tmpdir(), 'sqts-ll-'));
  try {
    const f = join(d, 'big');
    writeFileSync(f, ''); truncateSync(f, 200 << 20); appendFileSync(f, '\n"rate_limits" last\n'); // sparse: no disk used
    const r = spawnSync(process.execPath, ['-e', `import(${USAGE}).then((m) => { const l = m.lastLineWith(${JSON.stringify(f)}, '"rate_limits"'); console.log(JSON.stringify({ l, rss: process.resourceUsage().maxRSS })); })`], { encoding: 'utf8', timeout: 30_000 });
    const o = JSON.parse(r.stdout) as { l: string; rss: number };
    assert.equal(o.l, '"rate_limits" last');
    assert.ok(o.rss < 150 * 1024, `peak memory ${Math.round(o.rss / 1024)} MB`); // maxRSS is in KB; a whole read is over 200 MB
  } finally { rmSync(d, { recursive: true, force: true }); }
});
