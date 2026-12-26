// squad's small files: written beside their place, then moved there, so a reader never sees half a file (bash: put)
import { renameSync, rmSync, writeFileSync } from 'node:fs';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
export function putFile(f: string, text: string): void {
  const i = f.lastIndexOf('/') + 1, tmp = `${f.slice(0, i)}.tmp.${process.pid}.${f.slice(i)}`;
  rmSync(B(tmp), { force: true });
  try {
    writeFileSync(B(tmp), B(text), { flag: 'wx' }); // a seat can write the folder: a link that it put there is not followed
    renameSync(B(tmp), B(f));
  } catch (e) { try { rmSync(B(tmp), { force: true }); } catch { /* the first error counts */ } throw e; }
}
