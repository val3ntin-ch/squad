// The seat rules of src/seat.sh and src/herdr.sh: what a screen shows, a usage limit, the hook's record of a dialog,
// a seat's state and what may be typed into it. Texts are bytes as latin1 strings: the rules match bytes, as bash does
// with LC_ALL=C. Files, herdr's answers and the time are parameters.
import type { Line } from './codec.ts';

const bytes = (s: string): string => String.fromCharCode(...new TextEncoder().encode(s));
const BAR = bytes('│');
const CLAUDE = bytes('❯');
const CODEX = bytes('›');
const SP = '[ \\t\\n\\v\\f\\r]'; // [[:space:]] in the C locale; JS \s also takes byte 0xA0
const LEAD = `(?:${SP}|${BAR})*`;
const PROMPT = new RegExp(`^${LEAD}(?:${CLAUDE}|${CODEX})`);
const GAP = `(?:${SP}|\\xc2\\xa0)*`; // after the mark: also a no-break space (macOS awk's [[:space:]] in a UTF-8 locale)
const PICK = new RegExp(`^${LEAD}(?:${CLAUDE}|${CODEX})${GAP}[0-9]+\\.`);
const RULE = new RegExp(`^(?:${bytes('─')}|${bytes('╌')}){4,}$`);
const asciiLower = (s: string): string => s.replace(/[A-Z]+/g, (m) => m.toLowerCase());

// awk's records of `<<<"$1"`: the here-string adds the newline that ends the last one
const records = (text: string): string[] => text.split('\n');

// The agent's input line: from the last prompt-marked row to the rule below it (no rule: to the next blank row), so a
// long text that wraps is read whole. With no rule it ends among the last 6 rows; a submitted text has the output below it. '' for none.
export function inputLine(text: string): string {
  const l = records(text);
  const p = l.findLastIndex((x) => PROMPT.test(x));
  if (p < 0) return '';
  const next = (is: (x: string) => boolean): number => l.findIndex((x, i) => i > p && is(x));
  const rule = next((x) => RULE.test(x.replace(new RegExp(SP, 'g'), ''))), blank = next((x) => !/[^ \t\n\v\f\r]/.test(x));
  const end = rule > 0 ? rule - 1 : EMPTY.test(l[p]!) ? p : (blank > 0 ? blank : l.length) - 1;
  return rule > 0 || end > l.length - 7 ? l.slice(p, end + 1).join('\n') : '';
}
const EMPTY = new RegExp(`^${LEAD}(?:${CLAUDE}|${CODEX})(?:${SP}|${BAR}|\\xc2\\xa0)*$`);
// the input line is on the screen and nothing but the prompt mark stands in it, no hint either
export const inputEmpty = (text: string): boolean => inputLine(text) !== '' && !/[^ \t\n\v\f\r\xe2\x94\x82\x9d\xaf\x80\xba\xc2\xa0]/.test(inputLine(text));

// awk's number of a string that starts with digits (strtod), and that number as a string again (CONVFMT %.6g)
function awkStr(n: number): string {
  if (Number.isInteger(n) && Math.abs(n) < 2 ** 63) return BigInt(n).toString();
  const [m = '', e = '0'] = n.toExponential(5).split('e');
  const x = Number(e);
  const trim = (s: string): string => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
  if (x < -4 || x >= 6) return `${trim(m)}e${x < 0 ? '-' : '+'}${String(Math.abs(x)).padStart(2, '0')}`;
  return trim(n.toFixed(5 - x));
}

export type Look = `${0 | 1} ${'c' | 'x' | '-'}`;

