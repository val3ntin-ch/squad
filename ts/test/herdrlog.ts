// The herdr calls as both programs are compared: without the socket, and with `squad` where squad-ts names itself by its
// full path in its own text for a seat (bash writes a bare `squad`; src/shell/self.ts, sq).
import { join } from 'node:path';

const PROG = `${process.execPath} ${join(import.meta.dirname, '../dist/squad-ts.mjs')} `;
export const asBash = (s: string): string => s.replaceAll(PROG, 'squad ');
export const herdrLog = (log: string): string =>
  log.replace(/^herdr agent prompt [\s\S]*? sock=/gm, (m) => asBash(m)).replace(/ sock=\S*/g, '');
