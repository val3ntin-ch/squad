// squad consult and squad plan (ticket 048e), as bash's cmd_consult and cmd_plan. A consult asks Codex for a second,
// read-only opinion from sources; a plan's claims need official sources and proofs, a critique, and the owner's seal.
import { Effect } from 'effect';
import { isatty } from 'node:tty';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { crossMark, planCheck, subst } from '../core/plan.ts';
import { allToOs, clip, toOs, envL } from './bytes.ts';
import { Die } from './die.ts';
import { transactSync } from './ledger.ts';
import { leadLine } from './queue.ts';
import { sq, squadHome } from './self.ts';
import { SEAT_NOW, seatMayTypeIO, seatSend, type Team } from './seat.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const readOr = (p: string): string | undefined => { try { return readFileSync(B(p)).toString('latin1'); } catch { return undefined; } };
const isFile = (p: string): boolean => { try { return statSync(B(p)).isFile(); } catch { return false; } };
const isDir = (p: string): boolean => { try { return statSync(B(p)).isDirectory(); } catch { return false; } };
const hash = (p: string): string => { try { return createHash('sha256').update(readFileSync(B(p))).digest('hex'); } catch { return ''; } };
const names = (d: string): string[] => { try { return readdirSync(B(d), { encoding: 'buffer' }).map((b) => b.toString('latin1')); } catch { return []; } };
const log = (t: Team, seat: string, task: string, event: string, detail: string): void => { transactSync(t.teamDir, t.conf, () => ({ ok: true, events: [{ seat, task, event, detail }] })); };
const stamp = (): string => { const d = new Date(), p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const firstRole = (t: Team, role: string): string => t.conf.seats.find((s) => s.role === role)?.name ?? '';
const seatWhy = (): string => (SEAT_NOW === 'dialog' ? 'shows a dialog' : SEAT_NOW === 'limit' ? 'is at its usage limit' : SEAT_NOW === 'unknown' ? 'could not be reached (unknown)' : `is ${SEAT_NOW}`);
const onPath = (cmd: string): boolean => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', toOs(cmd)], { stdio: 'ignore' }).status === 0;
const CONSULT_CMD = 'codex --search exec -m gpt-6.1-sol -c model_reasoning_effort=medium';

interface Consult { readonly n: number; readonly out: string; readonly log: string; readonly argv: string[]; readonly cwd: string; readonly question: string; readonly cmd: string }

// the part of a consult that runs Codex and writes its file: in the caller's turn (--wait), or detached
function consultRun(t: Team, c: Consult, wait: boolean): boolean {
  const fd = openSync(B(c.log), 'w');
  let rc: number;
  try {
    const r = spawnSync(c.argv[0]!, c.argv.slice(1).map(toOs), { cwd: toOs(c.cwd), stdio: [wait ? 'inherit' : 'ignore', fd, fd] });
    rc = r.status ?? 1;
  } finally { closeSync(fd); }
  let answer: Buffer | undefined; try { answer = readFileSync(B(`${c.out}.tmp`)); } catch { /* none */ }
  if (rc === 0 && answer !== undefined && answer.length > 0) {
    writeFileSync(B(c.out), Buffer.concat([B(`# Consult ${c.n}\n\n- Question: ${c.question}\n- Asked: ${stamp()}\n- Model: ${c.cmd}\n\n`), answer]));
    rmSync(B(`${c.out}.tmp`), { force: true });
    log(t, t.conf.lead, '-', 'CONSULT_READY', `n=${c.n}`);
    if (!wait) leadLine(t, `[squad] consult ${c.n} is ready: ${c.out}. Compare it with your own options, then decide and write the decision block. (Notification: first finish what you were doing.)`);
    return true;
  }
  log(t, t.conf.lead, '-', 'CONSULT_FAILED', `n=${c.n} rc=${rc}`);
  if (!wait) leadLine(t, `[squad] consult ${c.n} failed (exit ${rc}): ${c.log}. Decide without it and write 'GPT: consult failed' in the decision.`);
  return false;
}

// the consult itself: the checks, the number, the prompt and the CONSULT line; then the run (or its detached process)
function consultStart(t: Team, repo: string, args: readonly string[], template: string, self: readonly string[]): { ok: false; why: string } | { ok: true; c: Consult; wait: boolean } {
  let a = [...args];
  const wait = a[0] === '--wait'; if (wait) a = a.slice(1);
  if (a.length < 1 || a[0] === '') return { ok: false, why: 'usage: squad consult [--wait] "<question>" [file...]' };
  const [question, ...files] = a as [string, ...string[]];
  const cmd = t.conf.settings.get('consult') ?? CONSULT_CMD;
  const cmdv = cmd.trim().split(/[ \t\n]+/);
  if (cmdv[0] !== 'codex') return { ok: false, why: `consult runs Codex ('consult codex …' in team.conf); '${cmdv[0] ?? ''}' is not supported yet.`.replace('…', Buffer.from('…', 'utf8').toString('latin1')) };
  if (!onPath('codex')) return { ok: false, why: 'codex is not installed: squad consult needs it (or remove the consult step from the lead role).' };
  const dir = `${t.teamDir}/consult`;
  mkdirSync(B(dir), { recursive: true });
  // the number is reserved by an exclusive create: two consults started together never share one
  const ns = names(dir).map((x) => /^([0-9]+)\.md$/.exec(x)?.[1]).filter((x): x is string => x !== undefined).map(Number);
  let n = (ns.length ? Math.max(...ns) : 0) + 1;
  for (;;) {
    try { writeFileSync(B(`${dir}/${n}.md`), `# Consult ${n} (running)\n`, { flag: 'wx' }); break; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') return { ok: false, why: `cannot write ${dir}/${n}.md: ${code ?? String(e)}` }; // bash tries the next number forever (ticket 051)
      n++;
    }
  }
  const out = `${dir}/${n}.md`;
  const fileList = files.map((f) => `\n- ${f}`).join('');
  const I = `${repo}-team/integration`;
  const prompt = subst(readOr(`${squadHome()}/templates/${template}`) ?? '', [['{{QUESTION}}', question], ['{{FILES}}', fileList || '- (none named; read what you need in the repository)'], ['{{TEAM_DIR}}', t.teamDir], ['{{REPO}}', I]]).replace(/\n+$/, ''); // as $(...) holds it
  const c: Consult = { n, out, log: `${dir}/${n}.log`, argv: [...cmdv, '-s', 'read-only', '--skip-git-repo-check', '-o', `${out}.tmp`, prompt], cwd: isDir(I) ? I : repo, question, cmd };
  log(t, t.conf.lead, '-', 'CONSULT', `n=${n} ${question}`);
  if (!wait) spawn(toOs(self[0]!), allToOs([...self.slice(1), '_consult-run', JSON.stringify(c)]), { detached: true, stdio: 'ignore' }).on('error', (e) => consultBroke(t, c, e)).unref();
  return { ok: true, c, wait };
}

// the detached run of a consult (squad-ts _consult-run <the consult as JSON>)
export function consultDetached(t: Team, json: string): void {
  const c = JSON.parse(json) as Consult;
  try { consultRun(t, c, false); } catch (e) { consultBroke(t, c, e as Error); }
}
// a detached consult that could not start, or could not write its files: nobody reads its error, so the lead is told
function consultBroke(t: Team, c: Consult, e: Error): void {
  try { log(t, t.conf.lead, '-', 'CONSULT_FAILED', `n=${c.n} ${e.message}`); } catch { /* the lead is still told */ }
  leadLine(t, `[squad] consult ${c.n} failed (${e.message}): ${c.log}. Decide without it and write 'GPT: consult failed' in the decision.`);
}

export const consult = (t: Team, repo: string, args: readonly string[], self: readonly string[], template = 'consult-prompt.md') => Effect.gen(function* () {
  const s = consultStart(t, repo, args, template, self);
  if (!s.ok) return yield* Effect.fail(new Die({ message: s.why, code: 1 }));
  if (!s.wait) return `consult ${s.c.n} started in the background; you get a line when ${s.c.out} is written. Work on other steps meanwhile.\n`;
  if (!consultRun(t, s.c, true)) return yield* Effect.fail(new Die({ message: `consult ${s.c.n} failed; see ${s.c.log}`, code: 1 }));
  return `${s.c.out}\n`;
});

// the owner's typed answer, one line from the terminal. Never touch process.stdin before it: Node then makes the terminal
// non-blocking, and this read ends at once with EAGAIN
function readLine(): string {
  const b = Buffer.alloc(1); let s = '';
  for (;;) { let n = 0; try { n = readSync(0, b, 0, 1, null); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EOF') break; throw e; } if (n === 0 || b[0] === 10) break; s += String.fromCharCode(b[0]!); }
  return s.replace(/\r$/, '');
}

export const plan = (t: Team, repo: string, args: readonly string[], self: readonly string[]) => Effect.gen(function* () {
  const { teamDir } = t;
  let out = '';
  const say = (s: string): void => { out += `${s}\n`; };
  const fail = (message: string) => Effect.fail(new Die({ message, code: 1, out }));
  const owner = t.conf.settings.get('owner_name') ?? 'the owner';
  let mode = 'start', feature = '', goal = '';
  for (const a of args) {
    if (a === '--check') mode = 'check'; else if (a === '--approve') mode = 'approve'; else if (a === '--critique') mode = 'critique'; else if (a === '--feature') feature = 'new';
    else if (a.startsWith('-')) return yield* fail(`squad plan: unknown option '${a}' (a goal does not start with '-'; squad plan --help).`);
    else if (/^F-[0-9]+$/.test(a)) feature = a; else goal = goal ? `${goal} ${a}` : a;
  }
  if (feature === 'new' && mode !== 'start') return yield* fail('--feature goes with a new goal: squad plan "<goal>" --feature');
  mkdirSync(B(`${teamDir}/plan/proofs`), { recursive: true });
  const planOf = (f: string): string => (f ? `${teamDir}/plan/${f}.md` : `${teamDir}/PLAN.md`);
  const critOf = (f: string): string => (f ? `${teamDir}/plan/critique-${f}.md` : `${teamDir}/plan/critique.md`);
  const rel = (p: string): string => (p.startsWith(`${repo}/`) ? p.slice(repo.length + 1) : p);
  const proof = (name: string): boolean => { const f = `${teamDir}/plan/proofs/${name}`; try { const st = statSync(B(f)); return st.isFile() && st.size > 0; } catch { return false; } }; // bash: [ -f ] && [ -s ]
  const check = (p: string, c: string): string[] => planCheck({ plan: isFile(p) ? readOr(p) : undefined, planPath: p, critique: isFile(c) ? readOr(c) : undefined, proof, clip });
  const problems = (ps: string[]): void => { process.stderr.write(B(ps.map((x) => `  ${crossMark} ${x}\n`).join(''))); };
  const roleFile = (r: string): string => `${teamDir}/roles/${r}.md`;
  if (mode === 'check') {
    const p = planOf(feature), ps = check(p, critOf(feature));
    if (ps.length) { problems(ps); return yield* fail(`the plan is not complete: ${rel(p)}`); }
    say(`PLAN OK: ${rel(p)}`); return out;
  }
  if (mode === 'critique') {
    const p = planOf(feature), crit = critOf(feature);
    if (!isFile(p)) return yield* fail(`no plan: ${p}`);
    const critic = firstRole(t, 'critic');
    if (critic !== '') {
      if (!seatMayTypeIO(t, 'message', critic)) return yield* fail(`the critic seat (${critic}) ${seatWhy()}: nothing was sent. Read its pane, then run squad plan --critique again.`);
      rmSync(B(crit), { force: true });
      if (seatSend(t, 'message', critic, `[squad] Critique the plan ${p} (proofs in ${teamDir}/plan/proofs/). Write ${crit} by your role file (${roleFile('critic')}): one '- [ ] <id>: <problem>' line per problem, then 'ITEMS: <n>'. Then tell ${firstRole(t, 'planner')}.`) !== 0) {
        return yield* fail(`the critic seat (${critic}) did not take the prompt: is the team up?`);
      }
      log(t, critic, feature || '-', 'PLAN_CRITIQUE', 'asked');
      say(`${critic} critiques ${rel(p)} in the plan tab; it writes ${rel(crit)} and tells the planner.`);
      return out;
    }
    const s = consultStart(t, repo, ['--wait', 'Critique this plan: list every claim you cannot verify, each source that is not official, each proof that does not show its claim.', p, `${teamDir}/plan/proofs`], 'critique-prompt.md', self);
    if (!s.ok) { process.stderr.write(B(`squad: ${s.why}\n`)); return yield* fail(`the critique failed; see ${teamDir}/consult/`); }
    if (!consultRun(t, s.c, true)) { process.stderr.write(B(`squad: consult ${s.c.n} failed; see ${s.c.log}\n`)); return yield* fail(`the critique failed; see ${teamDir}/consult/`); }
    const answer = readOr(s.c.out);
    if (answer === undefined) return yield* fail(`the critique gave no answer file: ${s.c.out}`);
    const lines = answer.split('\n');
    const items = lines.filter((l) => /^ITEMS: *[0-9]+ *$/.test(l)).at(-1)?.match(/[0-9]+/)?.[0] ?? '';
    if (items === '') return yield* fail(`the critique did not end with 'ITEMS: <n>': it is not trusted; run squad plan --critique again (${s.c.out})`);
    const open = lines.filter((l) => /^[ \t\n\v\f\r]*- \[ \]/.test(l));
    if (String(open.length) !== items) return yield* fail(`the critique counts ${items} items but lists another number: not trusted (${s.c.out})`);
    writeFileSync(B(crit), B(`# Critique of ${basename(p)} (GPT, ${stamp()})\n\nThe planner answers each item: change "- [ ]" to "- [x]" and write what changed or why the claim holds, with a source.\n\n${items !== '0' ? open.map((l) => `${l}\n`).join('') : ''}ITEMS: ${items}\n`));
    log(t, firstRole(t, 'planner'), feature || '-', 'PLAN_CRITIQUE', `items=${items}`);
    say(`critique written: ${rel(crit)}`);
    return out;
  }
  if (mode === 'approve') {
    if ((process.env.TEAM_ROLE ?? '') !== '') return yield* fail(`only ${owner} approves a plan (an agent's pane cannot).`);
    const p = planOf(feature), crit = critOf(feature);
    if (!isatty(0)) return yield* fail('approve from your own terminal: it asks you to type APPROVE.');
    // the owner approves one snapshot: the one checked, shown and sealed; any other content gets no seal
    const snap = readOr(p) ?? '';
    const ps = planCheck({ plan: snap, planPath: p, critique: isFile(crit) ? readOr(crit) : '', proof, clip }); // bash checks a snapshot of the critique: it always exists
    if (ps.length) { problems(ps); return yield* fail('not approved: the plan does not pass the check.'); }
    process.stderr.write(B(`Approve ${rel(p)}? It starts the work. Type APPROVE: `));
    if (readLine() !== 'APPROVE') return yield* fail('not approved.');
    if (hash(p) !== createHash('sha256').update(B(snap)).digest('hex')) return yield* fail('the plan changed while you were approving it: run squad plan --approve again.');
    const st = `Status: approved by ${owner} ${stamp()}`;
    const rows = snap.split('\n'); if (rows[rows.length - 1] === '') rows.pop();
    const i = rows.findIndex((l) => l.startsWith('Status:'));
    const next = i >= 0 ? rows.map((l, k) => (k === i ? st : l)) : [rows[0] ?? '', '', st, ...rows.slice(1)];
    const text = `${next.join('\n')}\n`;
    writeFileSync(B(p), B(text));
    const sealed = createHash('sha256').update(B(text)).digest('hex'); // the seal is of the text checked and written, never a later edit
    if (hash(p) !== sealed) return yield* fail('the plan changed while it was written: not approved.');
    const session = t.conf.settings.get('session') ?? basename(repo).replace(/[^A-Za-z0-9._\n-]/g, '-');
    const seal = `${envL('HOME')}/.config/squad/approvals/${session}-${basename(p)}.sha256`;
    mkdirSync(B(dirname(seal)), { recursive: true });
    const tmp = `${seal}.tmp.${process.pid}`; const fd = openSync(B(tmp), 'w'); writeSync(fd, `${sealed}\n`); closeSync(fd); renameSync(B(tmp), B(seal));
    log(t, t.conf.lead, feature || '-', 'PLAN_APPROVED', basename(p));
    say(`approved: ${rel(p)}`); return out;
  }
  if (goal === '') return yield* fail('usage: squad plan "<goal>" [--feature] | --check [F-n] | --critique [F-n] | --approve [F-n]');
  const planner = firstRole(t, 'planner');
  if (planner === '') return yield* fail("this team has no planner seat: run 'squad update-conf' (it adds one), then 'squad up'.");
  if (!seatMayTypeIO(t, 'message', planner)) return yield* fail(`the planner seat (${planner}) ${seatWhy()}: nothing was sent. Read its pane, then run squad plan again.`);
  const draft = (): string => subst(readOr(`${squadHome()}/templates/PLAN.md`) ?? '', [['{{GOAL}}', goal]]);
  if (feature === 'new') {
    const ns = names(`${teamDir}/plan`).map((x) => /^F-([0-9]*)\.md$/.exec(x)?.[1]).filter((x): x is string => x !== undefined).map((x) => Number(x || 0));
    for (let n = (ns.length ? Math.max(...ns) : 0) + 1; feature === 'new'; n++) { // the number is taken by the file itself: two plans at once never write the same one
      try { writeFileSync(B(planOf(`F-${n}`)), '', { flag: 'wx' }); feature = `F-${n}`; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return yield* fail(`could not write in ${teamDir}/plan.`); }
    }
  }
  const p = planOf(feature);
  const cur = isFile(p) ? readOr(p) ?? '' : '';
  if (cur === '' || (cur.includes('(the goal: squad plan') && cur.split('\n').includes('Status: draft'))) writeFileSync(B(p), B(draft())); // a new plan, or the draft from init: it gets its goal
  else say(`the plan exists: ${rel(p)} (the planner goes on with it; an edit voids an approval)`);
  log(t, planner, feature || '-', 'PLAN_START', goal);
  if (seatSend(t, 'message', planner, `[squad] Plan this: ${goal}. Write ${p} by your role file (${roleFile('planner')}): official sources, proofs in ${teamDir}/plan/proofs/, then '${sq()} plan --critique${feature ? ` ${feature}` : ''}' and '${sq()} plan --check${feature ? ` ${feature}` : ''}'.`) !== 0) {
    return yield* fail("the planner seat did not take the prompt: is the team up? ('squad up')");
  }
  say(`the planner works on ${rel(p)}; it tells the lead when it passes the check. Then: squad plan --approve${feature ? ` ${feature}` : ''}`);
  return out;
});
