// `squad tokens` on a session file of over 128 MiB (review of the typescript branch): real Claude session files reach
// 150 MB. squad-ts must read it as bash's jq does, not end with V8's "invalid array length".
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, rmSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { teamRepo } from './bashlib.ts';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');

test('tokens: a Claude session file of 130 MB is read', () => {
  const repo = teamRepo('seat lead claude lead\n', '2026-12-01 09:00:00 lead T-1 DISPATCH round=1\n2026-12-01 23:00:00 lead T-1 DONE\n');
  const home = `${repo}-home`;
  try {
    symlinkSync('squad-ts', join(repo, '.team/.runtime'));
    mkdirSync(join(repo, '.team/seats'), { recursive: true }); writeFileSync(join(repo, '.team/seats/lead.sessions'), 'big-1\n');
    mkdirSync(join(home, '.claude/projects/p'), { recursive: true });
    const fd = openSync(join(home, '.claude/projects/p/big-1.jsonl'), 'w');
    writeSync(fd, `${JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T10:00:00.123Z', message: { id: 'm1', model: 'claude-x', usage: { input_tokens: 7, output_tokens: 3 } } })}\n`);
    const filler = `${JSON.stringify({ type: 'user', text: 'é'.repeat(512 * 1024) })}\n`; // 1 MiB of two-byte characters
    for (let i = 0; i < 130; i++) writeSync(fd, filler);
    closeSync(fd);
    const env = { ...process.env, HOME: home, TZ: 'UTC' }; delete (env as Record<string, unknown>).CLAUDE_CONFIG_DIR;
    const r = spawnSync(process.execPath, [TS, 'tokens'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `exit (stderr: ${r.stderr.slice(0, 300)})`);
    assert.match(r.stdout, /lead/, 'the seat has its row');
    assert.match(r.stdout, /\b7\b/, 'the call was counted');
  } finally { for (const d of [repo, home, `${repo}-team`]) rmSync(d, { recursive: true, force: true }); }
});
