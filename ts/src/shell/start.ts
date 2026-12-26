// A seat's start in its pane (bash's start_seat): its identity in the pane's shell, its seat file and settings, a resume
// of its own conversation when it has one, then herdr's agent start. squad-ts writes itself into the seat's hooks.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { jqPretty } from '../core/hook.ts';
import type { Seat } from '../core/conf.ts';
import { agentArgs, codexResume, localHooks, loadsRole, seatCwd, seatFileText, seatHooks, seatMcp, seatSettings } from '../core/start.ts';
import { vNotify } from './alert.ts';
import { herdr } from './herdr.ts';
import { transactSync } from './ledger.ts';
import { sleep, type Team } from './seat.ts';
import { numIn } from '../core/watch-b.ts';
import { put } from './watch.ts';
import { allToOs, toOs, envL, utf8 } from './bytes.ts';
import { selfPath } from './self.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const cat = (f: string): string | undefined => { try { return readFileSync(B(f)).toString('latin1'); } catch { return undefined; } };
const rm = (f: string): void => rmSync(B(f), { force: true });
const bytes = (s: string): string => Buffer.from(s, 'utf8').toString('latin1');
const logEvent = (t: Team, seat: string, task: string, event: string, detail: string): void => {
  transactSync(t.teamDir, t.conf, () => ({ ok: true, events: [{ seat, task, event, detail }] }));
};

// the program that runs the hooks: this squad-ts, quoted as a shell word each
export const selfCmd = (self: readonly string[]): string => self.map((w) => `'${w.replace(/'/g, "'\\''")}'`).join(' '); // bash writes them unescaped: ticket 051

export interface Paths { readonly repo: string; readonly teamDir: string; readonly wtRoot: string; readonly gitCommon: string }
export function paths(repo: string): Paths {
  const g = spawnSync('git', ['-C', toOs(repo), 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'latin1' });
  const gitCommon = g.status === 0 ? g.stdout.replace(/\n+$/, '') : `${repo}/.git`; // git < 2.31
  return { repo, teamDir: `${repo}/.team`, wtRoot: `${repo}-team`, gitCommon };
}

export interface Start { failed: 0 | 1 | 'stopped'; out: string; err: string; resumed: boolean; trust: boolean } // trust: it waits on a trust dialog

const roleFile = (teamDir: string, role: string): string =>
  ['lead', 'dev', 'reviewer', 'tester', 'observer', 'planner', 'critic'].includes(role) ? `${teamDir}/roles/${role}.md` : '';

function catOr(st: Start, f: string): string {
  const c = cat(f);
  if (c === undefined) { st.err += `cat: ${f}: No such file or directory\n`; return ''; }
  return c;
}

// write_local_hooks: the seat hooks in its worktree's own Claude settings too (a seat herdr resumed without squad's
// options still has them); a tracked file, or one that is no JSON object, is left alone
function writeLocalHooks(p: Paths, dir: string, self: readonly string[]): void {
  try { if (!statSync(B(dir)).isDirectory()) return; } catch { return; }
  const f = `${dir}/.claude/settings.local.json`;
  if (spawnSync('git', ['-C', toOs(dir), 'ls-files', '--error-unmatch', '.claude/settings.local.json'], { stdio: 'ignore' }).status === 0) return;
  const text = cat(f);
  let cur: unknown = {};
  if (text !== undefined && text !== '') { try { cur = JSON.parse(utf8(text)); } catch { return; } }
  if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return;
  mkdirSync(B(`${dir}/.claude`), { recursive: true });
  const tmp = `${f}.squad.${process.pid}`;
  writeFileSync(B(tmp), B(`${bytes(jqPretty(localHooks(cur as Record<string, unknown>, seatHooks(utf8(selfCmd(self))))))}\n`));
  renameSync(B(tmp), B(f));
  const ex = `${p.gitCommon}/info/exclude`;
  mkdirSync(B(`${p.gitCommon}/info`), { recursive: true });
  if (!(cat(ex) ?? '').split('\n').includes('.claude/settings.local.json')) appendFileSync(B(ex), '.claude/settings.local.json\n');
}

const UUID = /^[A-Za-z0-9-]+$/;
const hasUser = (f: string): boolean => { try { return readFileSync(B(f)).toString('latin1').includes('"type":"user"'); } catch { return true; } }; // unreadable: try it
function transcripts(id: string): string[] {
  const root = `${envL('CLAUDE_CONFIG_DIR') || `${envL('HOME')}/.claude`}/projects`;
  let ds: string[] = [];
  try { ds = readdirSync(B(root), { encoding: 'buffer' }).map((b) => b.toString('latin1')).sort(); } catch { return []; }
  return ds.map((d) => `${root}/${d}/${id}.jsonl`).filter((f) => { try { return statSync(B(f)).isFile(); } catch { return false; } });
}

