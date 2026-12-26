// The watch's look at the seats (bash's watch_once), pure: the trouble words, the texts, the screen's lines.

import { num } from './seat.ts';

// a literal of this file as the bytes bash prints (UTF-8), held as latin1 as every string here
const b = (s: string): string => String.fromCharCode(...new TextEncoder().encode(s));
export const DASH = b('—');

export type Trouble = 'dead' | 'login' | 'blocked' | 'stalled' | '';

const LOGIN = ['Please run /login', 'API Error: 401', 'API Error: 403', 'OAuth token has expired', 'Invalid API key'];
// the last 12 lines of the screen show a sign-in error
export const signInError = (text: string): boolean => {
  const tail = `${text}\n`.split('\n').slice(0, -1).slice(-12).join('\n');
  return LOGIN.some((w) => tail.includes(w));
};

export function troubleHint(kind: Trouble, seat: string, owner: string, stallMinutes: number, sq = 'squad'): string {
  switch (kind) {
    case 'dead': return `its agent is gone (closed pane or crash): run '${sq} up' to start it again`;
    case 'login': return `it shows a sign-in error: ${owner} must run /login in its pane`;
    case 'blocked': return `it shows a prompt or a question and waits for ${owner}'s answer: squad queues any dispatch to it and sends it after the answer (read it with ${sq} herdr agent read ${seat} --source visible)`;
    case 'stalled': return `it has an open task and has not worked for ${stallMinutes} min: read its pane, then re-send or re-dispatch`;
    default: return '';
  }
}

// upper or lower case of a text held as bytes: of its letters when it is UTF-8, else of A-Z only (awk in the C locale)
export function inCase(s: string, up: boolean): string {
  const f = (x: string): string => (up ? x.toUpperCase() : x.toLowerCase());
  try {
    if (/[\x80-\xff]/.test(s)) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
      return Array.from(new TextEncoder().encode(f(text)), (n) => String.fromCharCode(n)).join('');
    }
  } catch { /* not UTF-8 */ }
  return s.replace(/[A-Za-z]/g, f);
}
const lower = (s: string): string => inCase(s, false);
const trim = (s: string): string => s.replace(/^ +| +$/g, '');
const rows = (tasks: string): string[][] => tasks.split('\n').filter((l) => /^\| *T-[0-9]/.test(l)).map((l) => l.split('|'));

// idle_dev_check's count (ticket 035): the open rows of TASKS.md, and those that wait for the owner
export function openRows(tasks: string, owner: string): { open: number; waits: string } {
  const o = lower(owner);
  let n = 0; const w: string[] = [];
  for (const f of rows(tasks)) {
    const st = lower(f[4] ?? '');
    const h = st.replace(/[*_`]/g, '').replace(/^ +/, '');
    if (/^(merged|done|closed|not needed)([^a-z]|$)/.test(h)) continue; // only the first word: unmerged or reopened rows stay open
    n++;
    if (/^stopped([^a-z]|$)/.test(h) || /open decision|decision for|waits for d-[0-9]/.test(st) || st.includes(`waits for ${o}`)) w.push((f[1] ?? '').replace(/ /g, ''));
  }
  return { open: n, waits: w.join(' ').replace(/^[ \t]+|[ \t]+$/g, '') };
}

// the status table of TASKS.md: | ID | Title | Owner | Status | Depends on |
export function tasksLines(tasks: string, color: boolean): string {
  const paint = (code: string, text: string): string => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  let total = 0, merged = 0, review = 0, test = 0, dev = 0, blocked = 0, todo = 0;
  const chips: string[] = [];
  for (const f of rows(tasks)) {
    const id = trim(f[1] ?? ''), owner = trim(f[3] ?? ''), st = trim(f[4] ?? '');
    total++;
    if (st === 'merged') { merged++; chips.push(paint('32', `${b('✔')} ${id}`)); }
    else if (st.startsWith('review')) { review++; chips.push(paint('35', `${b('◆')} ${id} ${st} ${owner}`)); }
    else if (st === 'test') { test++; chips.push(paint('34', `${b('▲')} ${id} test ${owner}`)); }
    else if (st === 'dev') { dev++; chips.push(paint('36', `${b('●')} ${id} dev ${owner}`)); }
    else if (st === 'blocked') { blocked++; chips.push(paint('1;31', `! ${id} blocked ${owner}`)); }
    else { todo++; chips.push(paint('2', `${b('○')} ${id}`)); }
  }
  if (total === 0) return ' no tasks yet\n';
  const cells = Math.trunc((merged * 20) / total);
  let out = ` ${paint('32', b('▓').repeat(cells) + b('░').repeat(20 - cells))} ${merged}/${total} merged`;
  if (review) out += ` ${b('·')} review ${review}`;
  if (test) out += ` ${b('·')} test ${test}`;
  if (dev) out += ` ${b('·')} dev ${dev}`;
  if (todo) out += ` ${b('·')} todo ${todo}`;
  if (blocked) out += ` ${b('·')} ${paint('1;31', `blocked ${blocked}`)}`;
  return `${out}\n ${chips.join('   ')}\n`;
}

// bar <percent> <resets at>: a window past its reset shows 0 %
export function bar(pct: string, reset: string, now: number): string {
  if (pct === '' || pct === 'null') return `  ${DASH}  `;
  if (reset !== '' && reset !== 'null' && Number(reset.replace(/\..*/, '')) <= now) pct = '0';
  pct = String(num(pct.replace(/\.[^.]*$/, '')));
  const cells = Math.min(5, Math.trunc((Number(pct) + 10) / 20));
  return `${b('▓').repeat(Math.max(0, cells))}${b('░').repeat(5 - Math.max(0, cells))} ${pct.padStart(3)}%`;
}

export const seatMarkChar = (state: string): string =>
  state === 'working' ? b('●') : state === 'blocked' ? '!' : state === 'idle' || state === 'done' ? b('○') : b('·');
