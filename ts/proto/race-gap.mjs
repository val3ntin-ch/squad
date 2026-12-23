// One racer: tries to dispatch T-1..T-n to its seat; prints lock waits (ms) one per line on stdout.
import { openLock, dispatch } from './lock.mjs';
const [dir, seat, n] = process.argv.slice(2);
import { existsSync } from 'node:fs';
const lock = openLock(dir);
while (!existsSync(`${dir}/go`)) await new Promise((r) => setTimeout(r, 5));
const waits = [];
const gap = Number(process.env.GAP || 0);
for (let k = 1; k <= Number(n); k++) { waits.push(lock.hold(() => dispatch(dir, `T-${k}`, seat)).waited.toFixed(2)); if (gap) await new Promise((r) => setTimeout(r, Math.random() * gap)); }
process.stdout.write(waits.join('\n') + '\n');
