// The herdr calls as both programs are compared: without the socket, and with `squad` where squad-ts names itself by its
// full path in a text typed to a seat (bash types a bare `squad`; src/core/render.ts, ownCommands).
import { join } from 'node:path';

const PROG = `${process.execPath} ${join(import.meta.dirname, '../dist/squad-ts.mjs')} `;
export const herdrLog = (log: string): string =>
  log.replace(/^herdr agent prompt [\s\S]*? sock=/gm, (m) => m.replaceAll(PROG, 'squad ')).replace(/ sock=\S*/g, '');
