// render_team_files: the protocol, the task template and the role files of this team, from squad's templates, with the
// team's values and squad-ts's own path in every command an agent runs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { ownerFilter, renderPairs, subst } from '../core/render.ts';
import type { Team } from './seat.ts';
import { selfPath, squadHome } from './self.ts';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');

// render <template> <dest>: returns a template error, or ''
export function render(t: Team, self: readonly string[], template: string, dest: string): string {
  const text = readFileSync(B(template)).toString('latin1');
  const r = ownerFilter(subst(text, renderPairs(t.conf, t.teamDir, selfPath(self))), t.conf.settings.get('owner') || 'all', t.conf.settings.get('test_once') || 'off');
  writeFileSync(B(dest), B(r.out));
  return r.error ?? '';
}

export function renderTeamFiles(t: Team, self: readonly string[]): string {
  const tpl = `${squadHome()}/templates`;
  mkdirSync(B(`${t.teamDir}/roles`), { recursive: true }); mkdirSync(B(`${t.teamDir}/tasks`), { recursive: true });
  let err = render(t, self, `${tpl}/PROTOCOL.md`, `${t.teamDir}/PROTOCOL.md`);
  err ||= render(t, self, `${tpl}/TASK.md`, `${t.teamDir}/tasks/_TEMPLATE.md`);
  for (const f of readdirSync(B(`${tpl}/roles`), { encoding: 'buffer' }).map((b) => b.toString('latin1')).filter((n) => n.endsWith('.md') && !n.startsWith('.')).sort()) err ||= render(t, self, `${tpl}/roles/${f}`, `${t.teamDir}/roles/${f}`);
  return err;
}
