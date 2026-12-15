// squad report (bash's src/read.sh), pure parts: HTML escaping, the small Markdown to HTML, the decisions of
// DECISIONS.md, the minutes and counts per task from the log, and a test report's acceptance rows.
import type { Line } from './codec.ts';

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// awk's records: the text's lines, the last one also without its newline
const records = (text: string): string[] => { const r = text.split('\n'); if (r[r.length - 1] === '') r.pop(); return r; };

function inline(x0: string): string {
  let x = x0.replace(/`[^`]+`/g, '<code>$&</code>').replace(/<code>`/g, '<code>').replace(/`<\/code>/g, '</code>');
  for (let m = /\*\*[^*]+\*\*/.exec(x); m; m = /\*\*[^*]+\*\*/.exec(x)) x = `${x.slice(0, m.index)}<b>${m[0].slice(2, -2)}</b>${x.slice(m.index + m[0].length)}`;
  let o = '';
  for (let m = /https?:\/\/[^ )<]+/.exec(x); m; m = /https?:\/\/[^ )<]+/.exec(x)) { o += `${x.slice(0, m.index)}<a href="${m[0]}">${m[0]}</a>`; x = x.slice(m.index + m[0].length); }
  return o + x;
}

// md_html: headings, lists, tables, code, bold, links; one output line per awk print
export function mdHtml(text: string): string {
  const out: string[] = [];
  let inl = false, intab = false;
  const closeAll = (): void => { if (inl) out.push('</ul>'); if (intab) out.push('</table></div>'); inl = false; intab = false; };
  for (const l of records(esc(text))) {
    const h = /^#+ /.exec(l);
    if (h) { closeAll(); const n = /^#+/.exec(l)![0].length; const lvl = Math.min(n + 1, 6); out.push(`<h${lvl}>${inline(l.slice(n + 1))}</h${lvl}>`); continue; }
    if (l.startsWith('|')) {
      if (/^\|[-: |]+\|$/.test(l)) continue;
      let tag = 'td';
      if (!intab) { closeAll(); out.push('<div class=tw><table>'); intab = true; tag = 'th'; }
      const c = l.split('|');
      out.push(`<tr>${c.slice(1, -1).map((x) => `<${tag}>${inline(x)}</${tag}>`).join('')}</tr>`);
      continue;
    }
    const li = /^ *[-*] /.exec(l) ?? /^ *[0-9]+\. /.exec(l);
    if (li) { if (intab) closeAll(); if (!inl) { out.push('<ul>'); inl = true; } out.push(`<li>${inline(l.slice(li[0].length))}</li>`); continue; }
    if (/^ *$/.test(l)) { closeAll(); continue; }
    closeAll(); out.push(`<p>${inline(l)}</p>`);
  }
  closeAll();
  return out.map((x) => `${x}\n`).join('');
}

const FIELDS = ['Time', 'Question', 'Options', 'Claude', 'GPT', 'Sources', 'Decision', 'Why', 'Status', 'See'];
// decisions_tsv: one line per decision: id \t title \t field=value ... (dash: the "·" of a title as the locale reads it)
export function decisionsTsv(text: string, dot: string): string[] {
  const out: string[] = [];
  let id = '', title = '', last = '', inComment = false;
  let v = new Map<string, string>();
  const flush = (): void => { if (id !== '') out.push([id, title, ...FIELDS.map((f) => `${f}=${v.get(f) ?? ''}`)].join('\t')); };
  const titleRe = new RegExp(`^## D-[0-9]+ *(?:${dot}|[:-])? *`);
  for (const l of records(text)) {
    if (l.includes('<!--')) inComment = true;
    if (inComment) { if (l.includes('-->')) inComment = false; continue; }
    if (/^## D-[0-9]+/.test(l)) { flush(); v = new Map(); id = l.trim().split(/[ \t]+/)[1] ?? ''; title = l.replace(titleRe, ''); last = ''; continue; }
    if (l.startsWith('## ')) { flush(); id = ''; continue; }
    if (id !== '' && /^- [A-Za-z]+:/.test(l)) { const key = l.trim().split(/[ \t]+/)[1]!.replace(/:$/, ''); v.set(key, l.replace(/^- [A-Za-z]+: */, '').replace(/\t/g, ' ')); last = key; continue; }
    if (id !== '' && /^  +[^ ]/.test(l) && last !== '') v.set(last, `${v.get(last) ?? ''} ${l.replace(/^ +/, '')}`);
  }
  flush();
  return out;
}
// a field of a decisions_tsv line
export const field = (row: string, k: string): string => row.split('\t').slice(2).filter((x) => x.startsWith(`${k}=`)).map((x) => x.slice(k.length + 1)).at(-1) ?? '';

// awk's %.6g of a number, as print and %s show it
const g6 = (n: number): string => (Number.isInteger(n) && Math.abs(n) < 1e16 ? String(n) : String(Number(n.toPrecision(6))));
// the leading number of a text, as awk's +0 reads it
const num = (s: string): number => { const m = /^[ \t]*[-+]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][-+]?[0-9]+)?/.exec(s); return m ? Number(m[0]) : 0; };

