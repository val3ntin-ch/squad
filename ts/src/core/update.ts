// update_conf (bash's update_conf_locked), pure: what a team.conf gets from its preset, and the lines squad says.
// A setting of the preset that the file lacks (by keyword) and a seat for a role it has none of are added at the end;
// seats that must never wait on a prompt get their flag; 'upgrade off' stops it all.
const SP = '[ \\t\\n\\v\\f\\r]';
const lines = (s: string): string[] => { const l = s.split('\n'); if (l.at(-1) === '') l.pop(); return l; };
const fields = (l: string): string[] => l.split(/[ \t\n\v\f\r]+/).filter((x) => x !== ''); // awk's $1..$NF
const hasLine = (text: string, re: RegExp): boolean => lines(text).some((l) => re.test(l));
const count = (text: string, re: RegExp): number => lines(text).filter((l) => re.test(l)).length;
const role = (r: string): RegExp => new RegExp(`^${SP}*seat${SP}+[^ \\t\\n\\v\\f\\r]+${SP}+[^ \\t\\n\\v\\f\\r]+${SP}+${r}(${SP}|$)`);

export const confPreset = (conf: string): string => { for (const l of lines(conf)) { const m = /^# preset: *([A-Za-z0-9_-]*)/.exec(l); if (m) return m[1]!; } return ''; };
export const markPreset = (conf: string, name: string): string => `# preset: ${name}\n${lines(conf).filter((l) => !l.startsWith('# preset:')).map((l) => `${l}\n`).join('')}`;

export interface Update { conf: string; say: string[] }

// preset: the preset file's text by its name (undefined: squad has no such preset); setup: detect_setup's command
export function updateConf(conf0: string, preset: (name: string) => string | undefined, setup: string, date: string): Update {
  let conf = conf0;
  const say: string[] = [];
  if (hasLine(conf, new RegExp(`^${SP}*upgrade${SP}+off(${SP}|#|$)`))) return { conf, say };
  let name = confPreset(conf);
  if (name === '') { // an older team.conf has no mark: judge by its seats
    const nd = count(conf, role('dev')), nr = count(conf, role('reviewer'));
    name = nd <= 1 && nr === 0 ? 'small' : nd >= 5 ? 'large' : 'default';
    conf = markPreset(conf, name);
    say.push(`  note     team.conf had no preset mark; squad takes it as '${name}' (from its seats) and wrote '# preset: ${name}' at the top. Change that line to choose another.`);
  }
  const src = preset(name);
  if (src === undefined) { say.push(`  note     team.conf names preset '${name}', which squad does not have: not updated.`); return { conf, say }; }
  let adds = '';
  for (const raw of lines(src)) { // settings: each keyword of the preset that team.conf does not have
    const l = raw.replace(/#.*/, '');
    const m = /^[ \t\n]*([^ \t\n]*)[ \t\n]*(.*?)[ \t\n]*$/.exec(l)!;
    const key = m[1]!; let rest = m[2]!;
    if (key === '' || key === 'seat') continue;
    if (hasLine(conf, new RegExp(`^${SP}*${key}(${SP}|$)`))) continue;
    if (key === 'rounds' && hasLine(conf, new RegExp(`^${SP}*round_limit(${SP}|$)`))) continue; // the same setting under its other name
    if (key === 'setup' && rest === '') rest = setup;
    if (key === 'plan') rest = 'optional'; // a team that already works is not stopped
    adds += `${key}${rest ? ` ${rest}` : ''}\n`;
  }
  const seatsOf = (t: string, r: string): string[][] => lines(t).map(fields).filter((f) => f[0] === 'seat' && f[3] === r);
  const devs = seatsOf(conf, 'dev').map((f) => f[1]!).join(',');
  for (const r of ['tester', 'reviewer', 'observer', 'planner', 'critic']) { // seats: each role the team has no seat for
    if (seatsOf(conf, r).length > 0) continue;
    const line = lines(src).find((l) => { const f = fields(l); return f[0] === 'seat' && f[3] === r; });
    if (line === undefined) continue;
    const n = fields(line)[1] ?? '';
    if (lines(conf).some((l) => { const f = fields(l); return f[0] === 'seat' && f[1] === n; })) { say.push(`  note     preset seat '${n}' not added: team.conf already has a seat with that name.`); continue; }
    if (r === 'reviewer') {
      if (devs === '') continue;
      const f = fields(line); while (f.length < 5) f.push(''); f[4] = devs;
      adds += `${f.join(' ')}\n`; // awk rebuilds the line with single spaces
    } else adds += `${line}\n`;
  }
  // seats that must never wait on a prompt: a Codex reviewer or critic gets -a never, a Claude observer dontAsk
  const fixed: string[] = [];
  const out = lines(conf).map((l) => {
    const c = l.indexOf('#');
    const code = (c >= 0 ? l.slice(0, c) : l).replace(/[ \t\n\v\f\r]+$/, '').replace(/^[ \t\n\v\f\r]+/, '');
    const com = c >= 0 ? l.slice(c) : '';
    const f = code === '' ? [] : code.split(/[ \t\n\v\f\r]+/);
    let add = '';
    if (f[0] === 'seat' && f[2] === 'codex' && (f[3] === 'reviewer' || f[3] === 'critic') && !/ (-a|--ask-for-approval|--dangerously-bypass-approvals-and-sandbox|--yolo)[ =]/.test(` ${code} `)) add = '-a never';
    if (f[0] === 'seat' && f[2] === 'claude' && f[3] === 'observer' && !/ (--permission-mode|--dangerously-skip-permissions)[ =]/.test(` ${code} `)) add = '--permission-mode dontAsk';
    if (add === '') return `${l}\n`;
    fixed.push(`${f[1] ?? ''}: ${add}`);
    return `${code} ${add}${com !== '' ? `  ${com}` : ''}\n`;
  });
  if (fixed.length > 0) {
    conf = out.join('');
    say.push('  updated  .team/team.conf: seats that must never wait on a prompt:', ...fixed.map((x) => `             ${x}`));
  }
  if (adds === '') return { conf, say };
  conf = `${conf}\n# added by squad update-conf on ${date} (preset ${name})\n${adds}`;
  const al = lines(adds);
  say.push(`  updated  .team/team.conf: ${al.filter((x) => x !== '').length} line(s) added from preset '${name}' (put 'upgrade off' in it to stop this):`, ...al.map((x) => `             ${x}`));
  return { conf, say };
}
