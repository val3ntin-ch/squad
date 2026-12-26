// squad heavy (bash's src/heavy.sh), pure parts: one heavy run at a time on this machine. The queue's names, the order, the status lines and the arguments.

export const HEAVY_USAGE = 'usage: squad heavy <seat> [<task>] [--sample] [--limit <minutes>] [--batch <file>] -- <command...>';

// HEAVY_POLL: at most 10 s, so that every program can judge a waiter by the same limit; what is no number of seconds is 5
export function pollSeconds(v: string | undefined): number {
  const p = v || '5';
  return /^[1-9][0-9]+(\.[0-9]*)?$/.test(p) ? 10 : /^([0-9]|[0-9]\.[0-9]*|\.[0-9]+)$/.test(p) ? Number(p) : 5;
}

// HEAVY_QUIET: a waiter that has not polled for this long gets no turn; 3 with a poll of 1: the tests
export function quietSeconds(v: string | undefined, poll: number): number {
  const q = v || '120';
  return /^[1-9][0-9]*$/.test(q) && (Number(q) > 20 || (q === '3' && Math.trunc(poll) === 1)) ? Number(q) : 120;
}

// HEAVY_WOKE: a gap this long between two polls is a sleep of the machine: more than the longest poll before another waiter looks quiet
export const wokeSeconds = (quiet: number): number => (quiet > 20 ? quiet - 15 : quiet);

export interface Waiter { readonly name: string; readonly text: string; readonly beatAge: number } // a queue file: its first line, the seconds since its last poll

// heavy_order: the queue entries in the order their runs start: those that have waited 15 minutes, then the tester's (13 digits:
// its 0, then the arrival), then the others; each by arrival. An older squad leaves its file empty: it keeps the old order
export function heavyOrder(waiters: readonly Waiter[], now: number, quiet = 120): string[] {
  const digits = (n: string): string => n.split('-')[0]!;
  return waiters.flatMap(({ name, text, beatAge }) => {
    const m = /^\s*060(?:\s+(.*?))?\s*$/.exec(text);
    if (m && beatAge > quiet) return []; // it no longer polls (killed, suspended): it would never take its turn
    const late = m !== null && /^[0-9]{1,12}$/.test(m[1] ?? '') && now - Number(m[1]) >= 900;
    return [{ name, rank: late ? 0 : digits(name).length === 13 ? 1 : 2 }];
  }).sort((a, b) => a.rank - b.rank || Number(digits(a.name)) - Number(digits(b.name))).map((w) => w.name);
}

// heavy_status: the lock's owner and command, and the seats in the queue
export function heavyStatus(owner: string, cmd: string, queue: readonly string[], silent: readonly string[], hm: (epoch: number) => string): string[] {
  const out: string[] = [];
  if (owner !== '') {
    const [seat = '', , since = ''] = owner.split(':');
    out.push(`lock: ${seat} since ${hm(Number(since))}: ${cmd}`);
  } else out.push('lock: free');
  const seats = (names: readonly string[]): string => names.map((n) => ` ${n.split('-').slice(2).join('-')}`).join('');
  if (queue.length) out.push(`queue:${seats(queue)}`);
  if (silent.length) out.push(`no turn, it no longer polls:${seats(silent)}`);
  return out;
}

export interface HeavyArgs { readonly seat: string; readonly task: string; readonly sample: boolean; readonly limit: string; readonly batch: string; readonly cmd: readonly string[] }

// the arguments after the seat, as cmd_heavy reads them; a string: the message it dies with. batch: the path as given
export function heavyArgs(args: readonly string[], isFile: (p: string) => boolean): HeavyArgs | string {
  const a = [...args];
  const seat = a.shift() ?? '';
  if (seat === '' || seat === '--') return HEAVY_USAGE;
  let task = '-', sample = false, limit = '', batch = '';
  while (a.length > 0 && a[0] !== '--') {
    const x = a.shift()!;
    if (x === '--sample') sample = true;
    else if (x === '--limit') { const v = a.shift() ?? ''; if (!/^[1-9][0-9]?$/.test(v)) return '--limit takes minutes (1 to 99).'; limit = v; }
    else if (x === '--batch') { const v = a.shift() ?? ''; if (!isFile(v)) return '--batch takes a file of commands, one a line.'; batch = v; }
    else if (x.startsWith('-')) return HEAVY_USAGE;
    else {
      if (task !== '-') return HEAVY_USAGE;
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(x)) return `task id '${x}' must be letters, digits, '.', '_' or '-' (for example T-001).`;
      task = x;
    }
  }
  return { seat, task, sample, limit, batch, cmd: a };
}

