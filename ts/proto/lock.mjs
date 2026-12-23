// Prototype: a team lock as a SQLite write transaction (fcntl lock, freed by the kernel when the process dies).
import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, readFileSync, existsSync } from 'node:fs';

export function openLock(dir) {
  const db = new DatabaseSync(`${dir}/.lock.db`, { timeout: 10000 });
  return {
    // Runs fn while this process holds the team lock; returns fn's result and the wait in ms.
    hold(fn) {
      const t0 = performance.now();
      db.exec('BEGIN IMMEDIATE');
      const waited = performance.now() - t0;
      try { return { value: fn(), waited }; } finally { db.exec('COMMIT'); }
    },
  };
}

// One dispatch decision: read the log, refuse when the task is held, else append DISPATCH.
export function dispatch(dir, task, seat) {
  const log = `${dir}/events.log`;
  const text = existsSync(log) ? readFileSync(log, 'utf8') : '';
  if (text.includes(` ${task} DISPATCH `)) return false;
  appendFileSync(log, `${seat} ${task} DISPATCH pid=${process.pid}\n`);
  return true;
}
