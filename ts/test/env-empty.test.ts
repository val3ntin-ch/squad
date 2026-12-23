// An environment variable set to '' is unset for bash's ${VAR:-default} (review of the typescript branch): squad-ts
// must use the same default, not the empty value.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heavyDir } from '../src/shell/busy.ts';
import { claudeUsageFile } from '../src/shell/read.ts';
import { seatResumeId } from '../src/shell/start.ts';
import { POLL, QUEUE_WAIT } from '../src/shell/queue.ts';

const withEnv = <T>(vars: Record<string, string>, f: () => T): T => {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return f(); } finally { for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};

test('empty SQUAD_HEAVY_DIR and XDG_CACHE_HOME: the heavy folder and the usage cache are under HOME/.cache', () => {
  withEnv({ HOME: '/h', SQUAD_HEAVY_DIR: '', XDG_CACHE_HOME: '' }, () => {
    assert.equal(heavyDir(), '/h/.cache/squad/heavy');
    assert.equal(claudeUsageFile(), '/h/.cache/squad/claude-usage.json');
  });
});

test('empty CLAUDE_CONFIG_DIR: the saved conversation under HOME/.claude is resumed', () => {
  const h = mkdtempSync(join(tmpdir(), 'sqts-env-'));
  try {
    mkdirSync(join(h, '.claude/projects/p'), { recursive: true });
    writeFileSync(join(h, '.claude/projects/p/saved-1.jsonl'), '{"type":"user"}\n');
    mkdirSync(join(h, 'team/seats'), { recursive: true }); writeFileSync(join(h, 'team/seats/lead.session'), 'saved-1\n');
    const t = { teamDir: join(h, 'team') } as Parameters<typeof seatResumeId>[0];
    const id = withEnv({ HOME: h, CLAUDE_CONFIG_DIR: '' }, () => seatResumeId(t, { name: 'lead', kind: 'claude' } as Parameters<typeof seatResumeId>[1]));
    assert.equal(id, 'saved-1');
  } finally { rmSync(h, { recursive: true, force: true }); }
});

test('empty SQUAD_DISPATCH_QUEUE_WAIT and SQUAD_QUEUE_POLL: bash\'s 7200 and 15', () => {
  withEnv({ SQUAD_DISPATCH_QUEUE_WAIT: '', SQUAD_QUEUE_POLL: '' }, () => { assert.equal(QUEUE_WAIT(), 7200); assert.equal(POLL(), 15); });
});
