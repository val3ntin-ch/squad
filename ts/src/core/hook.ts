// The hooks of a Claude seat (bash's seat_hook and session_id), pure parts: the text jq and cksum make of a hook's JSON.

// POSIX cksum: CRC-32 (0x04C11DB7, most significant bit first) of the bytes, then of their length
export function cksum(bytes: Uint8Array): number {
  let crc = 0;
  const step = (b: number): void => {
    crc = (crc ^ (b << 24)) >>> 0;
    for (let i = 0; i < 8; i++) crc = (crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1) >>> 0;
  };
  for (const b of bytes) step(b);
  for (let n = bytes.length; n > 0; n = Math.floor(n / 256)) step(n % 256);
  return ~crc >>> 0;
}

// jq's string: the escapes it writes (\u007f too), every other character as it is
const str = (s: string): string => `"${s.replace(/["\\\u0000-\u001f\u007f]/g, (c) => {
  switch (c) {
    case '"': return '\\"'; case '\\': return '\\\\'; case '\n': return '\\n'; case '\t': return '\\t';
    case '\r': return '\\r'; case '\b': return '\\b'; case '\f': return '\\f';
    default: return `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
  }
})}"`;

// jq -c (and tojson): compact; sorted: jq -cS, the keys in code point order
export function jqCompact(v: unknown, sorted = false): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return str(v);
  if (typeof v === 'number') return JSON.stringify(v);
  if (typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${v.map((x) => jqCompact(x, sorted)).join(',')}]`;
  const o = v as Record<string, unknown>;
  const cp = (a: string, b: string): number => { const x = [...a], y = [...b]; for (let i = 0; i < Math.min(x.length, y.length); i++) { const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!; if (d !== 0) return d; } return x.length - y.length; };
  const keys = sorted ? Object.keys(o).sort(cp) : Object.keys(o);
  return `{${keys.map((k) => `${str(k)}:${jqCompact(o[k], sorted)}`).join(',')}}`;
}

const field = (o: unknown, k: string): unknown => (o !== null && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>)[k] : undefined);
const or = (...vs: unknown[]): unknown => vs.find((x) => x !== undefined && x !== null && x !== false); // jq's //
const text = (v: unknown): string => (typeof v === 'string' ? v : jqCompact(v)); // jq -r, and "\(v)"

// the call the event is for: its tool (only [A-Za-z0-9_.-]) and the input that sum checks (a question: its questions)
export const hookTool = (j: unknown): string => text(or(field(j, 'tool_name'), '-')).replace(/[^A-Za-z0-9_.-]/g, '_');
export function hookInput(j: unknown): unknown {
  const ti = field(j, 'tool_input');
  const q = ti !== null && typeof ti === 'object' && !Array.isArray(ti) ? (ti as Record<string, unknown>).questions : undefined; // .questions? of a non-object: nothing
  return or(q, ti) ?? (ti === undefined ? null : ti);
}

// what the dialog asks: an AskUserQuestion's first question, or the permission and its command, file or address
export function hookQuestion(j: unknown, ask: boolean): string {
  const ti = field(j, 'tool_input');
  if (ask) { const qs = field(ti, 'questions'); const v = or(Array.isArray(qs) ? field(qs[0], 'question') : undefined, field(ti, 'question')); return v === undefined ? '' : text(v); }
  const what = or(field(ti, 'command'), field(ti, 'file_path'), field(ti, 'url'));
  return `permission for ${text(or(field(j, 'tool_name'), 'a tool'))}: ${text(what !== undefined ? what : ti ?? null)}`; // tostring of a string is the string
}

// jq's default output: two spaces a level, an empty array or object on one line
export function jqPretty(v: unknown, ind = ''): string {
  if (Array.isArray(v)) return v.length === 0 ? '[]' : `[\n${v.map((x) => `${ind}  ${jqPretty(x, `${ind}  `)}`).join(',\n')}\n${ind}]`;
  if (v !== null && typeof v === 'object') {
    const ks = Object.keys(v as object);
    return ks.length === 0 ? '{}' : `{\n${ks.map((k) => `${ind}  ${jqCompact(k)}: ${jqPretty((v as Record<string, unknown>)[k], `${ind}  `)}`).join(',\n')}\n${ind}}`;
  }
  return jqCompact(v);
}