// "<menu> <prompt>": menu 1 is a dialog (a footer below the last rule, or a selected numbered row with its next row);
// prompt c or x is the ready prompt of claude or codex in the input line, never a leftover "/command"; else -.
export function screenLook(text: string): Look {
  const l = ['', ...records(text)];
  const nr = l.length - 1;
  let p = 0;
  let r = 0;
  for (let i = 1; i <= nr; i++) {
    if (PROMPT.test(l[i]!)) p = i;
    if (RULE.test(l[i]!.replace(new RegExp(SP, 'g'), ''))) r = i;
  }
  const menu = (): 0 | 1 => {
    let foot = '';
    for (let i = nr, k = 0; i > r && k < 3; i--) {
      const t = l[i]!.replaceAll(BAR, ' ');
      if (/[^ \t\n\v\f\r]/.test(t)) { foot = `${t} ${foot}`; k++; }
    }
    foot = asciiLower(foot.replace(new RegExp(`${SP}+`, 'g'), ' '));
    if (/esc to cancel|enter to (select|submit|confirm|continue)|\[y\/n\]/.test(foot)) return 1;
    if (!PICK.test(l[p]!)) return 0;
    const next = `${awkStr(parseFloat(l[p]!.replace(/^[^0-9]*/, '')) + 1)}.`;
    for (let i = p + 1; i <= nr; i++) if (l[i]!.replace(new RegExp(`^${LEAD}`), '').startsWith(next)) return 1;
    return 0;
  };
  const m = menu();
  let pr: 'c' | 'x' | '-' = '-';
  if (!m && p > 0 && p > nr - 6) {
    const t = l[p]!;
    const c = new RegExp(`^${LEAD}${CLAUDE}`).test(t) ? 'c' : 'x';
    if (!new RegExp(`^${LEAD}(?:${CLAUDE}|${CODEX})${GAP}/`).test(t)) pr = c;
  }
  return `${m} ${pr}`;
}

export const hasMenu = (text: string): boolean => screenLook(text).startsWith('1');

// The look shows the agent's ready prompt and no menu; a kind squad does not know is always ready.
export function lookReady(kind: string, look: string): boolean {
  const s = `${kind}:${look}`;
  if (s === 'claude:0 c' || s === 'codex:0 x') return true;
  return !(s.startsWith('claude:') || s.startsWith('codex:'));
}

// The "resets ..." words of a usage limit ("hit your ... limit"), or -. Not fast mode's limit.
export function limitText(text: string): string {
  let t = records(text).map((r) => ` ${asciiLower(r)}`).join('');
  t = t.replaceAll(BAR, ' ').replace(new RegExp(`${SP}+`, 'g'), ' ');
  let f = false;
  for (let i = t.indexOf('hit your '); i >= 0; i = t.indexOf('hit your ')) { t = t.slice(i + 9); f = true; }
  const m = / resets [0-9a-z: ]+/.exec(t);
  if (!f || !/^([^ ]+ )?([^ ]+ )?([^ ]+ )?limit/.test(t) || /^fast /.test(t) || !m) return '-';
  return t.slice(m.index + 1, m.index + (m[0].length < 40 ? m[0].length : 40)).replace(/ $/, '');
}

// `date -r <epoch> +%Y-%m-%d` and day_epoch ("YYYY-MM-DD HH:MM:SS" local time -> epoch); undefined: date failed
export interface LocalClock {
  day(epoch: number): string | undefined;
  epoch(local: string): number | undefined;
}

