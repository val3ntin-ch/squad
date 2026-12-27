// squad report (bash's report_html, report_text and cmd_report): the page in .team/report.html, opened with --open;
// --live: the text view, drawn again every 20 s, "o" opens the page, "q" ends it.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readlinkSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Line } from '../core/codec.ts';
import { decisionsTsv, esc, field, mdHtml, reportRows, taskStats } from '../core/report.ts';
import { reviewRound } from '../core/guards.ts';
import { inCase } from '../core/look.ts';
import { clip, planState, seatFollow, seatPhase, taskTitle, tasksDone } from '../core/watch-a.ts';
import { heavyDir } from './busy.ts';
import { Die } from './die.ts';
import { herdr } from './herdr.ts';
import { readLines } from './ledger.ts';
import { nowS, type Team } from './seat.ts';
import { tokenStats } from './tokens.ts';
import { agoMin } from './watch-a.ts';
import { utf8Locale, utf8 } from './bytes.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const raw = (f: string): string | undefined => { try { return readFileSync(B(f)).toString('latin1'); } catch { return undefined; } };
const nonEmpty = (f: string): boolean => { try { return statSync(B(f)).size > 0; } catch { return false; } };
const u8 = (s: string): string => Buffer.from(s, 'utf8').toString('latin1'); // a literal as its UTF-8 bytes
const DOT = u8('·'), DASH = u8('—'), ELL = u8('…');
// characters as bash counts them in a UTF-8 locale: a broken byte counts as one
const charLen = (s: string): number => { let n = 0; for (let i = 0; i < s.length; n++) i += clip(1, s.slice(i)).length || 1; return n; };
const len = (s: string): number => (utf8Locale() ? charLen(s) : s.length);
// fit: at most n characters, the last one "…" when cut (bash: LC_ALL=en_US.UTF-8)
const fit = (n0: number, x: string): string => { const n = Math.max(1, n0); return charLen(x) <= n ? x : `${clip(n - 1, x)}${ELL}`; };
// read with IFS=<tab>: runs of tabs split, the last name takes the rest
const readTabs = (line: string, n: number): string[] => {
  const s = line.replace(/^\t+/, '').replace(/\t+$/, '');
  const out: string[] = []; let rest = s;
  for (let i = 0; i < n - 1; i++) { const m = /\t+/.exec(rest); if (!m) { out.push(rest); rest = ''; continue; } out.push(rest.slice(0, m.index)); rest = rest.slice(m.index + m[0].length); }
  out.push(rest);
  return out;
};
const tail = (text: string, n: number): string => { const r = text.split('\n'); const end = r[r.length - 1] === '' ? r.length - 1 : r.length; return r.slice(Math.max(0, end - n), end).map((x) => `${x}\n`).join(''); };
const stamp = (withSec: boolean): string => { const d = new Date(); const p = (x: number): string => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}${withSec ? `:${p(d.getSeconds())}` : ''}`; };

const HEAD = `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>squad report</title>
<style>
:root{--bg:#f7f7f5;--fg:#1d1d1b;--mut:#6b6b66;--card:#fff;--line:#e3e2dd;--acc:#2f5bd3;--warn:#b25b00;--ok:#1f7a4a;--bad:#b3261e;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ecebe6;--mut:#a3a29b;--card:#1e1e1c;--line:#34332f;--acc:#8fa8ff;--warn:#f0a35a;--ok:#5cc58e;--bad:#ff8a80;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
header{padding:20px 16px 0;max-width:1100px;margin:auto}h1{margin:0 0 4px;font-size:22px}.sub{color:var(--mut);margin:0 0 12px}
nav{display:flex;flex-wrap:wrap;gap:6px;border-bottom:1px solid var(--line);padding-bottom:8px}
nav button,.f button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:999px;padding:6px 14px;cursor:pointer;min-height:36px}
nav button[aria-selected=true],.f button[aria-pressed=true]{background:var(--acc);border-color:var(--acc);color:#fff}
main{max-width:1100px;margin:auto;padding:16px}section[hidden]{display:none}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:0 0 12px}
.card h3{margin:0 0 8px;font-size:16px}dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:0}dt{color:var(--mut)}dd{margin:0;overflow-wrap:anywhere}
.badge{display:inline-block;font-size:12px;padding:2px 8px;border-radius:999px;border:1px solid currentColor;margin-left:6px}
.prov{color:var(--warn)}.final{color:var(--ok)}.empty{color:var(--mut)}
.tw{overflow-x:auto}table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}th{color:var(--mut);font-weight:600}
td.n{text-align:right;font-variant-numeric:tabular-nums}code{font-size:13px;background:color-mix(in srgb,var(--line) 50%,transparent);padding:1px 4px;border-radius:4px}
details{margin-top:8px}summary{cursor:pointer;color:var(--acc)}.f{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}a{color:var(--acc)}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px}
@media (prefers-reduced-motion:no-preference){nav button,.f button{transition:background .15s}}
</style>
`;
const FOOT = `<script>
const tabs=[...document.querySelectorAll('nav button')],secs=[...document.querySelectorAll('main section')];
function show(t){tabs.forEach(b=>b.setAttribute('aria-selected',b.dataset.t===t));secs.forEach(s=>s.hidden=s.id!==t);try{localStorage.setItem('squad-tab',t)}catch(e){}}
tabs.forEach(b=>b.onclick=()=>show(b.dataset.t));let t='To-test';try{t=localStorage.getItem('squad-tab')||t}catch(e){}show(t);
document.querySelectorAll('.f button').forEach(b=>b.onclick=()=>{document.querySelectorAll('.f button').forEach(x=>x.setAttribute('aria-pressed',x===b));
document.querySelectorAll('.dec').forEach(c=>c.hidden=!(b.dataset.f==='all'||c.dataset.k===b.dataset.f))});
</script>
`;

const dotRe = (): string => (utf8Locale() ? '\xc2\xb7' : '[\xc2\xb7]'); // awk's [·:-]: one character, or one byte in the C locale
const decisions = (t: Team): string[] => { const x = raw(`${t.teamDir}/DECISIONS.md`); return x === undefined ? [] : decisionsTsv(x, dotRe()); };
const section = (f: string, empty: string): string => (nonEmpty(f) ? mdHtml(raw(f)!) : `<p class=empty>${empty}</p>\n`);

export function reportHtml(t: Team, repo: string): string {
  const out = `${t.teamDir}/report.html`;
  const log = readLines(t.teamDir);
  const roles = new Map(t.conf.seats.map((s) => [s.name, s.role]));
  const stats = taskStats(log, roles);
  let h = HEAD;
  h += `<header><h1>squad ${DOT} ${esc(basename(repo))}</h1><p class=sub>Built ${stamp(false)} from ${esc(t.teamDir)}. Open again after <code>squad report</code>; the report tab in herdr refreshes by itself.</p>\n`;
  h += '<nav role=tablist>\n';
  h += ['To test', 'Decisions', 'Observer', 'Timeline', 'QA', 'Cost', 'Events'].map((k) => `<button role=tab data-t="${k.replace(/ /g, '-')}">${k}</button>`).join('');
  h += '</nav></header><main>\n';
  h += `<section id=To-test><div class=card><h3>To test</h3><p class=sub>Decisions that change what you see. Look where it says, then answer with <code>squad feedback "${ELL}"</code>.</p>\n`;
  const dec = decisions(t);
  const tt = dec.map((r) => { const f = r.split('\t'); return { s: field(r, 'Status'), row: `${f[0]}\t${f[1]}\t${field(r, 'See') || '-'}\t${field(r, 'Decision') || '-'}` }; })
    .filter((x) => /^(to test|provisional)/.test(x.s)).map((x) => x.row);
  if (tt.length) {
    h += '<div class=tw><table><tr><th>Decision</th><th>Where to look</th><th>What was decided</th></tr>\n';
    for (const r of tt) { const [id = '', title = '', see = '', d = ''] = r.split('\t'); h += `<tr><td>${esc(id)} ${DOT} ${esc(title)}</td><td>${esc(see || DASH)}</td><td>${esc(d)}</td></tr>\n`; }
    h += '</table></div>\n';
  } else h += '<p class=empty>Nothing to test right now.</p>\n';
  h += '</div><div class=card><h3>Your feedback</h3>\n' + section(`${t.teamDir}/FEEDBACK.md`, 'No feedback yet.');
  h += '</div></section>\n';
  h += '<section id=Decisions><div class=f><button data-f=all aria-pressed=true>All</button><button data-f=prov aria-pressed=false>Open for the owner</button><button data-f=final aria-pressed=false>Final</button></div>\n';
  if (dec.length) {
    for (const r of dec) {
      const [id = '', title = '', ...fs] = r.split('\t'), fields = fs.join('\t');
      const status = fs.filter((x) => x.startsWith('Status=')).map((x) => x.slice(7)).join('\n');
      const k = status.startsWith('final') ? 'final' : 'prov'; // provisional and "to test" both wait for the owner
      h += `<div class="card dec" data-k=${k}><h3>${esc(id)} ${DOT} ${esc(title)}<span class="badge ${k}">${esc(status || 'no status')}</span></h3><dl>\n`;
      for (const v of fields.split('\t')) {
        if (v === '') continue;
        const i = v.indexOf('=');
        const dd = mdHtml(`${i >= 0 ? v.slice(i + 1) : v}\n`).split('\n').map((x) => x.replace(/^<p>/, '').replace(/<\/p>$/, '')).join('\n').replace(/\n+$/, '');
        h += `<dt>${esc(i >= 0 ? v.slice(0, i) : v)}</dt><dd>${dd}</dd>\n`;
      }
      h += '</dl>\n';
      for (const g of fields.split('\t').filter((x) => x.startsWith('GPT=')).map((x) => x.slice(4))) {
        for (const cf of g.match(/consult\/[0-9]+\.md/g) ?? []) {
          if (existsSync(B(`${t.teamDir}/${cf}`))) h += `<details><summary>GPT consult (${cf})</summary>${mdHtml(raw(`${t.teamDir}/${cf}`) ?? '')}</details>\n`;
        }
      }
      h += '</div>\n';
    }
  } else h += '<p class=empty>No decisions recorded yet (DECISIONS.md).</p>\n';
  h += '</section>\n';
  h += '<section id=Observer><div class=card><h3>Now</h3>\n' + section(`${t.teamDir}/observer/NOW.md`, 'The observer has not written a pass yet.');
  h += '</div><div class=card><h3>Suggestions</h3>\n' + section(`${t.teamDir}/observer/SUGGESTIONS.md`, 'No suggestions yet.');
  h += '</div><div class=card><h3>Lessons for the next run</h3>\n' + section(`${t.teamDir}/LESSONS.md`, 'No lessons yet (written at the end of a run).');
  h += '</div></section>\n';
  const est = stats.map(esc);
  h += '<section id=Timeline><div class=card><h3>Minutes per task</h3><p class=sub>From events.log: dispatch to report per seat; wait = the rest (queues, the lead, the human).</p><div class=tw><table><tr><th>Task</th><th>State</th><th>Total</th><th>Dev</th><th>Test</th><th>Review</th><th>Wait</th></tr>\n';
  for (const r of est) { const f = r.split('\t'); h += `<tr><td>${f[0]}</td><td>${f[1]}</td>${[2, 3, 4, 5, 6].map((i) => `<td class=n>${f[i]}</td>`).join('')}</tr>\n`; }
  h += '</table></div></div></section>\n';
  h += '<section id=QA><div class=card><h3>Quality per task</h3><div class=tw><table><tr><th>Task</th><th>Contract</th><th>Review rounds</th><th>Changes asked</th><th>Tester FAIL</th><th>BLOCKED</th><th>Stops</th><th>Rows not verified (latest test)</th></tr>\n';
  for (const r of est) {
    const [id = '', , , , , , , chg = '', fails = '', blk = '', stl = ''] = readTabs(r, 13);
    const rounds = reviewRound(log, t.conf, id) - 1;
    const contract = existsSync(B(`${t.teamDir}/reports/${id}-contract.md`)) ? 'yes' : 'no';
    const test = raw(`${t.teamDir}/reports/${id}-test.md`);
    const nv = test === undefined ? '' : reportRows(test).map((x) => x.split(' ')).filter((x) => x[1] !== 'pass').map((x) => `${x[0]}(${x[1]})`).join(', ');
    h += `<tr><td>${id}</td><td>${contract}</td><td class=n>${rounds}</td><td class=n>${chg}</td><td class=n>${fails}</td><td class=n>${blk}</td><td class=n>${stl}</td><td>${nv || DASH}</td></tr>\n`;
  }
  h += '</table></div></div></section>\n';
  h += `<section id=Cost><div class=card><h3>Cost per task</h3><p class=sub>Minutes from events.log. Claude and Codex 5-hour usage in percentage points, measured between dispatch and report when it was recorded; plan windows are shared by all seats, so this is an estimate, not exact tokens. Tokens: input ${DOT} cache read ${DOT} cache write ${DOT} output, from the session files of the seats between dispatch and report (squad tokens); "+ ?": the part of one seat is not measured.</p><div class=tw><table><tr><th>Task</th><th>Seat minutes (dev + test + review)</th><th>Claude 5h points</th><th>Codex 5h points</th><th>Tokens</th></tr>\n`;
  const tok = new Map<string, string>();
  for (const r of tokenStats(t.teamDir, t.conf)) {
    const f = r.split('\t');
    if (f[0] !== '*' && f[1] === '*') tok.set(esc(f[0]!), esc(f[2] === '?' ? '?' : `${f[3]} ${DOT} ${f[4]} ${DOT} ${f[5]} ${DOT} ${f[6]}${f[7] === '?' ? ' + ?' : ''}`));
  }
  for (const r of est) {
    const f = r.split('\t');
    const pts = (x: string): string => (x === '?' ? '?' : Number(x) > 0 ? x : DASH);
    h += `<tr><td>${f[0]}</td><td class=n>${Number(f[3]) + Number(f[4]) + Number(f[5])}</td><td class=n>${pts(f[11]!)}</td><td class=n>${pts(f[12]!)}</td><td class=n>${tok.get(f[0]!) ?? '?'}</td></tr>\n`;
  }
  h += '</table></div></div></section>\n';
  h += `<section id=Events><div class=card><h3>Last 200 events</h3><pre>\n${esc(tail(raw(`${t.teamDir}/events.log`) ?? '', 200))}</pre></div></section></main>\n`;
  h += FOOT;
  writeFileSync(B(`${out}.tmp.${process.pid}`), B(h)); renameSync(B(`${out}.tmp.${process.pid}`), B(out));
  return out;
}

const PHASE = (p: string): string => (/PASSED$|^(MERGED|APPROVED|PLAN APPROVED)$/.test(p) ? 'grn' : /FAILED$|^(CHANGES ASKED|BLOCKED|NEEDS YOU)$/.test(p) ? 'red'
  : /^WAITS|^(CONTRACT WRITTEN|IN CRITIQUE)$/.test(p) ? 'yel' : /^(idle|WATCHING|DONE)$/.test(p) ? 'sub' : 'blu');
const EV_PHASE: Record<string, string> = { PASS: 'TEST PASSED', FAIL: 'TEST FAILED', MERGE: 'MERGED', APPROVE: 'APPROVED', CHANGES: 'CHANGES ASKED', BLOCKED: 'BLOCKED' };
const pad = (s: string, n: number): string => s + ' '.repeat(Math.max(0, n - s.length));
const rpad = (s: string, n: number): string => ' '.repeat(Math.max(0, n - s.length)) + s;

// report_text: what each seat does now, what waits for the owner, the observer, the tasks, the newest events
export function reportText(t: Team, repo: string): string {
  const colour = process.stdout.isTTY === true && !process.env.NO_COLOR;
  const w = Number(process.env.COLUMNS || (process.stdout.isTTY ? process.stdout.columns || 100 : 100));
  const e = '\x1b';
  const rgb = (hx: string): string => (colour ? `${e}[38;2;${parseInt(hx.slice(1, 3), 16)};${parseInt(hx.slice(3, 5), 16)};${parseInt(hx.slice(5, 7), 16)}m` : '');
  const R = colour ? `${e}[0m` : '', Bd = colour ? `${e}[1m` : '', Dm = colour ? `${e}[2m` : '';
  const C = { grn: rgb('#a6e3a1'), red: rgb('#f38ba8'), yel: rgb('#f9e2af'), blu: rgb('#89b4fa'), mau: rgb('#cba6f7'), pnk: rgb('#f5c2e7'), pch: rgb('#fab387'), txt: rgb('#cdd6f4'), sub: rgb('#7f849c') };
  const SURF = colour ? `${e}[48;2;49;50;68m` : '';
  const roleC = (r: string): string => ({ lead: C.mau, dev: C.blu, tester: C.grn, reviewer: C.yel, observer: C.pnk, planner: rgb('#b4befe'), critic: C.pch } as Record<string, string>)[r] ?? C.txt;
  const phaseC = (p: string): string => C[PHASE(p) as keyof typeof C];
  const head = (title: string, c: string, sub = ''): string => `\n ${c}${u8('▍')}${R}${Bd}${title}${R} ${Dm}${sub}${R}\n`;
  const log = readLines(t.teamDir);
  const tasks = raw(`${t.teamDir}/TASKS.md`);
  const done = tasks === undefined ? undefined : tasksDone(tasks);
  let own = ''; try { const v = readlinkSync(B(`${heavyDir()}/lock`), 'latin1').split(':'); own = `${v[0]}:${v[2] ?? ''}`; } catch { /* free */ }
  const lock = own === '' ? 'lock free' : `lock: ${own.split('@')[0]} ${Math.trunc((nowS() - Number(own.slice(own.lastIndexOf(':') + 1))) / 60)}m`;
  const list = herdr(t.teamDir, ['agent', 'list']);
  let agents: unknown[] = [];
  try { const a = (JSON.parse(list.ok ? list.out : '') as { result?: { agents?: unknown } }).result?.agents; if (Array.isArray(a)) agents = a; } catch { /* herdr away: every seat shows off */ }
  const get = (a: unknown, k: string): unknown => (a !== null && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined);
  const names = ` ${t.conf.seats.map((s) => s.name).join(' ')} `;
  const needs = agents.filter((a) => get(a, 'agent_status') === 'blocked' && typeof get(a, 'name') === 'string' && names.includes(` ${u8(get(a, 'name') as string)} `)).length;
  let out = colour ? `${e}[H${e}[2J` : '';
  const line = ` squad ${DOT} ${basename(repo)}   ${done?.merged ?? 0}/${done?.total ?? 0} merged   ${lock}   ${needs > 0 ? `${needs} need you` : 'nobody waits'}`;
  out += `${SURF}${Bd}${C.txt}${line}${R}${SURF}`;
  out += ' '.repeat(w - len(line) - 26 > 0 ? w - len(line) - 26 : 1);
  out += `${Dm}${C.sub} o: HTML page ${DOT} q: quit  ${R}\n`;
  const hm = (): string => stamp(false).slice(11);
  out += head('NOW', C.blu, hm());
  const plan = planState(log);
  for (const s of t.conf.seats) {
    const ag = agents.filter((a) => get(a, 'name') === utf8(s.name)).map((a) => get(a, 'agent_status'))[0];
    const st = ag === undefined || ag === null || ag === false ? 'off' : typeof ag === 'string' ? u8(ag) : JSON.stringify(ag);
    const ph = seatPhase(log, s.name, s.role, t.conf.settings.get('test_once') === 'on');
    let task = ph?.task ?? '', phase = ph?.phase ?? '', when = agoMin(ph?.when ?? '');
    phase = ph === undefined ? '' : seatFollow(log, task, phase, s.role, ph.at);
    let title = task.startsWith('T-') && tasks !== undefined ? taskTitle(tasks, task) : '';
    let icon: string, ic: string;
    if (st === 'working') { icon = u8('●'); ic = C.grn; } else if (st === 'blocked') { icon = u8('◆'); ic = C.red; phase = 'NEEDS YOU'; } else if (st === 'idle' || st === 'done') { icon = u8('○'); ic = C.sub; } else { icon = DOT; ic = C.sub; phase = 'off'; }
    if (s.role === 'observer') { task = ''; title = ''; when = ''; if (phase !== 'NEEDS YOU' && phase !== 'off') phase = 'WATCHING'; }
    if (s.role === 'planner' && plan !== undefined) { task = plan.task; if (phase !== 'NEEDS YOU' && phase !== 'off') phase = plan.phase; when = agoMin(plan.when); title = plan.goal; }
    if (phase === '') phase = 'idle';
    const rc = roleC(s.role), pc = phaseC(phase);
    out += `  ${ic}${icon}${R} ${Bd}${rc}${pad(s.name, 9)}${R} ${rc}${Dm}${pad(s.role, 8)}${R} ${pc}${Bd}${pad(phase, 15)}${R} ${C.txt}${pad(task, 14)}${R} ${C.txt}${w - 76 < 8 ? '' : fit(w - 76, title)}${R} ${C.sub}${when}${R}\n`;
  }
  const fbText = raw(`${t.teamDir}/FEEDBACK.md`);
  const fbN = fbText === undefined ? 0 : fbText.split('\n').filter((l) => l.startsWith('- Status: open')).length;
  const fb = fbN === 0 ? '' : String(fbN);
  const tt = decisions(t).filter((r) => !field(r, 'Status').startsWith('final')).map((r) => { const f = r.split('\t'); return `${f[0]}\t${f[1]}\t${field(r, 'See')}`; }).slice(0, 8);
  const owner = inCase(t.conf.settings.get('owner_name') ?? 'the owner', true);
  out += head(`WAITS FOR ${owner}`, C.yel, `${tt.filter((x) => x !== '').length} to test ${DOT} then: squad feedback "${ELL}"${fb ? ` ${DOT} your feedback open: ${fb}` : ''}`);
  if (tt.length === 0) out += `  ${C.sub}nothing to test${R}\n`;
  for (const r of tt) {
    const [id = '', what = '', see = ''] = readTabs(r, 3);
    out += `  ${C.yel}${Bd}${id}${R}  ${C.txt}${fit(w - 10, what)}${R}\n`;
    out += `         ${C.sub}look:${R} ${Dm}${fit(w - 16, see || '?')}${R}\n`;
  }
  out += head('OBSERVER', C.pnk, 'every 20 min');
  const now = `${t.teamDir}/observer/NOW.md`;
  if (nonEmpty(now)) {
    const h: string[] = [], lo: string[] = [];
    for (const l of raw(now)!.split('\n')) { if (l.startsWith('# ')) { h.push(l); lo.push(''); } else if (l.startsWith('Largest loss:') && h.length) lo[h.length - 1] = l; }
    if (h.length) {
      let same = 1; while (same < h.length && lo[same] === lo[0]) same++;
      const rows = [`${C.sub}\t${h[0]!.replace(/^# */, '')}`, `${C.txt}\tLargest loss: ${lo[0]!.replace(/^Largest loss: */, '')}`];
      if (same > 1) rows.push(`${C.sub}\tthe same for ${same} passes (since ${h[same - 1]!.replace(/^# */, '')})`);
      for (const r of rows) { const [c = '', x = ''] = readTabs(r, 2); out += `  ${c}${fit(w - 4, x)}${R}\n`; }
    }
  } else out += `  ${C.sub}no pass yet${R}\n`;
  const sug = raw(`${t.teamDir}/observer/SUGGESTIONS.md`);
  if (sug !== undefined) {
    let tl = ''; const open: string[] = [];
    for (const l of sug.split('\n')) { if (l.startsWith('## ')) tl = l; if (/^- status: *open/.test(l.replace(/[A-Z]/g, (c) => c.toLowerCase())) && tl !== '') { open.push(tl.replace(/^#+ */, '')); tl = ''; } }
    for (const x of open.slice(0, 4)) out += `  ${C.pnk}${u8('→')}${R} ${fit(w - 6, x)}\n`;
  }
  out += head('TASKS', C.grn, `minutes: total ${DOT} dev ${DOT} test ${DOT} review ${DOT} wait ${u8('│')} changes ${DOT} fails ${u8('│')} cost: Claude ${DOT} Codex 5h points`);
  const stats = taskStats(log, new Map(t.conf.seats.map((s) => [s.name, s.role])));
  for (const r of stats.slice(-12)) {
    const [id = '', stt = '', tot = '', dv = '', te = '', rv = '', wt = '', ch = '', fl = '', , , cc = '', cx = ''] = readTabs(r, 14);
    const pc = stt === 'merged' ? C.grn : stt === 'open' ? C.blu : C.sub;
    const wc = Number(wt || 0) >= 60 ? C.pch : C.txt, fc = Number(fl || 0) > 0 ? C.red : C.txt;
    out += `  ${Bd}${C.txt}${pad(id, 15)}${R} ${pc}${pad(stt, 7)}${R} ${C.txt}${rpad(tot, 5)} ${DOT} ${rpad(dv, 4)} ${DOT} ${rpad(te, 4)} ${DOT} ${rpad(rv, 4)} ${DOT} ${wc}${rpad(wt, 5)}${C.txt} ${u8('│')} ${ch} ${DOT} ${fc}${fl}${R} ${u8('│')} ${C.sub}${cc || '0'} ${DOT} ${cx || '0'}${R}\n`;
  }
  out += head('EVENTS', C.mau, 'newest last');
  const evs = log.filter((l) => !l.intent && l.event !== 'OBSERVE' && l.event !== '').map((l) => eventRow(l)).slice(-6);
  for (const x of evs) {
    const m = /^[ \t]*(\S*)[ \t]*(\S*)[ \t]*(\S*)[ \t]*(\S*)[ \t]*(.*?)[ \t]*$/.exec(x)!;
    const [tm, seat, tk, ev, rest] = [m[1]!, m[2]!, m[3]!, m[4]!, m[5]!];
    const pc = phaseC(EV_PHASE[ev] ?? 'x');
    let rc = C.txt; for (const s of t.conf.seats) if (s.name === seat) rc = roleC(s.role);
    out += `  ${C.sub}${tm.replace(/:[^:]*$/, '')}${R}  ${rc}${pad(seat, 10)}${R} ${pad(tk, 15)} ${pc}${Bd}${ev}${R} ${Dm}${w - 50 < 8 ? '' : fit(w - 50, rest)}${R}\n`;
  }
  return out;
}
// one line of the EVENTS list: time, seat, task, event, the details
function eventRow(l: Line): string {
  let x = l.raw;
  for (let i = 1; i < l.argStart; i++) x = x.replace(/^[ \t]*[^ \t]+[ \t]*/, '');
  return `${l.date.replace(/.* /, '')} ${l.seat} ${l.task} ${l.event} ${x}`;
}

// open_url: open, else xdg-open; its exit code
const openUrl = (p: string): number => {
  for (const o of ['open', 'xdg-open']) if (spawnSync('sh', ['-c', `command -v ${o}`], { stdio: 'ignore' }).status === 0) return spawnSync(o, [Buffer.from(p, 'latin1').toString()], { stdio: 'inherit' }).status ?? 1;
  return 0;
};

export async function report(t: Team, repo: string, args: readonly string[]): Promise<string> {
  if (args[0] === '--open') { const code = openUrl(reportHtml(t, repo)); if (code !== 0) throw new Die({ message: '', code }); return ''; }
  if (args[0] !== '--live') return `${reportHtml(t, repo)}\n`;
  for (;;) {
    process.stdout.write(B(reportText(t, repo)));
    reportHtml(t, repo);
    const key = await readKey(20);
    if (key === '\x03') process.exit(130); // raw mode: Ctrl-C is a key, not a signal
    if (key === 'o' || key === 'O') openUrl(`${t.teamDir}/report.html`);
    else if (key === 'q' || key === 'Q') return '';
  }
}

// read -rsn1 -t 20: one key, or '' after the time
function readKey(secs: number): Promise<string> {
  return new Promise((res) => {
    const stdin = process.stdin;
    let done = false;
    const end = (k: string): void => { if (done) return; done = true; clearTimeout(timer); stdin.removeListener('data', on); stdin.removeListener('end', onEnd); if (stdin.isTTY) stdin.setRawMode(false); stdin.pause(); res(k); };
    const on = (b: Buffer): void => end(b.toString('latin1').slice(0, 1));
    const onEnd = (): void => end('');
    const timer = setTimeout(() => end(''), secs * 1000);
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.on('data', on); stdin.on('end', onEnd); stdin.resume();
  });
}