// task_stats_raw: id, merged|open, minutes total, dev, test, review, wait, changes, fails, blocked, stops, Claude points, Codex points
export function taskStats(log: readonly Line[], roles: ReadonlyMap<string, string>): string[] {
  const dfc = (y0: number, m: number, d: number): number => { const y = y0 - (m <= 2 ? 1 : 0); const era = Math.trunc((y >= 0 ? y : y - 399) / 400); const yoe = y - era * 400;
    const doy = Math.trunc((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1; return era * 146097 + yoe * 365 + Math.trunc(yoe / 4) - Math.trunc(yoe / 100) + doy; };
  const first = new Map<string, number>(), last = new Map<string, number>(), order: string[] = [];
  const open = new Map<string, number>(), ou = new Map<string, number | string>(), oc = new Map<string, number | string>();
  const dev = new Map<string, number>(), tst = new Map<string, number>(), rev = new Map<string, number>();
  const cost = new Map<string, number>(), ccost = new Map<string, number>(), meas = new Set<string>(), cmeas = new Set<string>(), unk = new Set<string>(), cunk = new Set<string>();
  const fails = new Map<string, number>(), blk = new Map<string, number>(), chg = new Map<string, number>(), stl = new Map<string, number>(), merged = new Map<string, number>();
  const inc = (m: Map<string, number>, k: string, by = 1): void => { m.set(k, (m.get(k) ?? 0) + by); };
  let prevsec = 0, oldday = 0;
  for (const l of log) {
    if (l.intent) continue;
    let day: number, t: string[];
    const dt = l.date.split(' ');
    if (dt.length === 2) { const d = dt[0]!.split('-'); t = dt[1]!.split(':'); day = dfc(num(d[0] ?? ''), num(d[1] ?? ''), num(d[2] ?? '')); }
    else { t = l.date.split(':'); if (num(t[0] ?? '') * 3600 + num(t[1] ?? '') * 60 + num(t[2] ?? '') < prevsec) oldday++; day = oldday; }
    prevsec = num(t[0] ?? '') * 3600 + num(t[1] ?? '') * 60 + num(t[2] ?? '');
    const now = day * 86400 + prevsec;
    let u: number | string = '', cx: number | string = '';
    for (const f of l.fields.slice(l.argStart - 1)) {
      if (/^u=[0-9]/.test(f)) u = num(f.slice(2).split('/')[0]!); else if (/^u=\?/.test(f)) u = '?';
      if (/^c=[0-9]/.test(f)) cx = num(f.slice(2).split('/')[0]!); else if (/^c=\?/.test(f)) cx = '?';
    }
    const id = l.task, s = l.seat, ev = l.event;
    if (id === '-' || id === '') continue;
    if (!first.has(id)) { first.set(id, now); order.push(id); }
    last.set(id, now);
    const key = `${s}\0${id}`;
    if (ev === 'DISPATCH') { open.set(key, now); ou.set(key, u); oc.set(key, cx); }
    else if (/^(DONE|BLOCKED|PASS|FAIL|APPROVE|CHANGES|CONTRACT)$/.test(ev) && open.has(key)) {
      const dur = now - open.get(key)!, st = roles.get(s) ?? '';
      inc(st === 'dev' ? dev : st === 'tester' ? tst : rev, id, dur);
      // a reading that was unknown, or that crossed a quota reset, makes the cost of the task unknown, never 0
      const o = ou.get(key)!;
      if (u === '?' || o === '?' || (u === '') !== (o === '')) unk.add(id); else if (u !== '' && o !== '') { if (u >= o) { inc(cost, id, (u as number) - (o as number)); meas.add(id); } else unk.add(id); }
      const p = oc.get(key)!;
      if (cx === '?' || p === '?' || (cx === '') !== (p === '')) cunk.add(id); else if (cx !== '' && p !== '') { if (cx >= p) { inc(ccost, id, (cx as number) - (p as number)); cmeas.add(id); } else cunk.add(id); }
      open.delete(key);
    }
    if (ev === 'FAIL') inc(fails, id);
    if (ev === 'BLOCKED') inc(blk, id);
    if (ev === 'CHANGES') inc(chg, id);
    if (/^(SEAT_)?(STALLED|DEAD|LOGIN)$/.test(ev) || ev === 'SEAT_BLOCKED') inc(stl, id);
    if (ev === 'MERGE' || ev === 'CANDIDATE_MERGED') merged.set(id, now);
  }
  const m60 = (x: number): number => Math.trunc(x / 60);
  return order.map((id) => {
    const end = merged.has(id) ? merged.get(id)! : last.get(id)!, tot = end - first.get(id)!;
    const w = Math.max(0, tot - (dev.get(id) ?? 0) - (tst.get(id) ?? 0) - (rev.get(id) ?? 0));
    return [id, merged.has(id) ? 'merged' : 'open', m60(tot), m60(dev.get(id) ?? 0), m60(tst.get(id) ?? 0), m60(rev.get(id) ?? 0), m60(w), chg.get(id) ?? 0, fails.get(id) ?? 0, blk.get(id) ?? 0, stl.get(id) ?? 0,
      unk.has(id) || !meas.has(id) ? '?' : g6(cost.get(id) ?? 0), cunk.has(id) || !cmeas.has(id) ? '?' : g6(ccost.get(id) ?? 0)].join('\t');
  });
}

// report_rows: "<number> <result>" from a test report's acceptance table; the result is one word
export function reportRows(text: string): string[] {
  const out: string[] = [];
  let on = false, seen = false;
  for (const l of records(text)) {
    if (/^#+ .*[Aa]cceptance/.test(l) || /^\**[Aa]cceptance\**:? *$/.test(l)) { on = true; continue; }
    if (on && /^\| *[0-9]+ *\|/.test(l)) {
      const a = l.split('|');
      const n = (a[1] ?? '').replace(/ /g, '');
      let r = (a[2] ?? '').replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/[*`_]/g, '').replace(/^ +| +$/g, '');
      r = /^(not met|not-met|fail|failed)( |$)/.test(r) ? 'fail' : /^(met|pass|passed)( |$)/.test(r) ? 'pass' : /^pending( |$)/.test(r) ? 'pending'
        : /^unavailable( |$)/.test(r) ? 'unavailable' : /^inconclusive( |$)/.test(r) ? 'inconclusive' : 'unknown';
      out.push(`${n} ${r}`); continue;
    }
    if (on && seen && !l.startsWith('|')) break;
    if (on && l.startsWith('|')) seen = true;
  }
  return out;
}