// check_lines: the commands of a check list, one a line (no blank or comment line)
export const checkLines = (text: string): string[] => {
  const rows = text.split('\n');
  if (rows[rows.length - 1] === '') rows.pop();
  return rows.filter((l) => !/^[ \t\n\v\f\r]*(#|$)/.test(l));
};

// --sample: one deterministic share of the tests; n shards, so one is never more than sample_percent of them
export const shardOf = (crc: number, percent: number): string => {
  const n = Math.max(1, Math.trunc((100 + percent - 1) / percent));
  return `${(crc % n) + 1}/${n}`;
};

// ps -o time= -> seconds ("[[dd-]hh:]mm:ss[.cc]")
export const cpuSeconds = (times: string): number =>
  times.split('\n').filter((l) => l.trim() !== '').reduce((sum, l) => sum + l.trim().split(/[:-]/).reduce((s, t) => s * 60 + Number(t), 0), 0);

// hides_exit: the command reads the exit code of a test ($?, PIPESTATUS) and its last command can only succeed: the run then
// ends with 0 whatever the test did. An exit with that code decides it; a last "true" says: only a report
// [ \t-\r]: bash's [[:space:]]; \s has the byte 0xA0 of a UTF-8 letter too
const SUCCEEDS = /^[ \t-\r]*((else|then|do|[{(])[ \t-\r]*|[0-9]*>&?[^ \t-\r]+[ \t-\r]+)*((echo|printf|cat|head|tail|tee|sed|wc|date|uptime|rm|kill)([^A-Za-z0-9_.-]|$)|[A-Za-z_][A-Za-z0-9_]*=([^= \t-\r][^ \t-\r]*)?[ \t-\r]*$)/;
const READS = /\$\{?\?|PIPESTATUS/;
export function hidesExit(cmd: string, pipefail = false): boolean {
  if (!READS.test(cmd)) return false;
  let c = cmd;
  // a ; or | or exit inside a $( ) or a quoted text is no command; that it reads the code is kept. The text of a -c is a command
  const code = (s: string): string => (READS.test(s) ? '$?' : '');
  for (let m; (m = /^(.*)\$\(([^()]*)\)(.*)$/s.exec(c)) !== null;) c = `${m[1]!}_ _${code(m[2]!)}${m[3]!}`;
  let out = '', cased = false;
  for (let m; (m = /^([^"']*)("(?:[^"\\]|\\.)*"|'[^']*')(.*)$/s.exec(c)) !== null;) {
    out += m[1]!; c = m[3]!;
    if (/(^|[ \t-\r])-[a-z]*c[ \t-\r]+$/.test(out)) c = (m[2]!.startsWith('"') ? m[2]!.replaceAll('\\"', '"') : m[2]!).slice(1, -1) + c;
    else out += `_${code(m[2]!)}`;
  }
  c = out + c;
  if (/(\$\{?\?|PIPESTATUS).*([;&|{\n]|then|else)[ \t-\r]*exit[ \t-\r]+["$_1-9]|(^|[;&|{(\n]|then|else)[ \t-\r]*exit[ \t-\r]+["_]?\$\{?\?/s.test(c)) return false;
  for (let m; (m = /^(.*)[;\n][ \t-\r]*((\}|fi|done|esac)([ \t-\r]*[0-9]*[<>]+&?[ \t-\r]*[^ \t-\r|<>]+([ \t-\r]+[0-9]*[<>]+&?[ \t-\r]*[^ \t-\r|<>]+)*)?)?[ \t-\r]*$/s.exec(c)) !== null;) { c = m[1]!; cased ||= m[3] === 'esac'; }
  c = c.split(/[;\n]/).at(-1)!;
  if (cased) c = c.slice(c.indexOf(')') + 1); // the last branch, without its pattern
  c = c.split('||').at(-1)!;
  // each part of the last && list; with pipefail each part of a pipeline decides too, else only its last one
  const parts = pipefail || cmd.includes('pipefail') ? c.split(/&&|\|/) : c.split('&&').map((p) => p.split('|').at(-1)!);
  return parts.every((p) => SUCCEEDS.test(p));
}
