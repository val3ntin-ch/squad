// The line format of events.log, read as bash's LEDGER_AWK reads it (one reader for every projection).
// A line is "<date> <time> <seat> <task> <EVENT> [k=v...]", or, before 13 Nov 2026, the same with no date.

export interface Line {
  readonly nr: number; // 1-based record number, counted over every line of the file
  readonly raw: string; // awk's $0: the record as it was read
  readonly fields: readonly string[]; // awk's $1..$NF: split on runs of blanks, tabs; leading ones ignored
  readonly date: string; // D: "<date> <time>", or "<time>" in an old line
  readonly seat: string; // S
  readonly task: string; // K; "-" for an intent
  readonly event: string; // E; "-" for an intent
  readonly argStart: number; // A: the 1-based field where the details begin
  readonly intent: Intent | null;
}

// A dispatch that has not sent yet (ticket 050b): no event of its task, so every reader skips it.
export interface Intent {
  readonly id: string;
  readonly kind: string; // "dispatch" opens it; any other value ends it
  readonly seat: string;
  readonly task: string;
  readonly contract: boolean;
}

export function field(line: Line, i: number): string {
  return line.fields[i - 1] ?? '';
}

export function arg(line: Line, key: string): string {
  const prefix = `${key}=`;
  for (let i = line.argStart; i <= line.fields.length; i++) {
    const f = field(line, i);
    if (f.startsWith(prefix)) return f.slice(prefix.length);
  }
  return '';
}

export function parseLine(raw: string, nr: number): Line {
  const trimmed = raw.replace(/^[ \t\n]+/, '');
  const fields = trimmed === '' ? [] : trimmed.replace(/[ \t\n]+$/, '').split(/[ \t\n]+/);
  const f = (i: number): string => fields[i - 1] ?? '';
  const dated = /^[0-9]{4}-/.test(f(1));
  const o = dated ? 1 : 0;
  const base = { nr, raw, fields, date: dated ? `${f(1)} ${f(2)}` : f(1), seat: f(2 + o), argStart: 5 + o };
  const line: Line = { ...base, task: f(3 + o), event: f(4 + o), intent: null };
  if (!/^DISPATCH_(QUEUED|FAILED)$/.test(line.event) || arg(line, 'intent') === '') return line;
  const intent: Intent = { id: arg(line, 'id'), kind: arg(line, 'intent'), seat: line.seat, task: line.task, contract: arg(line, 'contract') === '1' };
  return { ...base, task: '-', event: '-', intent };
}

// awk's records: one per newline; a last line with no newline is a record too.
export function parseLog(text: string): Line[] {
  const raws = text.split('\n');
  if (raws[raws.length - 1] === '') raws.pop();
  return raws.map((r, i) => parseLine(r, i + 1));
}
