// The hook with an Effect shell: pure fold in the core, file reads and the lock as typed effects.
import { Effect, Data } from 'effect';
import { readFileSync, appendFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

class LogUnreadable extends Data.TaggedError('LogUnreadable')<{ cause: unknown }> {}
class LockFailed extends Data.TaggedError('LockFailed')<{ cause: unknown }> {}

const fold = (text: string): Map<string, string> => {
  const state = new Map<string, string>();
  for (const line of text.split('\n')) {
    const f = line.split(' ');
    if (f.length > 2) state.set(f[1], f[2]);
  }
  return state;
};

const program = (dir: string) =>
  Effect.gen(function* () {
    const text = yield* Effect.try({ try: () => readFileSync(`${dir}/events.log`, 'utf8'), catch: (cause) => new LogUnreadable({ cause }) });
    const state = fold(text);
    yield* Effect.try({
      try: () => {
        const db = new DatabaseSync(`${dir}/.lock.db`, { timeout: 10000 });
        db.exec('BEGIN IMMEDIATE');
        try { appendFileSync(`${dir}/events.log`, `dev-a X-1 NOTE hook ${state.size}\n`); } finally { db.exec('COMMIT'); }
      },
      catch: (cause) => new LockFailed({ cause }),
    });
  });

Effect.runSync(program(process.argv[2]!));
