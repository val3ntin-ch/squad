// team.conf, checked as bash's load_conf checks it: the same rules, the same messages, in the same order.
// The commands read the settings they use from `settings` (the last line of each keyword, as bash's load_conf sets it).
import type { Team } from './project.ts';

export interface Seat { readonly name: string; readonly kind: string; readonly role: string; readonly reviews: string; readonly args: string }
export interface Conf extends Team {
  readonly seats: readonly Seat[];
  readonly settings: ReadonlyMap<string, string>;
  readonly skills: readonly (readonly string[])[]; // seat_skill lines: role, case (task or fix), skill
  readonly doneChecks: readonly string[]; // done_check commands, blanks squeezed, in order
}
export type ConfResult = { readonly ok: true; readonly team: Conf } | { readonly ok: false; readonly message: string };

const ROLES = ['lead', 'dev', 'reviewer', 'tester', 'observer', 'planner', 'critic'];
const MINUTES = /^[1-9][0-9]{0,2}$/;

// bash's `read -r a b ... rest <<<"$line"`: words on blanks, tabs, newlines; the last variable keeps the rest, trimmed.
function readWords(line: string, n: number): string[] {
  const out: string[] = [];
  let s = line.replace(/^[ \t\n]+/, '');
  for (let i = 1; i < n; i++) {
    const m = /^[^ \t\n]*/.exec(s)![0];
    out.push(m);
    s = s.slice(m.length).replace(/^[ \t\n]+/, '');
  }
  out.push(s.replace(/[ \t\n]+$/, ''));
  return out;
}

