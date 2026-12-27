// The machine's setup for squad-ts (bash's doctor, permissions, ui-setup): the tools it needs, Codex's rules and Claude's
// status line, herdr's sidebar. The commands that agents run are squad-ts's own program.
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Conf } from '../core/conf.ts';
import { jqPretty } from '../core/hook.ts';
import { Die } from './die.ts';
import { selfPath } from './self.ts';
import { Out } from './up.ts';
import { envL, toOs, utf8 } from './bytes.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const cat = (f: string): string | undefined => { try { return readFileSync(B(f)).toString('latin1'); } catch { return undefined; } };
const has = (cmd: string): boolean => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', cmd], { stdio: 'ignore' }).status === 0;
const fail = (o: Out, message: string): Die => new Die({ message, code: 1, out: o.text });
const codexHome = (): string => envL('CODEX_HOME') || `${envL('HOME')}/.codex`;
const bytes = (s: string): string => Buffer.from(s, 'utf8').toString('latin1');

// doctor's first lines: 1 when a tool is missing
export function toolLines(o: Out): number {
  let ok = 0;
  for (const t of ['git', 'jq', 'herdr']) { if (has(t)) o.say(`ok       ${t}`); else { o.say(`MISSING  ${t}`); ok = 1; } }
  return ok;
}

// squad doctor: 1 when a tool is missing. conf: the team's, when there is one ('' : no repository, undefined: no team.conf)
export function doctor(o: Out, conf: Conf | undefined | '', self: readonly string[]): number {
  let ok = toolLines(o);
  if (conf === undefined) o.say("note     no .team/team.conf here yet (run 'squad init')");
  else if (conf !== '') {
    const kinds: string[] = [];
    for (const s of conf.seats) {
      if (kinds.includes(s.kind)) continue;
      kinds.push(s.kind);
      if (has(s.kind)) o.say(`ok       ${s.kind} (agent)`); else { o.say(`MISSING  ${s.kind} (agent used in team.conf; if its command has another name, ignore this)`); ok = 1; }
    }
  }
  if (has('codex')) {
    const missing = codexMissing(self);
    o.say(missing.length === 0 ? 'ok       codex may run the squad commands of its seats without asking (squad candidate, squad plan, squad nightly and any other squad timed ask)' : missingNote(missing));
    const c = `${codexHome()}/config.toml`;
    if ((cat(c) ?? '').split('\n').some((l) => /^check_for_update_on_startup *= *false/.test(l))) o.say('ok       codex update check off (no update dialog blocking seats)');
    else { o.say('note     codex may show an update dialog that blocks a seat on start; to avoid it add'); o.say(`         check_for_update_on_startup = false   to ${c}`); }
  }
  o.say(process.env.HERDR_ENV === '1' ? 'ok       running inside herdr' : "note     not inside herdr ('squad up' opens this repository's own herdr session)");
  return ok;
}