// seat_resume_id: the conversation to resume, or ''
export function seatResumeId(t: Team, s: Seat): string {
  const seats = `${t.teamDir}/seats/${s.name}`;
  if (s.kind === 'claude') {
    const id = (cat(`${seats}.session`) ?? '').replace(/\n+$/, '');
    if (UUID.test(id)) for (const f of transcripts(id)) if (hasUser(f)) return id;
    const floor = numIn(cat(`${seats}.floor`));
    const seen = new Set<string>(); const files: string[] = [];
    const ls = (cat(`${seats}.sessions`) ?? '').split('\n');
    if (ls.at(-1) === '') ls.pop(); // awk's records: a last line with no newline counts
    for (const x of ls.slice(floor)) {
      if (!UUID.test(x) || seen.has(x)) continue;
      seen.add(x); files.push(...transcripts(x));
    }
    const m = (f: string): number => statSync(B(f)).mtimeMs;
    for (const f of [...files].sort((a, b) => m(b) - m(a))) if (hasUser(f)) return f.slice(f.lastIndexOf('/') + 1, -'.jsonl'.length);
    return '';
  }
  if (s.kind === 'codex') {
    const id = cat(`${seats}.session`)?.replace(/\n+$/, '');
    if (id === undefined || !UUID.test(id)) return '';
    const r = spawnSync('find', allToOs([`${envL('CODEX_HOME') || `${envL('HOME')}/.codex`}/sessions`, '-name', `rollout-*${id}*.jsonl`, '-print']), { encoding: 'latin1' });
    return (r.stdout ?? '') !== '' ? id : '';
  }
  return '';
}

// start_agent: herdr's agent start, again for up to 60 s while the pane is still busy starting
function startAgent(t: Team, st: Start, args: string[]): { ok: boolean; err: string } {
  const end = Date.now() + 60_000;
  for (;;) {
    const r = herdr(t.teamDir, ['agent', 'start', ...args]);
    if (r.ok) return { ok: true, err: '' };
    const out = r.out + r.err;
    if (out.includes('agent_pane_busy') && Date.now() < end) { sleep(1); continue; }
    st.err += `${out.replace(/\n+$/, '')}\n`;
    return { ok: false, err: out };
  }
}

// herdr_stopped: the start failed because herdr's server is gone, not the seat or its conversation
function herdrStopped(t: Team, st: Start, err: string): boolean {
  if (!err.includes('"server_not_running"')) return false;
  st.failed = 'stopped';
  logEvent(t, 'squad', '-', 'HERDR_STOPPED', 'herdr is not running: its server stopped while squad started the seats');
  st.out += "herdr is not running: its server stopped while squad started the seats. The conversations are kept; run 'squad up' again.\n";
  return true;
}

// explain_stuck: name the first-run dialog a stuck agent shows, from its pane
export function explainStuck(t: Team, st: Start, name: string, pane: string, err: string): void {
  const say = (l: string): void => { st.out += `${l}\n`; };
  const text = herdr(t.teamDir, ['pane', 'read', pane]).out.replace(/\n+$/, '');
  if (err.includes('agent_name_taken')) {
    say(`    ${bytes('→')} another workspace of this herdr session already runs a seat named '${name}' (usually a second 'squad up').`);
    say("      Close the extra workspace (squad down closes one), then run 'squad up' once.");
    return;
  }
  const arrow = bytes('→');
  if (/rust this folder|o you trust|afety check/.test(text)) { st.trust = true; say(`    ${arrow} it asks whether to trust this folder (first run of this project only).`); say(`      Open pane '${name}', choose trust.`); }
  else if (text.includes('pdate available')) { say(`    ${arrow} Codex wants to update itself before starting. Open pane '${name}' and choose Skip.`); say('      To stop this for good: check_for_update_on_startup = false in ~/.codex/config.toml'); }
  else if (/ign in|og in|login/.test(text)) say(`    ${arrow} it is not signed in. Open pane '${name}' and sign in once.`);
  else say(`    ${arrow} open pane '${name}' and answer what it shows (usually a first-run dialog).`);
}