export function parseConf(text: string): ConfResult {
  const seats: Seat[] = [];
  const settings = new Map<string, string>();
  let seatMcp = '';
  const doneChecks: string[] = [], skills: string[][] = [];
  const lines = text.replace(/\0/g, '').split('\n'); // bash's read drops NUL bytes
  if (lines[lines.length - 1] === '') lines.pop();
  const fail = (message: string): ConfResult => ({ ok: false, message });
  for (const [i, full] of lines.entries()) {
    const at = `team.conf line ${i + 1}: `;
    const [kw = '', rest = ''] = readWords(full.split('#')[0]!, 2);
    if (kw !== '' && kw !== 'seat' && !(kw === 'base' && rest === '')) settings.set( // bash: base with no text keeps the base
      kw === 'rounds' ? 'round_limit' : kw, rest);
    switch (kw) {
      case '': case 'base': case 'setup': case 'name': case 'notify': case 'step': case 'escalate_model':
      case 'observer_deep_model': case 'limit_fallback':
        break;
      case 'rounds': case 'round_limit':
        if (!/^[1-9][0-9]?$/.test(rest)) return fail(`${at}'${kw}' needs a number from 1 to 99.`);
        break;
      case 'heavy_silent_minutes': case 'idle_minutes':
        if (!/^[0-9]{1,3}$/.test(rest)) return fail(`${at}'${kw}' needs a number of minutes (0 to 999; 0 turns it off).`);
        break;
      case 'lead_clear_tokens':
        if (!/^[0-9]{1,7}$/.test(rest)) return fail(`${at}'${kw}' needs a number of tokens (0 to 9999999; 0 turns it off).`);
        break;
      case 'heavy_timeout': case 'heavy_timeout_dev': case 'stall_minutes': case 'observe_minutes':
        if (!MINUTES.test(rest)) return fail(`${at}'${kw}' needs a number of minutes (1 to 999).`);
        break;
      case 'flake_rerun':
        if (rest !== '0' && rest !== '1') return fail(`${at}'flake_rerun' is 0 or 1.`);
        break;
      case 'test_once': case 'verify_hook': case 'upgrade': case 'notify_os': case 'seat_restart':
        if (rest !== 'on' && rest !== 'off') return fail(`${at}'${kw}' is on or off.`);
        break;
      case 'owner':
        if (rest !== 'visual' && rest !== 'all') return fail(`${at}'owner' is visual or all.`);
        break;
      case 'sample_percent':
        if (!/^[1-9][0-9]?$/.test(rest)) return fail(`${at}'sample_percent' is a number from 1 to 99.`);
        break;
      case 'owner_name':
        if (rest === '') return fail(`${at}'owner_name' needs a name.`);
        break;
      case 'stall_alert_minutes':
        if (!MINUTES.test(rest)) return fail(`${at}'stall_alert_minutes' needs minutes (1 to 999).`);
        break;
      case 'notice_redeliver_minutes': case 'notice_owner_minutes': case 'owner_reminder_hours':
        if (!MINUTES.test(rest)) return fail(`${at}'${kw}' needs a number (1 to 999).`);
        break;
      case 'plan':
        if (rest !== 'required' && rest !== 'optional') return fail(`${at}'plan' is required or optional.`);
        break;
      case 'done_check': {
        if (rest === '') return fail(`${at}'done_check' needs the text of a check command, e.g. done_check yarn knip`);
        const cmd = rest.replace(/[ \t]+/g, ' ');
        if (/['"]|&&|;|\|/.test(cmd)) {
          return fail(`${at}a 'done_check' command has no quote, &&, ; or |: its run is logged without quotes and could never match. Put the command in a script or a package script, and name that (e.g. done_check yarn check:unit).`);
        }
        doneChecks.push(cmd);
        break;
      }
      case 'seat_mcp':
        if (rest === 'inherit') seatMcp = '';
        else if (rest === 'none') seatMcp = '*';
        else if (/^none([ \t\n\r\f\v]+[a-z][a-z0-9_-]*)+$/.test(rest)) seatMcp = rest.slice(4);
        else return fail(`${at}'seat_mcp' is inherit, none, or none <seat> [<seat>...].`);
        break;
      case 'seat_skill': {
        if (!/^(dev[ \t\n\r\f\v]+(task|fix)|reviewer[ \t\n\r\f\v]+task)[ \t\n\r\f\v]+\/[A-Za-z0-9_-]+$/.test(rest)) return fail(`${at}'seat_skill' is dev task, dev fix or reviewer task, then /<skill>, e.g. seat_skill dev fix /diagnosing-bugs`);
        const s = rest.replace('/', '').split(/[ \t\n\r\f\v]+/);
        if (skills.some((o) => o[0] === s[0] && o[1] === s[1])) return fail(`${at}'seat_skill ${s[0]} ${s[1]}' is there twice: one skill for each case.`);
        skills.push(s);
        break;
      }
      case 'nightly_workflow':
        if (!/^[A-Za-z0-9._-]*$/.test(rest)) return fail(`${at}'nightly_workflow' is the file name of a workflow, e.g. nightly.yml.`);
        break;
      case 'consult':
        if (rest === '') return fail(`${at}'consult' needs a command, e.g. consult codex --search exec -m gpt-6.1-sol`);
        break;
      case 'session':
        if (!/^[A-Za-z0-9._-]+$/.test(rest)) return fail(`${at}'session' is a herdr session name (letters, digits, . _ -).`);
        break;
      case 'seat': {
        const [name = '', kind = '', role = '', reviews = '', args = ''] = readWords(rest, 5);
        if (role === '') return fail(`${at}expected 'seat <name> <agent> <role> <reviews> [args]'.`);
        if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name)) return fail(`${at}seat name '${name}' must be lowercase letters, digits, - or _.`);
        if (!ROLES.includes(role)) return fail(`${at}role '${role}' must be lead, dev, reviewer, tester, observer, planner or critic.`);
        if (seats.some((s) => s.name === name)) return fail(`${at}seat '${name}' is defined twice.`);
        seats.push({ name, kind, role, reviews: reviews === '' ? '-' : reviews, args });
        break;
      }
      default:
        return fail(`${at}unknown keyword '${kw}'.`);
    }
  }
  const leads = seats.filter((s) => s.role === 'lead');
  if (leads.length !== 1) return fail(`team.conf must define exactly one seat with the role 'lead' (found ${leads.length}).`);
  if (seatMcp !== '*') {
    for (const m of seatMcp.split(/[ \t\n\r\f\v]+/).filter(Boolean)) {
      if (!seats.some((s) => s.name === m)) return fail(`team.conf: 'seat_mcp none' names '${m}', which is not a seat.`);
    }
  }
  for (const r of seats.filter((s) => s.role === 'reviewer')) {
    if (r.reviews === '-') return fail(`team.conf: reviewer '${r.name}' must name the dev(s) it reviews.`);
    const targets = r.reviews.split(',');
    if (targets[targets.length - 1] === '') targets.pop();
    for (const t of targets) {
      if (!seats.some((s) => s.name === t && s.role === 'dev')) return fail(`team.conf: reviewer '${r.name}' reviews '${t}', which is not a dev seat.`);
    }
  }
  return { ok: true, team: { lead: leads[0]!.name, seats, settings, skills, doneChecks } };
}