const strEsc = (s: string): string => s.replace(/[\\"]/g, '\\$&'); // the inside of a "..." of TOML or of a Codex rule
// the program's words in a Codex prefix rule: each word of squad-ts's command, quoted
const ruleArgs = (self: readonly string[]): string => self.map((w) => `"${strEsc(w)}"`).join(', ');
// the squad commands that a Codex seat runs, and the rule that lets it: permissions writes them, doctor looks for them
const PUSH = 'timed 90 -- squad git push'; // the lead's push after a merge (061): this one command, for timed runs any
const CODEX_SUBS = ['herdr', 'git', 'done', 'heavy', 'dispatch', 'queue', 'merge', 'notify', 'consult', 'decisions', 'report', 'wait-owner', 'seen', PUSH];
const codexRule = (self: readonly string[], sub: string): string =>
  `prefix_rule(pattern=[${ruleArgs(self)}, ${sub === PUSH ? `"timed", "90", "--", ${ruleArgs(self)}, "git", "push"` : `"${sub}"`}], decision="allow")`;

function codexMissing(self: readonly string[]): string[] {
  const have = (cat(`${codexHome()}/rules/default.rules`) ?? '').split('\n');
  return CODEX_SUBS.filter((s) => !have.includes(codexRule(self, s)));
}
const missingNote = (missing: readonly string[]): string => `note     Codex seats will ask before these squad commands: ${missing.join(', ')}; run: squad-ts permissions, then start the team again (a running Codex keeps the rules it started with)`;

// a team with a Codex seat hears of a missing rule before the seat's prompt does (up)
export function codexNote(o: Out, conf: Conf, self: readonly string[]): void {
  if (!conf.seats.some((s) => s.kind === 'codex') || !has('codex')) return;
  const missing = codexMissing(self);
  if (missing.length > 0) o.say(missingNote(missing));
}

// squad permissions: Codex may run the squad commands of its seats; Claude's status line shows plan usage
export function permissions(o: Out, self: readonly string[]): void {
  const rules = has('codex') ? `${codexHome()}/rules/default.rules` : '';
  if (rules !== '') {
    mkdirSync(B(dirname(rules)), { recursive: true });
    for (const sub of CODEX_SUBS) {
      const rule = codexRule(self, sub);
      if ((cat(rules) ?? '').split('\n').includes(rule)) { o.say(`ok       Codex may run 'squad ${sub}' (${rules})`); continue; }
      appendFileSync(B(rules), B(`${rule}\n`));
      o.say(`Added to ${rules}:`); o.say(`  ${rule}`);
    }
  }
  const cs = `${envL('CLAUDE_CONFIG_DIR') || `${envL('HOME')}/.claude`}/settings.json`;
  const line = 'command -v squad >/dev/null 2>&1 && squad statusline 2>/dev/null || true'; // as bash's: the status line is the machine's, not a team's
  let cur: unknown; try { cur = JSON.parse(utf8(cat(cs) ?? '')); } catch { cur = undefined; }
  const sl = cur !== null && typeof cur === 'object' ? (cur as Record<string, unknown>).statusLine : undefined;
  const now = sl !== null && typeof sl === 'object' ? (sl as Record<string, unknown>).command : undefined;
  const current = now === undefined || now === null || now === false ? '' : bytes(typeof now === 'string' ? now : JSON.stringify(now));
  if (current === line) o.say('ok       Claude status line shows plan usage');
  else if (current !== '') o.say('note     Claude already has a status line; left as is. For usage bars, use: squad statusline');
  else {
    mkdirSync(B(dirname(cs)), { recursive: true });
    if ((cat(cs) ?? '') === '') writeFileSync(B(cs), '{}\n');
    let j: unknown; try { j = JSON.parse(utf8(cat(cs)!)); } catch { return; } // jq fails on a file that is no JSON: nothing changes
    if (j === null || typeof j !== 'object' || Array.isArray(j)) return;
    (j as Record<string, unknown>).statusLine = { type: 'command', command: utf8(line) };
    writeFileSync(B(cs), B(`${bytes(jqPretty(j))}\n`));
    o.say(`Set Claude's status line to 'squad statusline' (${cs})`);
  }
}

const MARK = '# squad sidebar (ticket 016)', END = '# end of squad sidebar';
// squad ui-setup: herdr's sidebar and status line show squad (a backup of the config is kept)
export function uiSetup(o: Out, self: readonly string[]): void {
  const cfg = envL('HERDR_CONFIG_PATH') || `${envL('XDG_CONFIG_HOME') || `${envL('HOME')}/.config`}/herdr/config.toml`;
  if (!existsSync(B(cfg))) { mkdirSync(B(dirname(cfg)), { recursive: true }); writeFileSync(B(cfg), ''); }
  const bak = `${cfg}.before-squad`;
  if (!existsSync(B(bak))) copyFileSync(B(cfg), B(bak)); // the first backup is the one from before squad
  copyFileSync(B(cfg), B(`${cfg}.squad-last`));
  // squad's earlier block: everything to its end mark; an older block without one: only its own lines
  let skip = false, old = false, kept = '';
  const ls = (cat(cfg) ?? '').split('\n'); if (ls.at(-1) === '') ls.pop();
  for (const l of ls) {
    if (l.startsWith(MARK)) { skip = true; old = true; continue; }
    if (skip && l.startsWith(END)) { skip = false; continue; }
    if (skip && l.startsWith('[ui]')) old = false;
    if (skip && old && /^[ \t\n\v\f\r]*(\[ui\.sidebar\.(agents|spaces)\]|rows[ \t\n\v\f\r]*=|row_gap[ \t\n\v\f\r]*=|#|$)/.test(l)) continue;
    if (skip && old && /^[ \t\n\v\f\r]*\[/.test(l)) skip = false;
    if (skip && !old) continue;
    if (!skip) kept += `${l}\n`;
  }
  if (kept.split('\n').some((l) => /^[ \t\n\v\f\r]*\[[ \t\n\v\f\r]*ui[ \t\n\v\f\r]*\][ \t\n\v\f\r]*(#.*)?$|^[ \t\n\v\f\r]*\[[ \t\n\v\f\r]*ui\.sidebar\.(agents|spaces)[ \t\n\v\f\r]*\]|^[ \t\n\v\f\r]*ui[ \t\n\v\f\r]*\./.test(l))) {
    throw fail(o, `your herdr config already has its own [ui] or sidebar settings: squad leaves them alone (${cfg}).`);
  }
  writeFileSync(B(cfg), B(`${kept}${MARK}: who does what, who needs you; written by 'squad ui-setup' (backup: ${basename(bak)})
[ui]
status_indicators = "symbols"
tab_bar_right = [{ type = "command", command = "${strEsc(selfPath(self))} herdr-line", interval_seconds = 10, timeout_seconds = 3 }]

[ui.sidebar.agents]
row_gap = 1
rows = [
  ["state_icon", "agent", "state_text"],
  [{ token = "$role", bold = true, rules = [{ equals = "lead", fg = "#cba6f7" }, { equals = "dev", fg = "#89b4fa" }, { equals = "tester", fg = "#a6e3a1" }, { equals = "reviewer", fg = "#f9e2af" }, { equals = "observer", fg = "#f5c2e7" }, { equals = "planner", fg = "#b4befe" }, { equals = "critic", fg = "#fab387" }] }, "$ticket", { token = "$when", dim = true }],
  [{ token = "$task", dim = true }],
]

[ui.sidebar.spaces]
rows = [
  ["state_icon", "workspace"],
  [{ token = "$team", fg = "#a6e3a1" }],
  [{ token = "$needs", fg = "#a6adc8", rules = [{ contains = "need you", fg = "#f38ba8", bold = true }] }, { token = "$lock", dim = true }],
]
${END}
`));
  if (spawnSync('herdr', ['config', 'check'], { env: { ...process.env, HERDR_CONFIG_PATH: toOs(cfg) }, stdio: 'ignore' }).status !== 0) {
    copyFileSync(B(`${cfg}.squad-last`), B(cfg));
    throw fail(o, 'herdr did not accept the settings; your config is back as it was.');
  }
  spawnSync('herdr', ['server', 'reload-config'], { stdio: 'ignore' });
  o.say(`herdr's sidebar and status line now show squad (backup: ${bak}).`);
}
