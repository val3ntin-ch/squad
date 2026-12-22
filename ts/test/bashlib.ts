// The oracle for the core: bash's own functions, sourced from bin/squad without its command switch, in a team folder.
import './env.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURES = join(here, '../../test/fixtures');
export const EDGE = join(here, 'fixtures/edge.log');
export const DATE = '2026-12-02 10:00:00';

// A driver script: the functions of bin/squad, then find_repo and load_conf, then <body>. On its PATH, `date` prints
// DATE for log_event's format and is the real date for every other call.
export function driver(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'sqts-lib-'));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'path'));
  const src = readFileSync(join(here, '../../bin/squad'), 'latin1');
  const cut = src.search(/^cmd=\$\{1:-help\}/m);
  assert.ok(cut > 0, 'bin/squad has its command switch');
  writeFileSync(join(dir, 'bin/squad-lib'), src.slice(0, cut), 'latin1');
  const date = join(dir, 'path/date');
  writeFileSync(date, `#!/bin/sh\n[ "$*" = '+%Y-%m-%d %H:%M:%S' ] && { echo '${DATE}'; exit 0; }\nexec /bin/date "$@"\n`);
  chmodSync(date, 0o755);
  writeFileSync(join(dir, 'drive.sh'), `PATH="${dir}/path:$PATH"\n. "${dir}/bin/squad-lib"\nfind_repo; load_conf\n${body}`, 'latin1');
  return join(dir, 'drive.sh');
}

export function teamRepo(conf: string, log: string, prefix = 'sqts-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  spawnSync('git', ['init', '-q', dir]);
  mkdirSync(join(dir, '.team'));
  writeFileSync(join(dir, '.team/team.conf'), conf);
  writeFileSync(join(dir, '.team/events.log'), log, 'latin1');
  return dir;
}

// Runs the driver in a team with this log; one query per input line; the answers are split at "@@END" lines.
export function answers(drive: string, conf: string, log: string, queries: readonly string[]): string[] {
  const repo = teamRepo(conf, log);
  let r;
  try { r = spawnSync('bash', [drive], { cwd: repo, encoding: 'latin1', env: { ...process.env, LC_ALL: 'C' }, input: queries.join('\n') + '\n' }); }
  finally { rmSync(repo, { recursive: true, force: true }); }
  assert.equal(r.status, 0, `bash driver: ${r.stderr}`);
  const parts = r.stdout.split('@@END\n');
  parts.pop();
  assert.equal(parts.length, queries.length, 'one answer per query');
  return parts;
}

// bash's awk in a UTF-8 locale: does a bracket take "·" as one character (BWK awk, gawk) or as bytes (mawk)? squad-ts
// follows the first; a UTF-8 case compares with bash only on such a host
export const awkReadsUtf8 = (): boolean =>
  spawnSync('awk', ['{ sub(/x[·]/, ""); print }'], { input: 'x·y\n', encoding: 'utf8', env: { ...process.env, LC_ALL: 'en_US.UTF-8' } }).stdout === 'y\n';
