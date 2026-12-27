// Differential test of the machine's setup (ticket 048e): bash's bin/squad and squad-ts, `doctor`, `permissions` and
// `ui-setup`, each in its own home folder, with the smoke test's herdr stand-in and a PATH that names which tools exist.
// The Codex rules and herdr's status line name the program (bash: bin/squad; squad-ts: its own): compared as PROG.
// Compared: exit, stdout, stderr, the files in the home folder.
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const TS = join(import.meta.dirname, '../dist/squad-ts.mjs');
const HOME_WT = resolve(import.meta.dirname, '../..');
const SQ = join(HOME_WT, 'bin/squad');
const HERDR = /cat >"\$tmp\/bin\/herdr" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(readFileSync(join(HOME_WT, 'test/smoke.sh'), 'utf8'))![1]!;
const JQ = spawnSync('sh', ['-c', 'command -v jq'], { encoding: 'utf8' }).stdout.trim();

interface Case { steps: string[][]; tools?: string[]; home?: Record<string, string>; repo?: 'none' | 'empty' | 'team' | 'bad'; env?: Record<string, string>; stdin?: string }
interface Out { code: (number | null)[]; out: string; err: string; files: string[] }

function walk(root: string, d = ''): string[] {
  const p = join(root, d);
  if (!existsSync(p)) return [];
  return readdirSync(p).sort().flatMap((n) => {
    const r = d === '' ? n : `${d}/${n}`;
    if (lstatSync(join(root, r)).isDirectory()) return walk(root, r);
    return [`${r}: ${readFileSync(join(root, r), 'latin1')}`];
  });
}