// When a limit reported at `at` ends: the first such clock time after the report; a date, no readable time, or more
// than 5 h ahead: 60 min after it.
export function limitEnd(at: number, text: string, clock: LocalClock): number {
  const t = text.split('(')[0]!; // a time zone in brackets is the machine's own
  let h: number | undefined;
  let m = 0;
  if (!/(^|[^a-z])((jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun|tomorrow)|in [0-9])|[0-9][-/][0-9]/.test(t)) {
    const ap = /(^|[^0-9:])([0-9]{1,2})(:([0-9]{2}))? ?(am|pm)([^a-z0-9]|$)/.exec(t);
    if (ap) {
      h = Number(ap[2]);
      m = Number(ap[4] ?? 0);
      if (h >= 1 && h <= 12) h = (h % 12) + (ap[5] === 'am' ? 0 : 12);
      else h = undefined;
    } else {
      const hm = /(^|[^0-9:])([0-9]{1,2}):([0-9]{2})([^0-9:]|$)/.exec(t);
      if (hm) { h = Number(hm[2]); m = Number(hm[3]); }
    }
  }
  if (h !== undefined && h <= 23 && m <= 59) {
    const hms = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
    let day = clock.day(at) ?? '';
    let x = clock.epoch(`${day} ${hms}`);
    if (x !== undefined && x <= at) { // the next day, from its noon: a night on which the clock changes has 23 or 25 hours
      const noon = clock.epoch(`${day} 12:00:00`) ?? 0;
      day = clock.day(noon + 86400) ?? '';
      x = clock.epoch(`${day} ${hms}`);
    }
    if (x !== undefined && x > at && x - at <= 18000) return x;
  }
  return at + 3600;
}

// bash's `read -r v1 .. vn` of one line with the default IFS
export function readVars(line: string, n: number): string[] {
  let rest = line.replace(/^[ \t\n]+/, '');
  const out: string[] = [];
  for (let i = 1; i < n; i++) {
    const w = /^[^ \t\n]*/.exec(rest)![0];
    out.push(w);
    rest = rest.slice(w.length).replace(/^[ \t\n]+/, '');
  }
  out.push(rest.replace(/[ \t\n]+$/, ''));
  return out;
}
const firstLine = (s: string): string => s.split('\n')[0]!;
const DIGITS = /^[0-9]+$/;
// bash's digits: a plain number (no zero in front, at most 18 digits), or 0
export const num = (x: string | undefined): number => (/^(0|[1-9][0-9]{0,17})$/.test(x ?? '') ? Number(x) : 0);
// bash's past: the time of something that was. No plain number, or a time ahead of the clock (it would never be over): 0
export const pastTime = (x: string | undefined, now: number): number => (num(x) <= now + 60 ? num(x) : 0);

// The seat's hook reported a usage limit that is not over. record: seats/<seat>.limit ("<epoch> <the resets text, or ->");
// read fails on a missing file and on a line with no newline.
export function limitNow(record: string | undefined, now: number, clock: LocalClock): boolean {
  if (record === undefined || !record.includes('\n')) return false;
  const [at = '', t = ''] = readVars(firstLine(record), 2);
  return pastTime(at, now) > 0 && now < limitEnd(Number(at), t, clock);
}

// wait_end's decision: the claimed record is removed (with its .free) only when its first line is the caller's line.
export function waitEnd(record: string | undefined, line: string): boolean {
  return record !== undefined && firstLine(record) === line;
}

export const OWNER_WAIT_BOUND = 120; // seconds: a younger record of the hook always counts
export const OWNER_WAIT_SCREEN = 20; // seconds: from this age on the seat's screen can end the record
export const OWNER_WAIT_AGAIN = 10; // seconds: between the two sightings of a free prompt that end it

// What owner_wait_open does to the record's files. mark: write <record>.free; unmark: remove it. end: wait_end the
// record and owner_alert_end; when wait_end does not remove it, the seat shows a dialog if the record still exists.
export type WaitStep = { readonly kind: 'none' | 'unmark' | 'end' } | { readonly kind: 'mark'; readonly free: string };

// seats/<seat>.* as read now; undefined: no such file
export interface SeatFiles {
  ownerWait?: string;
  free?: string;
  background?: string;
  limit?: string;
}

export interface OwnerWait {
  readonly name: string;
  readonly kind: string | undefined; // its agent in team.conf; undefined: not in team.conf
  readonly status: string; // seat_state of the caller's agent list
  readonly look: string; // screen_look of its screen
  readonly now: number;
  readonly files: SeatFiles;
  readonly log: readonly Line[];
}

