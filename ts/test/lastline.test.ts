// usage_codex's grep | tail -1, read from the file's end (review of the typescript branch): the same line as a read of
// the whole file, also across the read steps (1 MiB) and with no newline at the end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastLineWith } from '../src/shell/usage.ts';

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
