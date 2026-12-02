// squad-ts: the commands of bin/squad as a typed program. The core decides; this shell reads files, runs git, prints.
import { Data, Effect } from 'effect';
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync, accessSync, constants } from 'node:fs';
import { parseLog } from './core/codec.ts';
import { parseConf } from './core/conf.ts';
import { check, taskState, type Team } from './core/project.ts';
import { diagram } from './core/table.ts';

class Die extends Data.TaggedError('Die')<{ readonly message: string; readonly code: number }> {}
const die = (message: string, code = 1) => Effect.fail(new Die({ message, code }));

const USAGE = 'usage: squad state <task> | squad state --check [log] | squad state --diagram | squad state --seats';

const findRepo = Effect.gen(function* () {
  const probe = spawnSync('git', ['rev-parse', '--git-dir'], { encoding: 'utf8' });
  if (probe.error) return yield* die('git is required but not installed. ');
  if (probe.status !== 0) return yield* die("not inside a git repository. Use 'squad new <dir>' to start a project.");
  const list = spawnSync('git', ['worktree', 'list', '--porcelain'], { encoding: 'utf8' }).stdout ?? '';
  const first = list.split('\n')[0] ?? '';
  const repo = first.startsWith('worktree ') ? first.slice('worktree '.length) : '';
  if (repo === '') return yield* die('could not find the repository root.');
  return `${repo}/.team`;
});

const isFile = (p: string): boolean => { try { return statSync(p).isFile(); } catch { return false; } };
const exists = (p: string): boolean => { try { statSync(p); return true; } catch { return false; } };
const readable = (p: string): boolean => { try { accessSync(p, constants.R_OK); return true; } catch { return false; } };

const loadConf = (teamDir: string) => Effect.gen(function* () {
  const conf = `${teamDir}/team.conf`;
  if (!isFile(conf)) return yield* die(`${conf} not found. Run 'squad init' first.`);
  const r = parseConf(readFileSync(conf, 'utf8'));
  if (!r.ok) return yield* die(r.message);
  return r.team;
});

const readLog = (path: string, code: number) =>
  Effect.try({ try: () => readFileSync(path, 'utf8'), catch: () => new Die({ message: `cannot read ${path}.`, code }) });

// squad state --seats: each seat's state as the watch last saw it, and for how long
function seatList(teamDir: string, team: Team, now: number): string {
  return team.seats.map(({ name }) => {
    let st = '', at = '';
    try {
      const first = readFileSync(`${teamDir}/seats/${name}.state`, 'utf8').split('\n')[0]!.replace(/^[ \t]+/, '');
      const m = /^([^ \t]*)[ \t]*(.*?)[ \t]*$/.exec(first)!;
      st = m[1]!; at = m[2]!;
    } catch { /* no state yet */ }
    let s: string;
    if (!/^[0-9]+$/.test(at)) { st = '-'; s = '-'; }
    else {
      const d = now - Number(at);
      s = d < 60 ? `${d} s` : d < 3600 ? `${Math.trunc(d / 60)} min` : `${Math.trunc(d / 3600)} h ${Math.trunc((d % 3600) / 60)} min`;
    }
    return `${name.padEnd(16)} ${st.padEnd(9)} ${s}\n`;
  }).join('');
}

const state = (args: readonly string[]) => Effect.gen(function* () {
  if (args.length < 1 || args.length > 2) return yield* die(USAGE);
  const teamDir = yield* findRepo;
  const team = yield* loadConf(teamDir);
  const [a, b] = args as [string, string | undefined];
  if (a === '--check') {
    const path = b && b !== '' ? b : `${teamDir}/events.log`;
    return check(parseLog(yield* readLog(path, 2)), team);
  }
  if (a === '--diagram') return diagram();
  if (a === '--seats') return seatList(teamDir, team, Math.floor(Date.now() / 1000));
  if (args.length !== 1) return yield* die(USAGE);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(a)) return yield* die(`task id '${a}' must be letters, digits, '.', '_' or '-' (for example T-001).`);
  const log = `${teamDir}/events.log`;
  if (!exists(log)) return taskState([], team, a); // no event yet: the task is new
  if (!isFile(log) || !readable(log)) return yield* die(`cannot read ${log}.`);
  return taskState(parseLog(yield* readLog(log, 1)), team, a);
});

const program = (argv: readonly string[]) => {
  const [cmd = 'help', ...rest] = argv;
  if (cmd === 'state') return state(rest);
  return die(`'${cmd}' is not in squad-ts yet; run it with squad.`);
};

process.exitCode = Effect.runSync(program(process.argv.slice(2)).pipe(Effect.match({
  onFailure: (e) => { process.stderr.write(`squad: ${e.message}\n`); return e.code; },
  onSuccess: (out) => { process.stdout.write(out); return 0; },
})));
