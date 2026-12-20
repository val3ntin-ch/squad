// squad tokens: the model calls in the seats' own session files (numbers only, never a message's text), read again only
// after a file grew (a cache beside the seat files: .team/seats/tokens), then the rows of core/tokens.ts.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Conf } from '../core/conf.ts';
import { tokenRows, tokenTable, type Call } from '../core/tokens.ts';
import { readLines } from './ledger.ts';
import { allToOs, envL } from './bytes.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const cat = (f: string): string | undefined => { try { return readFileSync(B(f)).toString('latin1'); } catch { return undefined; } };
const isFile = (f: string): boolean => { try { return statSync(B(f)).isFile(); } catch { return false; } };
const names = (d: string): string[] => { try { return readdirSync(B(d), { encoding: 'buffer' }).map((x) => x.toString('latin1')).filter((x) => !x.startsWith('.')).sort(); } catch { return []; } };
const home = (): string => envL('HOME') ?? '';
// a file's lines as text, one line at a time: no one string of the whole file (V8's longest is about 512 MiB)
function utf8Lines(f: string): string[] {
  let b: Buffer; try { b = readFileSync(B(f)); } catch { return []; }
  const d = new TextDecoder(), out: string[] = [];
  for (let i = 0; i <= b.length;) { let j = b.indexOf(10, i); if (j < 0) j = b.length; out.push(d.decode(b.subarray(i, j))); i = j + 1; }
  return out;
}
const bytes = (s: string): string => Buffer.from(s, 'utf8').toString('latin1'); // no spread: a long extract has more bytes than a call takes arguments

// token_files: the session's files (Claude: with its subagents' files)
function tokenFiles(kind: string, id: string): string[] {
  if (kind === 'claude') {
    const p = `${envL('CLAUDE_CONFIG_DIR') || `${home()}/.claude`}/projects`;
    const out: string[] = [];
    for (const d of names(p)) {
      if (isFile(`${p}/${d}/${id}.jsonl`)) out.push(`${p}/${d}/${id}.jsonl`);
      for (const f of names(`${p}/${d}/${id}/subagents`)) if (f.endsWith('.jsonl')) out.push(`${p}/${d}/${id}/subagents/${f}`);
    }
    return out.sort();
  }
  if (kind === 'codex') {
    const r = spawnSync('find', allToOs([`${envL('CODEX_HOME') || `${home()}/.codex`}/sessions`, '-name', `rollout-*${id}*.jsonl`, '-print']), { encoding: 'latin1', stdio: ['ignore', 'pipe', 'ignore'] });
    return (r.stdout ?? '').split('\n').filter((x) => x !== '');
  }
  return [];
}

// jq's lt: an ISO time with its fraction removed, as the local time; anything else: ""
function lt(v: unknown): string {
  const s = typeof v === 'string' ? v : v === undefined || v === null || v === false ? '' : JSON.stringify(v);
  const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})Z$/.exec(s.replace(/\.[0-9]+/, ''));
  if (!m) return '';
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!));
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const n0 = (v: unknown): unknown => (v === undefined || v === null || v === false ? 0 : v);
const tsv = (v: unknown): string => (typeof v === 'string' ? v.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n').replace(/\r/g, '\\r') : JSON.stringify(v));

// token_extract: a line per model call (tabs): key, local time, input, cache read, cache write, output
function tokenExtract(kind: string, file: string): string {
  const out: string[] = [];
  for (const raw of utf8Lines(file)) {
    let j: unknown; try { j = JSON.parse(raw); } catch { continue; }
    if (!obj(j)) continue;
    if (kind === 'claude') {
      if (j.type !== 'assistant') continue;
      const t = lt(j.timestamp ?? ''), m = j.message;
      if (!obj(m) || !obj(m.usage) || typeof m.id !== 'string' || m.model === '<synthetic>') continue;
      const u = m.usage;
      out.push([m.id, t, n0(u.input_tokens), n0(u.cache_read_input_tokens), n0(u.cache_creation_input_tokens), n0(u.output_tokens)].map(tsv).join('\t'));
    } else {
      if (j.type !== 'event_msg') continue;
      const t = lt(j.timestamp ?? ''), p = j.payload;
      if (!obj(p) || p.type !== 'token_count' || !obj(p.info) || !obj(p.info.last_token_usage)) continue;
      const i = p.info, u = p.info.last_token_usage as Record<string, unknown>;
      const total = obj(i.total_token_usage) ? n0(i.total_token_usage.total_tokens) : 0;
      out.push([`${basename(file)}:${typeof total === 'string' ? total : JSON.stringify(total)}`, t, (n0(u.input_tokens) as number) - (n0(u.cached_input_tokens) as number), n0(u.cached_input_tokens), n0(u.cache_write_input_tokens), n0(u.output_tokens)].map(tsv).join('\t'));
    }
  }
  return bytes(out.map((l) => `${l}\n`).join(''));
}

// token_calls: the model calls of a seat's recorded sessions; undefined when the seat has no session file
function tokenCalls(teamDir: string, name: string, kind: string): string | undefined {
  const ids = [...new Set(`${cat(`${teamDir}/seats/${name}.sessions`) ?? ''}\n${cat(`${teamDir}/seats/${name}.session`) ?? ''}`.split('\n').filter((x) => x !== ''))].sort();
  const cache = `${teamDir}/seats/tokens`;
  let found = false, all = '';
  for (const id of ids) {
    if (!/^[A-Za-z0-9-]+$/.test(id)) continue;
    for (const f of tokenFiles(kind, id)) {
      if (!isFile(f)) continue;
      found = true;
      const c = `${cache}/${name}-${basename(f)}.tsv`;
      const sz = String(statSync(B(f)).size);
      let stale = !isFile(c);
      if (!stale) stale = statSync(B(f)).mtimeMs > statSync(B(c)).mtimeMs || sz !== (cat(`${c}.size`) ?? '').replace(/\n$/, '');
      if (stale) { // a session file is read again only after it grew: its size is kept beside the cache
        mkdirSync(B(cache), { recursive: true });
        writeFileSync(B(`${c}.${process.pid}`), B(tokenExtract(kind, f))); renameSync(B(`${c}.${process.pid}`), B(c));
        writeFileSync(B(`${c}.size`), `${sz}\n`);
      }
      all += cat(c) ?? '';
    }
  }
  return found ? all.replace(/\n+$/, '') : undefined;
}

export const tokens = (teamDir: string, conf: Conf): string => tokenTable(tokenStats(teamDir, conf));

// token_stats_raw: the rows (the report's cost table reads them too)
export function tokenStats(teamDir: string, conf: Conf): string[] {
  const calls = new Map<string, Call[]>();
  for (const s of conf.seats) {
    const c = tokenCalls(teamDir, s.name, s.kind);
    if (c === undefined || c === '') continue; // a session file with no usage records is no measurement
    const last = new Map<string, string[]>();
    for (const l of c.split('\n')) { const f = l.split('\t'); last.set(f[0]!, f); } // a call on several lines counts once: its last line
    calls.set(s.name, [...last.values()].map((f) => [f[0]!, f[1] ?? '', Number(f[2]) || 0, Number(f[3]) || 0, Number(f[4]) || 0, Number(f[5]) || 0] as const));
  }
  return tokenRows(readLines(teamDir), conf.seats.map((s) => s.name), calls);
}
