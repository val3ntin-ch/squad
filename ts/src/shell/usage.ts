// The usage files that bash's usage_claude and usage_codex read, as the JSON text that usageTag formats.
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';

const home = (): string => process.env.HOME ?? '';
type J = Record<string, unknown>;
const pick = (j: J | undefined, ...ks: string[]): unknown => ks.reduce<unknown>((v, k) => (v !== null && typeof v === 'object' ? (v as J)[k] : undefined), j) ?? null;

// usage_claude: {p5, r5, p7, r7} of the statusline's cache
export function usageClaude(): string {
  const f = `${process.env.XDG_CACHE_HOME || `${home()}/.cache`}/squad/claude-usage.json`;
  try {
    const j = JSON.parse(readFileSync(f, 'utf8')) as J;
    return JSON.stringify({ p5: pick(j, 'p5'), r5: pick(j, 'r5'), p7: pick(j, 'p7'), r7: pick(j, 'r7') });
  } catch { return ''; }
}

// grep <mark> <file> | tail -1, read from the end in steps: a session file reaches hundreds of MB, and this runs each look
export function lastLineWith(f: string, mark: string): string | undefined {
  let fd: number;
  try { fd = openSync(f, 'r'); } catch { return undefined; }
  try {
    const step = 1 << 20, m = Buffer.from(mark);
    let pos = fstatSync(fd).size;
    let frag: Buffer[] = []; // the start of the line that the later steps end: joined once, when its start is read
    const whole = (head: Buffer): Buffer => (frag.length === 0 ? head : Buffer.concat([head, ...frag]));
    while (pos > 0) {
      const n = Math.min(step, pos); pos -= n;
      const b = Buffer.alloc(n); readSync(fd, b, 0, n, pos);
      let end = b.length;
      for (let i = end === 0 ? -1 : b.lastIndexOf(10, end - 1); i >= 0; i = end === 0 ? -1 : b.lastIndexOf(10, end - 1)) {
        const line = whole(b.subarray(i + 1, end)); frag = [];
        if (line.includes(m)) return line.toString('utf8');
        end = i;
      }
      frag.unshift(b.subarray(0, end)); // no newline before it in this step
    }
    const first = whole(Buffer.alloc(0)); // the file's first line
    if (first.includes(m)) return first.toString('utf8');
    return undefined;
  } catch { return undefined; } finally { closeSync(fd); }
}

// usage_codex: the rate limits in the newest Codex session file of the last 7 days
export function usageCodex(): string {
  const dir = `${process.env.CODEX_HOME || `${home()}/.codex`}/sessions`;
  const week = Date.now() - 7 * 86400_000;
  let best: { f: string; m: number } | undefined;
  const walk = (d: string): void => {
    let names: string[];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = `${d}/${n}`;
      try {
        const s = statSync(p);
        if (s.isDirectory()) walk(p);
        else if (/^rollout-.*\.jsonl$/.test(n) && s.mtimeMs > week && (best === undefined || s.mtimeMs > best.m)) best = { f: p, m: s.mtimeMs };
      } catch { /* gone */ }
    }
  };
  walk(dir);
  if (best === undefined) return '';
  const last = lastLineWith(best.f, '"rate_limits"'); // unreadable, or gone meanwhile: no usage
  if (last === undefined) return '';
  let rl: J | undefined;
  const find = (v: unknown): void => { // jq's `..`: the value, then its children, in order
    if (rl !== undefined || v === null || typeof v !== 'object') return;
    const o = v as J;
    if (!Array.isArray(v) && o.rate_limits !== null && typeof o.rate_limits === 'object' && !Array.isArray(o.rate_limits)) { rl = o.rate_limits as J; return; }
    for (const c of Object.values(o)) find(c);
  };
  try { find(JSON.parse(last)); } catch { return ''; }
  if (rl === undefined) return '';
  return JSON.stringify({ p5: pick(rl, 'primary', 'used_percent'), r5: pick(rl, 'primary', 'resets_at'), p7: pick(rl, 'secondary', 'used_percent'), r7: pick(rl, 'secondary', 'resets_at') });
}
