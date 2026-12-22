// The team's files from squad's templates (bash's render, subst and owner_filter), pure.
import type { Conf } from './conf.ts';

// subst: each pair's text replaced, in order, on each line; a replacement is not searched again
export function subst(text: string, pairs: readonly (readonly [string, string])[]): string {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((l) => {
    for (const [from, to] of pairs) if (from !== '') l = l.split(from).join(to);
    return `${l}\n`;
  }).join('');
}

// owner_filter: keep the <!-- owner:MODE --> sections of this team's owner mode, drop the others and the markers.
// Sections do not nest and each one closes with its own marker: anything else is a template error (line, why).
export function ownerFilter(text: string, mode: string): { out: string; error?: string } {
  let sec = '', out = '';
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const bad = (m: string) => ({ out, error: `squad: template error, line ${i + 1}: ${m}` });
    let m = /^<!-- owner:([a-z]+) -->$/.exec(l);
    if (m) { if (sec !== '') return bad('an owner section opens inside another'); sec = m[1]!; continue; }
    m = /^<!-- \/owner:([a-z]+) -->$/.exec(l);
    if (m) { if (m[1] !== sec) return bad(`closes owner:${m[1]} but owner:${sec} is open`); sec = ''; continue; }
    if (/<!-- \/?owner:/.test(l)) return bad('an owner marker must be alone on its line');
    if (sec === '' || sec === mode) out += `${l}\n`;
  }
  if (sec !== '') return { out, error: `squad: template error, line ${lines.length}: owner:${sec} is never closed` };
  return { out };
}

// the pairs render replaces: the team's values, and every squad or git command an agent runs as the program's path
export function renderPairs(conf: Conf, teamDir: string, sq: string): [string, string][] {
  const g = (k: string, d: string): string => conf.settings.get(k) || d;
  const num = (k: string, d: string): string => String(Number(g(k, d)));
  const pairs: [string, string][] = [
    ['$TEAM_DIR', teamDir], ['$TEAM_BASE', g('base', 'team/integration')], ['$REVIEW_ROUNDS', g('round_limit', '5')],
    ['$HEAVY_TIMEOUT', num('heavy_timeout', '20')], ['$STALL_MINUTES', num('stall_minutes', '15')], ['$OWNER', g('owner_name', 'the owner')],
    ['herdr agent ', `${sq} herdr agent `],
  ];
  for (const s of ['done', 'heavy', 'dispatch', 'queue', 'merge', 'consult', 'notify', 'decisions', 'wait-owner', 'seen', 'candidate', 'plan', 'timed']) pairs.push([`squad ${s} `, `${sq} ${s} `]);
  for (const s of ['git push', 'nightly', 'report']) pairs.push([`squad ${s}`, `${sq} ${s}`]);
  for (const s of ['switch', 'add', 'commit', 'merge', 'rebase', 'restore', 'stash']) pairs.push([`git ${s} `, `${sq} git ${s} `]);
  return pairs;
}

// the squad commands in a line that squad types to a seat, by the program's path (bash types a bare `squad`)
export const ownCommands = (text: string, sq: string): string =>
  text.replace(/(?<![\w./-]|\bthe )squad (?=(?:done|heavy|dispatch|queue|merge|consult|notify|decisions|report|wait-owner|seen|candidate|plan|timed|nightly)\b)/g, () => `${sq} `);