export function startSeat(t: Team, p: Paths, s: Seat, pane: string, self: readonly string[]): Start {
  const st: Start = { failed: 0, out: '', err: '', resumed: false, trust: false };
  const sd = `${t.teamDir}/seats`;
  rm(`${sd}/${s.name}.limit`); // a new start: an old report of a usage limit holds nothing
  herdr(t.teamDir, ['pane', 'rename', pane, s.name]);
  // the agent inherits its identity from the shell environment of its pane
  const run = herdr(t.teamDir, ['pane', 'run', pane, `export TEAM_ROLE=${selfCmd([s.name])} TEAM_DIR=${selfCmd([t.teamDir])} TEAM_BASE=${selfCmd([t.conf.settings.get('base') || 'team/integration'])}; clear`]);
  if (!run.ok) {
    const e = run.out + run.err;
    if (herdrStopped(t, st, e)) return st;
    st.err += `${e.replace(/\n+$/, '')}\n`; st.failed = 1; return st;
  }
  let seatFile = '';
  if (loadsRole(s.kind)) {
    mkdirSync(B(sd), { recursive: true });
    seatFile = `${sd}/${s.name}.md`;
    const tmp: Start = { failed: 0, out: '', err: '', resumed: false, trust: false };
    writeFileSync(B(seatFile), B(seatFileText(s, t.teamDir, catOr(tmp, `${t.teamDir}/PROTOCOL.md`), catOr(tmp, roleFile(t.teamDir, s.role)))));
    st.err += tmp.err;
  }
  const mcp = seatMcp(t.conf);
  if (s.kind === 'claude' && (mcp === '*' || mcp.includes(` ${s.name} `))) { mkdirSync(B(sd), { recursive: true }); put(`${sd}/no-mcp.json`, '{"mcpServers":{}}'); }
  let settings = '';
  if (s.kind === 'claude') {
    mkdirSync(B(sd), { recursive: true });
    settings = `${sd}/${s.name}.settings.json`;
    writeFileSync(B(settings), B(`${bytes(jqPretty(seatSettings(utf8(selfCmd(self)), utf8(selfPath(self)), s, utf8(t.teamDir))))}\n`));
    writeLocalHooks(p, seatCwd(s, p.wtRoot), self);
  }
  let a = agentArgs({ s, teamDir: t.teamDir, gitCommon: p.gitCommon, worktrees: t.conf.seats.filter((x) => x.role === 'dev' || x.role === 'tester').map((x) => seatCwd(x, p.wtRoot)), seatFile, mcp, settings });
  const fresh = process.env.SQUAD_FRESH === '1' || (process.env.SQUAD_FRESH_SEATS ?? '').includes(` ${s.name} `);
  const id = fresh ? '' : seatResumeId(t, s);
  if (id !== '') { // .resumed before the start: an agent whose start timed out and that a later run adopts had its conversation
    mkdirSync(B(sd), { recursive: true }); writeFileSync(B(`${sd}/${s.name}.resumed`), '');
    a = s.kind === 'claude' ? ['--resume', id, ...a] : s.kind === 'codex' ? codexResume(id, a) : a;
  } else {
    rm(`${sd}/${s.name}.resumed`); // a fresh start gets the fresh-start brief, never the restart note
    if (existsSync(B(`${sd}/${s.name}.started`)) && !fresh) logEvent(t, s.name, '-', 'FRESH_START', 'no saved conversation to resume (none had a message yet, or it was deleted)');
    if (s.kind === 'claude' || s.kind === 'codex') rm(`${sd}/${s.name}.session`); // a fresh start is a blank page: no session from before it is resumed
    if (s.kind === 'claude') {
      mkdirSync(B(sd), { recursive: true });
      put(`${sd}/${s.name}.floor`, String((cat(`${sd}/${s.name}.sessions`) ?? '').split('\n').length - 1));
    }
  }
  const args = [s.name, '--kind', s.kind, '--pane', pane, '--timeout', '90000', ...(a.length > 0 ? ['--', ...a] : [])];
  const r = startAgent(t, st, args);
  if (id !== '' && !r.ok) { // never fresh in its place: a fresh seat has lost its context
    if (herdrStopped(t, st, r.err)) return st;
    logEvent(t, s.name, '-', 'RESUME_FAILED', `the resume of ${id} did not start; the seat stays stopped`);
    vNotify(t, `squad: ${s.name} could not resume`, `Conversation ${id} did not start: see its pane. Only when that conversation is gone: squad up --fresh ${s.name}`);
    st.out += `  ${s.name} did not resume ${id}; it stays stopped. See its pane; only when that conversation is gone: squad up --fresh ${s.name}\n`;
    explainStuck(t, st, s.name, pane, r.err);
    st.failed = 1;
    return st;
  }
  if (r.ok) {
    mkdirSync(B(sd), { recursive: true }); writeFileSync(B(`${sd}/${s.name}.started`), '');
    st.resumed = id !== '';
    st.out += id !== '' ? `  resumed ${s.name} (${s.kind}, conversation ${id})\n` : `  started ${s.name} (${s.kind}${s.args ? ` ${s.args}` : ''})\n`;
    return st;
  }
  if (herdrStopped(t, st, r.err)) return st;
  st.out += `  ${s.name} did not become ready.\n`;
  explainStuck(t, st, s.name, pane, r.err);
  st.failed = 1;
  return st;
}