const LATER = /^(DONE|PASS|FAIL|APPROVE|CHANGES|BLOCKED|CONTRACT|SEEN|WAIT_OWNER|MERGE|CANDIDATE|RULE|CONSULT)$/;

// The hook recorded a dialog (seats/<seat>.owner-wait) and nothing the seat did later says it is over.
export function ownerWaitOpen(w: OwnerWait): { open: boolean; step: WaitStep } {
  if (w.files.ownerWait === undefined) return { open: false, step: { kind: 'none' } };
  const [rat = '', , nr = ''] = readVars(firstLine(w.files.ownerWait), 4);
  const at = String(pastTime(rat, w.now)), age = w.now - Number(at);
  let step: WaitStep;
  // the screen refutes the record: a free prompt, seen twice in a row, while herdr does not show the seat at work
  if (age >= OWNER_WAIT_SCREEN && w.status !== 'working' && (w.kind === 'claude' || w.kind === 'codex') && lookReady(w.kind, w.look)) {
    const [fat = '', ft = ''] = w.files.free === undefined ? [] : readVars(firstLine(w.files.free), 2);
    if (fat !== at || pastTime(ft, w.now) === 0) step = { kind: 'mark', free: `${at} ${w.now}\n` };
    else if (w.now - Number(ft) >= OWNER_WAIT_AGAIN) return { open: false, step: { kind: 'end' } };
    else step = { kind: 'none' };
  } else step = { kind: 'unmark' };
  if (age < OWNER_WAIT_BOUND) return { open: true, step };
  // an old record: a later turn end of the seat (its Stop hook), or a later report of its own, says the dialog is over
  const [, bat = ''] = w.files.background === undefined ? [] : readVars(firstLine(w.files.background), 2);
  if (at !== '0' && pastTime(bat, w.now) > Number(at)) return { open: false, step }; // at 0: when it opened is not known, so no other time is later
  if (!DIGITS.test(nr)) return { open: true, step };
  const n = Number(nr);
  return { open: !w.log.some((l) => l.nr > n && l.date.includes(' ') && l.seat === w.name && LATER.test(l.event)), step };
}

export type SeatState = 'unknown' | 'dialog' | 'stopped' | 'limit' | 'busy' | 'ready' | 'starting';

export interface SeatInput {
  readonly name: string;
  readonly kind: string | undefined;
  readonly agents: string; // herdr's agent list ('' when herdr did not answer)
  readonly read?: AgentsRead; // agents_read's list, when the caller made one
  readonly text: string; // its visible screen
  readonly now: number;
  readonly files: SeatFiles;
  readonly log: readonly Line[];
  readonly clock: LocalClock;
}

const numIn = (s: string): number => { const [x = ''] = readVars(firstLine(s), 2); return num(x); };

// The seat's state, one word; step: what owner_wait_open does to its files; dropLimit: remove seats/<seat>.limit.
export function seatNow(s: SeatInput): { state: SeatState; step: WaitStep; dropLimit: boolean } {
  const none: WaitStep = { kind: 'none' };
  const st = seatState(s.agents, s.name, s.read) ?? '';
  if (st === '') return { state: 'unknown', step: none, dropLimit: false };
  if (st === 'blocked') return { state: 'dialog', step: none, dropLimit: false };
  const look = s.text === '' ? '0 -' : screenLook(s.text);
  if (look.startsWith('1')) return { state: 'dialog', step: none, dropLimit: false }; // also a seat herdr does not list
  if (st === 'off') return { state: 'stopped', step: none, dropLimit: false };
  const w = ownerWaitOpen({ name: s.name, kind: s.kind, status: st, look, now: s.now, files: s.files, log: s.log });
  if (w.open) return { state: 'dialog', step: w.step, dropLimit: false };
  let dropLimit = false;
  if (s.files.limit !== undefined) {
    const limited = limitNow(s.files.limit, s.now, s.clock);
    if (st === 'working') { // herdr can still show the turn that just ended: the hold stands for 10 s
      if (s.now - numIn(s.files.limit) < 10 && limited) return { state: 'limit', step: w.step, dropLimit };
      dropLimit = true;
    } else if (limited) return { state: 'limit', step: w.step, dropLimit };
  }
  if (st === 'working') return { state: 'busy', step: w.step, dropLimit };
  let kind = s.kind ?? '';
  const sk = `${st}:${kind}`;
  // the prompt line of claude and codex is there at work too: with another herdr state it does not say that they are free
  if (!sk.startsWith('idle:') && !sk.startsWith('done:') && (sk.endsWith(':claude') || sk.endsWith(':codex'))) kind = '';
  return { state: kind !== '' && lookReady(kind, look) ? 'ready' : 'starting', step: w.step, dropLimit };
}