function run(cmd: 'bash' | 'ts', c: Case): Out {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sqts-mach-')));
  const norm = (s: string): string => s.replaceAll('run: squad permissions', cmd === 'ts' ? 'NOT squad-ts' : 'PERMISSIONS').replaceAll('run: squad-ts permissions', 'PERMISSIONS').replaceAll(`"${process.execPath}", "${TS}"`, '"PROG"').replaceAll(`${process.execPath} ${TS}`, 'PROG').replaceAll(SQ, 'PROG').replaceAll(root, 'ROOT');
  try {
    mkdirSync(join(root, 'bin')); mkdirSync(join(root, 'home')); mkdirSync(join(root, 'work'));
    writeFileSync(join(root, 'bin/herdr'), `${HERDR}\n`); chmodSync(join(root, 'bin/herdr'), 0o755);
    if (JQ) symlinkSync(JQ, join(root, 'bin/jq'));
    for (const t of c.tools ?? []) { writeFileSync(join(root, 'bin', t), '#!/bin/sh\n'); chmodSync(join(root, 'bin', t), 0o755); }
    for (const [n, t] of Object.entries(c.home ?? {})) { const f = join(root, 'home', n); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, t); }
    const cwd = join(root, 'work');
    if (c.repo !== 'none') spawnSync('git', ['init', '-q', cwd]);
    if (c.repo === 'bad') { mkdirSync(join(cwd, '.team')); writeFileSync(join(cwd, '.team/team.conf'), 'seat lead claude lead\nplan maybe\n'); if (cmd === 'ts') symlinkSync('squad-ts', join(cwd, '.team/.runtime')); }
    if (c.repo === 'team') { mkdirSync(join(cwd, '.team')); writeFileSync(join(cwd, '.team/team.conf'), 'seat lead claude lead\nseat dev-a codex dev\nseat dev-b claude dev\n'); if (cmd === 'ts') symlinkSync('squad-ts', join(cwd, '.team/.runtime')); }
    const env = { LC_ALL: 'C', HOME: join(root, 'home'), PATH: `${root}/bin:/usr/bin:/bin`, MOCK_LOG: join(root, 'log'), ...c.env };
    const code: (number | null)[] = []; let out = '', err = '';
    for (const s of c.steps) {
      const r = cmd === 'bash' ? spawnSync('/bin/bash', [SQ, ...s], { cwd, encoding: 'latin1', env, input: c.stdin }) : spawnSync(process.execPath, [TS, ...s], { cwd, encoding: 'latin1', env, input: c.stdin });
      code.push(r.status); out += r.stdout; err += r.stderr;
    }
    // macOS's python stub (bash's herdr socket call) caches its bytecode in the home folder; squad-ts calls node
    return { code, out: norm(out), err: norm(err), files: walk(join(root, 'home')).filter((f) => !f.startsWith('Library/Caches/com.apple.python/')).map(norm) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const SUBS = ['herdr', 'git', 'done', 'heavy', 'dispatch', 'queue', 'merge', 'notify', 'consult', 'decisions', 'report', 'wait-owner', 'seen'];
// the rule lines of each program, as 'squad permissions' writes them; other: a timed run of another command
const codexRules = (subs: readonly string[]): Record<string, string> => ({ '.codex/rules/default.rules': [`"${SQ}"`, `"${process.execPath}", "${TS}"`].flatMap((prog) => subs.map((s) =>
  `prefix_rule(pattern=[${prog}, ${s === 'push' ? `"timed", "90", "--", ${prog}, "git", "push"` : s === 'other' ? '"timed", "5", "--", "ls"' : `"${s}"`}], decision="allow")\n`)).join('') });
const PUSH = 'timed 90 -- squad git push';
const ASKS: Record<string, string> = {
  '_render with a Codex seat, no rules (061)': [...SUBS, PUSH].join(', '),
  'doctor with the Codex rules of an older squad (061)': [...SUBS.slice(4), PUSH].join(', '),
  'doctor with the Codex rules without one command (061)': 'merge',
  'doctor with a Codex rule for another timed command (061)': PUSH,
};

test('the machine setup: squad-ts does what bash does', () => {
  const cases: Record<string, Case> = {
    'doctor outside a repository, no codex': { steps: [['doctor']], repo: 'none' },
    'doctor in a repository with no team': { steps: [['doctor']], repo: 'empty', tools: ['codex'] },
    'doctor in a team, codex without rules, inside herdr': { steps: [['doctor']], repo: 'team', tools: ['codex'], env: { HERDR_ENV: '1' } },
    'doctor after permissions, codex update check off': { steps: [['permissions'], ['doctor']], repo: 'team', tools: ['codex', 'claude'], home: { '.codex/config.toml': 'check_for_update_on_startup = false\n' } },
    'permissions with codex, twice': { steps: [['permissions'], ['permissions']], tools: ['codex'] },
    'permissions without codex, a status line of its own': { steps: [['permissions']], home: { '.claude/settings.json': '{"statusLine":{"type":"command","command":"mine"},"x":1}\n' } },
    'permissions: settings with other keys': { steps: [['permissions']], home: { '.claude/settings.json': '{"model":"opus","env":{"A":"1"}}\n' } },
    'ui-setup on no config, then again': { steps: [['ui-setup'], ['ui-setup']], repo: 'team' },
    'ui-setup over an older block and the user settings': { steps: [['ui-setup']], repo: 'team', home: { '.config/herdr/config.toml': 'theme = "x"\n# squad sidebar (ticket 016): old\n[ui.sidebar.agents]\nrows = []\n[keys]\nquit = "q"\n' } },
    'ui-setup: the user has an own [ui]': { steps: [['ui-setup']], repo: 'team', home: { '.config/herdr/config.toml': '[ui]\nx = 1\n' } },
    // review of the typescript branch: the commands' order of checks, as bash's
    '_render with a Codex seat, no rules (061)': { steps: [['_render']], repo: 'team', tools: ['codex'] },
    '_render with a Codex seat, its rules in place (061)': { steps: [['permissions'], ['_render']], repo: 'team', tools: ['codex'] },
    'doctor with the Codex rules of an older squad (061)': { steps: [['doctor']], repo: 'team', tools: ['codex'], home: codexRules(SUBS.slice(0, 4)) },
    'doctor with the Codex rules without one command (061)': { steps: [['doctor']], repo: 'team', tools: ['codex'], home: codexRules([...SUBS.filter((x) => x !== 'merge'), 'push']) },
    'doctor with a Codex rule for another timed command (061)': { steps: [['doctor']], repo: 'team', tools: ['codex'], home: codexRules([...SUBS, 'other']) },
    'doctor with a team.conf that does not load': { steps: [['doctor']], repo: 'bad' },
    'down in a repository with no team': { steps: [['down']], repo: 'empty', env: { HERDR_ENV: '1' } },
    'down with a team.conf that does not load': { steps: [['down']], repo: 'bad', env: { HERDR_ENV: '1' } },
    'init with a wrong option outside a repository': { steps: [['init', '--bogus'], ['init', '--preset']], repo: 'none' },
    'an empty command is help': { steps: [['']], repo: 'none' },
    'timed: a command that does not exist': { steps: [['timed', '5', '--', 'no-such-command']], repo: 'none' },
    '_owner-filter with an empty owner is visual': { steps: [['_owner-filter', '']], repo: 'none', stdin: 'a\n<!-- owner:visual -->\nb\n<!-- /owner:visual -->\n<!-- owner:all -->\nc\n<!-- /owner:all -->\n' },
    'ui-setup: herdr refuses the config': { steps: [['ui-setup']], repo: 'team', env: { MOCK_BAD_CONFIG: '1' }, home: { '.config/herdr/config.toml': 'theme = "x"\n' } },
  };
  for (const [name, c] of Object.entries(cases)) {
    const b = run('bash', c);
    const t = run('ts', c);
    assert.deepEqual(t.code, b.code, `${name}: exit`);
    assert.equal(t.out, b.out, `${name}: stdout`);
    assert.equal(t.err, b.err, `${name}: stderr`);
    assert.deepEqual(t.files, b.files, `${name}: files`);
    if (name.endsWith('(061)')) assert.equal(/will ask before these squad commands: (.*); PERMISSIONS/.exec(b.out)?.[1], ASKS[name], name);
  }
});
