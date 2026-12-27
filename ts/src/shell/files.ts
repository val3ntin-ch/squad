// squad's small files: written beside their place, then moved there, so a reader never sees half a file (bash: put)
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
export function putFile(f: string, text: string): void {
  const i = f.lastIndexOf('/') + 1, tmp = `${f.slice(0, i)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`; // a name that nobody knows before
  try {
    writeFileSync(B(tmp), B(text), { flag: 'wx' }); // a seat can write the folder: a link that it put there is not followed
    renameSync(B(tmp), B(f));
  } catch (e) { try { rmSync(B(tmp), { force: true }); } catch { /* the first error counts */ } throw e; }
}

export const isPlain = (f: string): boolean => { try { return lstatSync(B(f)).isFile(); } catch { return false; } }; // a link is none

// the text of a plain file, else '': one open that follows no link and does not wait on a pipe, so nothing can change between a look and the read
export function readPlain(f: string): string {
  let fd: number;
  try { fd = openSync(B(f), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW); } catch { return ''; }
  try { return fstatSync(fd).isFile() ? readFileSync(fd).toString('latin1') : ''; } finally { closeSync(fd); }
}
