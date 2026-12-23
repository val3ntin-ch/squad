// The team's panes and seats in herdr (bash's start-seat, and the layout helpers of up): tabs, splits, a seat's start.
import { Effect } from 'effect';
import { basename } from 'node:path';
import type { Seat } from '../core/conf.ts';
import { Die } from './die.ts';
import { herdr } from './herdr.ts';
import { renderTeamFiles } from './render.ts';
import type { Team } from './seat.ts';
import { paths, startSeat, type Paths } from './start.ts';
import { selfPath } from './self.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const json = (s: string): unknown => { try { return JSON.parse(s.split('\n').find((l) => l.trim() !== '') ?? ''); } catch { return undefined; } };
const at = (v: unknown, ...ks: string[]): unknown => ks.reduce<unknown>((o, k) => (o !== null && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), v);
const list = (v: unknown, ...ks: string[]): unknown[] => { const x = at(v, ...ks); return Array.isArray(x) ? x : []; };
const str = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v));

// live: each line is written when it is said (squad up takes minutes)
export class Out {
  text = ''; live = false;
  say(l: string): void { this.add(`${l}\n`); }
  add(s: string): void { if (this.live) process.stdout.write(Buffer.from(s, 'latin1')); else this.text += s; }
}
const fail = (o: Out, message: string): Die => new Die({ message, code: 1, out: o.text });

// the team's workspace in herdr: '<repository> team'
export const workspaceId = (t: Team, repo: string): string =>
  str(at(list(json(herdr(t.teamDir, ['workspace', 'list']).out), 'result', 'workspaces').find((w) => at(w, 'label') === `${basename(repo)} team`), 'workspace_id'));

// jq -er of one field: a value that is null, false or missing is an error
const field = (out: string, ...ks: string[]): string | undefined => { const v = at(json(out), ...ks); return v === undefined || v === null || v === false ? undefined : str(v); };

export function split(t: Team, o: Out, pane: string, dir: string, cwd: string, ratio?: string): string {
  const r = herdr(t.teamDir, ['pane', 'split', pane, '--direction', dir, '--cwd', cwd, ...(ratio ? ['--ratio', ratio] : []), '--no-focus']);
  const p = field(r.out, 'result', 'pane', 'pane_id');
  if (p === undefined) throw fail(o, 'unexpected response from herdr while creating panes.');
  return p;
}
export function newTab(t: Team, o: Out, ws: string, label: string, cwd: string): string {
  const p = field(herdr(t.teamDir, ['tab', 'create', '--workspace', ws, '--label', label, '--cwd', cwd, '--no-focus']).out, 'result', 'root_pane', 'pane_id');
  if (p === undefined) throw fail(o, 'unexpected response from herdr while creating a tab.');
  return p;
}
export function planTab(t: Team, o: Out, p: Paths, ws: string, s: Seat): string {
  const pane = newTab(t, o, ws, 'plan', `${p.wtRoot}/integration`);
  herdr(t.teamDir, ['pane', 'rename', pane, s.name]);
  return pane;
}
export function observePane(t: Team, o: Out, p: Paths, pane: string, self: readonly string[]): boolean { // the watcher that drives the observer's passes, below its pane
  let w = '';
  try { w = split(t, o, pane, 'down', `${p.wtRoot}/integration`, '0.7'); } catch (e) { if (!(e instanceof Die)) throw e; process.stderr.write(`squad: ${e.message}\n`); }
  if (w !== '' && herdr(t.teamDir, ['pane', 'rename', w, 'observe']).ok && herdr(t.teamDir, ['pane', 'run', w, `${selfPath(self)} watch --observe`]).ok) return true;
  if (w !== '') herdr(t.teamDir, ['pane', 'close', w]); // up finds it by its name: one without a name would get a second one beside it
  process.stderr.write("  the observe pane did not start: run 'squad up' again\n");
  return false;
}
export function observerTab(t: Team, o: Out, p: Paths, ws: string, s: Seat, self: readonly string[]): string {
  const pane = newTab(t, o, ws, 'observer', `${p.wtRoot}/integration`);
  observePane(t, o, p, pane, self);
  herdr(t.teamDir, ['pane', 'rename', pane, s.name]);
  return pane;
}

const runs = (t: Team, seat: string): boolean => list(json(herdr(t.teamDir, ['agent', 'list']).out), 'result', 'agents').some((a) => at(a, 'name') === seat);
const firstRole = (t: Team, role: string): Seat | undefined => t.conf.seats.find((s) => s.role === role);

// squad start-seat <seat>: one seat in the running team (one added to team.conf later); the planner gets its plan tab
export const startSeatCmd = (t: Team, repo: string, args: readonly string[], self: readonly string[]) => Effect.try({
  try: () => {
    const o = new Out();
    const seat = args[0] ?? '';
    if (seat === '') throw fail(o, 'usage: squad start-seat <seat>');
    const s = t.conf.seats.find((x) => x.name === seat);
    if (!s) throw fail(o, `no seat named '${seat}' in team.conf (run 'squad update-conf' to add the preset's new seats).`);
    if (runs(t, seat)) throw fail(o, `${seat} runs already.`);
    const ws = workspaceId(t, repo);
    if (ws === '') throw fail(o, "no running team workspace: start the team with 'squad up'.");
    const err = renderTeamFiles(t, self);
    if (err !== '') { process.stderr.write(B(`${err}\n`)); throw new Die({ message: '', code: 1, out: o.text }); }
    const p = paths(repo);
    let pane: string;
    if (s.role === 'planner') pane = planTab(t, o, p, ws, s);
    else if (s.role === 'observer') pane = observerTab(t, o, p, ws, s, self);
    else if (s.role === 'critic') {
      const pl = firstRole(t, 'planner')?.name ?? '';
      const pp = str(list(json(herdr(t.teamDir, ['pane', 'list', '--workspace', ws]).out), 'result', 'panes').map((x) => at(x, 'label') === pl ? at(x, 'pane_id') : undefined).find((x) => x !== undefined));
      if (pp === '') throw fail(o, `no planner pane: start the planner first (squad start-seat ${pl}).`);
      pane = split(t, o, pp, 'right', `${p.wtRoot}/integration`, '0.5');
    } else throw fail(o, "start-seat starts a planner (and its critic), a critic or an observer; for other seats run 'squad up'.");
    const one = (x: Seat, where: string, bad: string): void => {
      const r = startSeat(t, p, x, where, self);
      o.text += r.out; if (r.err) process.stderr.write(B(r.err));
      if (r.failed === 'stopped') throw new Die({ message: '', code: 1, out: o.text });
      if (r.failed !== 0) throw fail(o, bad);
    };
    one(s, pane, `${seat} did not start: see its pane in the plan tab.`);
    o.say(`${seat} started in its tab.`);
    const c = firstRole(t, 'critic');
    if (s.role === 'planner' && c && !runs(t, c.name)) {
      one(c, split(t, o, pane, 'right', `${p.wtRoot}/integration`, '0.5'), `${c.name} did not start beside it: close its pane and run squad start-seat ${c.name}.`);
      o.say(`${c.name} started beside it.`);
    }
    return o.text;
  },
  catch: (e) => (e instanceof Die ? e : new Die({ message: String(e), code: 1 })),
});
