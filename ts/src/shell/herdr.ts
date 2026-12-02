// herdr, bound to the team's session (bash's herdr_team): every call squad makes to the terminal runtime.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export interface Herdr { readonly ok: boolean; readonly out: string }

export function herdr(teamDir: string, args: readonly string[]): Herdr {
  let sock = '';
  try { sock = readFileSync(Buffer.from(`${teamDir}/herdr.sock`, 'latin1')).toString('latin1').replace(/\n+$/, ''); } catch { /* none: herdr's own */ }
  const env = sock === '' ? process.env : { ...process.env, HERDR_SOCKET_PATH: sock };
  const r = spawnSync('herdr', [...args], { encoding: 'latin1', env, stdio: ['ignore', 'pipe', 'pipe'] });
  return { ok: r.status === 0, out: r.stdout ?? '' };
}

// $(herdr_team agent list 2>/dev/null || echo '{"result":{"agents":[]}}')
export const agentList = (teamDir: string, otherwise = '{"result":{"agents":[]}}'): string => {
  const r = herdr(teamDir, ['agent', 'list']);
  return r.ok ? r.out.replace(/\n+$/, '') : otherwise;
};
// pane_text: its whole visible screen, '' when herdr does not answer
export const paneText = (teamDir: string, seat: string): string =>
  herdr(teamDir, ['agent', 'read', seat, '--source', 'visible']).out.replace(/\n+$/, '');
