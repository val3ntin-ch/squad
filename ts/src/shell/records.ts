// The owner's feedback and the decision record (ticket 048e), as bash's cmd_feedback and cmd_decisions.
import { Effect } from 'effect';
import { copyFileSync, appendFileSync, readFileSync, rmSync, statSync } from 'node:fs';
import { Die } from './die.ts';
import { readLines, transactSync } from './ledger.ts';
import { mutex } from './mutex.ts';
import { leadLine } from './queue.ts';
import { SEAT_NOW, type Team } from './seat.ts';
import { clip, utf8Locale } from './bytes.ts';
import { squadHome } from './self.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const readOr = (p: string): string | undefined => { try { return readFileSync(B(p)).toString('latin1'); } catch { return undefined; } };
const isFile = (p: string): boolean => { try { return statSync(B(p)).isFile(); } catch { return false; } };
const fail = (message: string, out = '') => Effect.fail(new Die({ message, code: 1, out }));
const log = (t: Team, seat: string, event: string, detail: string): void => { transactSync(t.teamDir, t.conf, () => ({ ok: true, events: [{ seat, task: '-', event, detail }] })); };
const DOT = Buffer.from('·', 'utf8').toString('latin1');
const stamp = (): string => { const d = new Date(), p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };

// squad feedback "<text>" | --file <path>: a numbered entry in FEEDBACK.md, an event, and a line for the lead
export const feedback = (t: Team, args: readonly string[]) => Effect.gen(function* () {
  let text: string;
  if (args[0] === '--file') { if (!isFile(args[1] ?? '')) return yield* fail('usage: squad feedback --file <path>'); text = (readOr(args[1]!) ?? '').replace(/\n+$/, ''); }
  else if ((args[0] ?? '') === '') return yield* fail('usage: squad feedback "<what you saw and what you want>"  (or --file <path>)');
  else text = args.join(' ');
  if (text.replace(/[ \t\n\v\f\r]/g, '') === '') return yield* fail('the feedback is empty.');
  if ((process.env.TEAM_ROLE ?? '') !== '') return yield* fail(`only ${t.conf.settings.get('owner_name') ?? 'the owner'} gives feedback (an agent's pane cannot).`);
  const f = `${t.teamDir}/FEEDBACK.md`, lock = `${t.teamDir}/.feedback.lock`;
  const held = mutex(lock, undefined, true); // create, number and append under one lock
  if (held !== '') return yield* fail(held);
  let n = 1;
  try {
    if (!isFile(f)) copyFileSync(B(`${squadHome()}/templates/FEEDBACK.md`), B(f));
    // the highest F-number + 1: a pasted note with its own headings, or a deleted entry, never repeats an id
    const ns = (readOr(f) ?? '').split('\n').map((l) => new RegExp(`^## F-0*([0-9]{1,15}) ${DOT} `).exec(l)?.[1]).filter((x): x is string => x !== undefined).map(Number);
    n = (ns.length ? Math.max(...ns) : 0) + 1;
    while ((readOr(f) ?? '').split('\n').some((l) => l.startsWith(`## F-${n} ${DOT} `))) n++; // after a number too long to count from
    appendFileSync(B(f), B(`\n## F-${n} ${DOT} ${stamp()}\n\n${text}\n\n- Status: open\n`));
  } finally { rmSync(B(lock), { force: true }); }
  const first = text.split('\n')[0]!;
  log(t, 'owner', 'FEEDBACK', `F-${n} ${clip(first, 80)}`);
  const owner = t.conf.settings.get('owner_name') ?? 'the owner';
  if (leadLine(t, `[squad] Feedback F-${n} from ${owner} in ${t.teamDir}/FEEDBACK.md: ${clip(first, 120)}. Turn it into a brief or a decision, then mark F-${n} done with its id. (Notification: first finish what you were doing.)`)) {
    return `F-${n} saved and sent to ${t.conf.lead}.\n`;
  }
  return `F-${n} saved in .team/FEEDBACK.md and held: ${t.conf.lead} shows a dialog or its usage limit, or cannot be reached now (${SEAT_NOW}). squad watch sends it when ${t.conf.lead} is free.\n`;
});