// What may be typed into a seat: <states> <purpose>, as in src/seat.sh.
export const SEAT_TABLE = `
ready|busy|starting|stopped  message
ready                        task
ready|starting               command
ready|busy|starting          enter
limit|ready|starting         escape
`;

export function seatMayType(purpose: string, state: string): boolean {
  return records(SEAT_TABLE).some((line) => {
    const [from = '', p = ''] = readVars(line, 2);
    return p === purpose && `|${from}|`.includes(`|${state}|`);
  });
}

// ---- herdr's agent list, read as jq reads it ----
const utf8 = (s: string): string => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return new TextDecoder().decode(b); };

class JqError extends Error {}
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function get(v: unknown, k: string): unknown {
  if (v === null) return null;
  if (isObject(v)) return Object.hasOwn(v, k) ? v[k] : null;
  throw new JqError(k);
}
function each(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (isObject(v)) return Object.values(v);
  throw new JqError('iterate');
}
const orOff = (v: unknown): unknown => (v === null || v === undefined || v === false ? 'off' : v);

// the agents of one JSON text: undefined for no document (jq prints nothing), JqError for a text that is not JSON
function agentsOf(json: string): unknown[] | undefined {
  const text = utf8(json);
  if (/^[ \t\n\r]*$/.test(text)) return undefined;
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { throw new JqError('parse'); }
  return each(get(get(doc, 'result'), 'agents'));
}

export interface AgentsRead {
  readonly json: string;
  readonly list: string; // "<name> <status>" lines
}

// agents_read: the list of one jq run, for many questions about one agent list; undefined: jq failed
export function agentsRead(json: string): AgentsRead | undefined {
  try {
    const out = (agentsOf(json) ?? []).map((a) => {
      const s = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v));
      return `${s(get(a, 'name'))} ${s(orOff(get(a, 'agent_status')))}\n`;
    });
    return { json, list: bytes(out.join('')).replace(/\n+$/, '') };
  } catch (e) {
    if (e instanceof JqError) return undefined;
    throw e;
  }
}

// seat_state: herdr's agent_status of the seat, or "off", as $(...) holds it; '' when the text has no JSON;
// undefined: jq failed. A list from agents_read of the same text answers instead of jq.
export function seatState(json: string, name: string, read?: AgentsRead): string | undefined {
  if (read !== undefined && read.json !== '' && json === read.json) {
    for (const line of records(read.list)) {
      const [n, st = ''] = readVars(line, 2);
      if (n === name) return st;
    }
    return 'off';
  }
  try {
    const agents = agentsOf(json);
    if (agents === undefined) return '';
    const want = utf8(name);
    const found = agents.filter((a) => get(a, 'name') === want).map((a) => get(a, 'agent_status'));
    const v = orOff(found[0]);
    const out = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v, null, 2) : JSON.stringify(v);
    return bytes(out).replace(/\n+$/, '');
  } catch (e) {
    if (e instanceof JqError) return undefined;
    throw e;
  }
}
