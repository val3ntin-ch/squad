// A hook's real work: read the team log, fold it to per-task state, take the lock, append one line.
import { readFileSync, appendFileSync } from 'node:fs';
import { openLock } from './lock.mjs';
const dir = process.argv[2];
const state = new Map();
for (const line of readFileSync(`${dir}/events.log`, 'utf8').split('\n')) {
  const f = line.split(' ');
  if (f.length > 2) state.set(f[1], f[2]);
}
openLock(dir).hold(() => appendFileSync(`${dir}/events.log`, `dev-a X-1 NOTE hook ${state.size}\n`));