const FIELDS = ['Time', 'Question', 'Options', 'Claude', 'GPT', 'Sources', 'Decision', 'Why', 'Status', 'See']; // See: optional
interface Decision { readonly id: string; readonly title: string; readonly v: ReadonlyMap<string, string> }

// decisions_tsv: each decision of DECISIONS.md with its fields (awk in the C locale: a byte class matches one byte)
export function decisionsOf(text: string): Decision[] {
  const out: Decision[] = [];
  let id = '', title = '', last = '', v = new Map<string, string>(), comment = false;
  const flush = (): void => { if (id !== '') out.push({ id, title, v }); };
  const rows = text.split('\n'); if (rows[rows.length - 1] === '') rows.pop();
  for (const l of rows) {
    if (l.includes('<!--')) comment = true;
    if (comment) { if (l.includes('-->')) comment = false; continue; }
    // bash's [·:-] is one character in a UTF-8 locale, one byte in the C locale
    if (/^## D-[0-9]+/.test(l)) { flush(); v = new Map(); id = l.trim().split(/[ \t]+/)[1] ?? ''; title = l.replace(utf8Locale() ? /^## D-[0-9]+ *(?:\xc2\xb7|[:-])? */ : /^## D-[0-9]+ *[\xc2\xb7:-]? */, '').replace(/\t/g, ' '); last = ''; continue; }
    if (l.startsWith('## ')) { flush(); id = ''; continue; }
    if (id !== '' && /^- [A-Za-z]+:/.test(l)) { last = (l.trim().split(/[ \t]+/)[1] ?? '').replace(/:$/, ''); v.set(last, l.replace(/^- [A-Za-z]+: */, '').replace(/\t/g, ' ')); continue; }
    if (id !== '' && /^  +[^ ]/.test(l) && last !== '') v.set(last, `${v.get(last) ?? ''} ${l.replace(/^ +/, '')}`);
  }
  flush();
  return out;
}

// squad decisions [--check]: the list; --check: every field filled, each decision and status change in the log once
export const decisions = (t: Team, args: readonly string[]) => Effect.gen(function* () {
  const text = readOr(`${t.teamDir}/DECISIONS.md`);
  if (text === undefined) return yield* fail(`there is no ${t.teamDir}/DECISIONS.md.`);
  const ds = decisionsOf(text);
  const status = (d: Decision): string => d.v.get('Status') ?? '';
  if (args[0] !== '--check') return ds.map((d) => `${d.id.padEnd(6)} ${status(d).slice(0, 13).padEnd(14)} ${d.title}\n`).join('');
  const bad: string[] = [];
  for (const d of ds) {
    let needSee = false, see = '';
    for (const k of FIELDS) {
      const val = d.v.get(k) ?? '';
      if (/^ *$/.test(val) && k !== 'See') bad.push(`${d.id}: no ${k}`);
      if (k === 'Status' && !/^(provisional|final|to test)/.test(val)) bad.push(`${d.id}: Status must start with provisional, final or to test`);
      if (k === 'Status' && /^to test/.test(val)) needSee = true;
      if (k === 'See') see = val;
    }
    if (needSee && /^ *$/.test(see)) bad.push(`${d.id}: a decision to test needs a See line (where to look)`);
  }
  if (bad.length) { process.stderr.write(B(`${bad.join('\n')}\n`)); return yield* fail(`DECISIONS.md: fill every field of each decision (fields: ${FIELDS.join(' ')}).`); }
  const have = readLines(t.teamDir).map((l) => l.raw).filter((l) => l.includes(' - DECISION '));
  for (const d of ds) { // every decision, and every change of its status, goes into the ledger once
    const s = /^to test/.test(status(d)) ? 'to-test' : status(d).replace(/ .*/, '');
    const line = ` - DECISION ${d.id} ${s}`;
    if (!have.some((l) => l.includes(line))) { log(t, t.conf.lead, 'DECISION', `${d.id} ${s}`); have.push(line); }
  }
  return `DECISIONS.md: ${ds.length} decision(s), every field filled.\n`;
});
