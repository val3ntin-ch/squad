// bash's mutex (src/base.sh): a short critical section that bash's own commands also take (the candidate lock), so its
// form is bash's: a file made in one step that names its owner, "<process> <machine> <boot> <a number>". A left-over
// claim (its process is gone, or it is from before a restart) is removed under <path>.break, only when it is still the
// claim that was read. Bounded, about 2 min.
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, rmdirSync, rmSync, statSync, writeSync } from 'node:fs';

const B = (s: string): Buffer => Buffer.from(s, 'latin1');
const sleepMs = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

let MACHINE = '';
export function machineId(): string {
  if (MACHINE === '') {
    const sh = (c: string): string => (spawnSync('sh', ['-c', c], { encoding: 'latin1' }).stdout ?? '').trim();
    const m = sh("cat /etc/machine-id 2>/dev/null || ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | awk -F'\"' '/IOPlatformUUID/ { print $4 }'");
    const b = sh('cat /proc/sys/kernel/random/boot_id 2>/dev/null || sysctl -n kern.bootsessionuuid 2>/dev/null');
    MACHINE = `${m === '' ? sh('uname -n') : m} ${b === '' ? '-' : b}`;
  }
  return MACHINE;
}

const create = (p: string, text: string): boolean => {
  try { const fd = openSync(B(p), 'wx'); try { writeSync(fd, B(text)); } finally { closeSync(fd); } return true; } catch { return false; }
};

// seconds since a process started (ps's etime, [[dd-]hh:]mm:ss), or undefined
function runSeconds(pid: string): number | undefined {
  const m = /^\s*(?:([0-9]+)-)?(?:([0-9]+):)?([0-9]+):([0-9]+)\s*$/.exec(spawnSync('ps', ['-o', 'etime=', '-p', pid], { encoding: 'latin1' }).stdout ?? '');
  return m ? ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4]) : undefined;
}

// a live process started after <made>: it has the number of a lock's owner that is gone
export function startedAfter(pid: string, made: number): boolean {
  const now = Date.now(), run = runSeconds(pid); // the clock first: a pause after ps keeps the owner, never frees it
  return run !== undefined && now - run * 1000 > made + 2000;
}

// mutex_dead: the claim when it is left over, else undefined. reuse: a live process that started after the claim was
// made is another one with the owner's number (squad-ts's own locks; bash's mutex has no such check)
function dead(p: string, reuse = false): string | undefined {
  let c = '';
  try {
    if (statSync(B(p)).isDirectory()) {
      return Date.now() - statSync(B(p)).mtimeMs > 60_000 ? '.' : undefined;
    }
    c = readFileSync(B(p)).toString('latin1');
  } catch { return undefined; }
  const [pid = '', machine = '', boot = ''] = c.trim().split(/[ \t\n]+/);
  if (/^[0-9]+$/.test(pid) && boot !== '') {
    const [myMachine, myBoot] = machineId().split(' ') as [string, string];
    if (machine !== myMachine) return undefined;
    const otherBoot = boot !== '-' && myBoot !== '-' && boot !== myBoot;
    if (!otherBoot) {
      let alive = true;
      try { process.kill(Number(pid), 0); } catch (e) { alive = (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
      if (alive) {
        if (!reuse) return undefined;
        let made = 0; try { made = statSync(B(p)).mtimeMs; } catch { return undefined; }
        if (!startedAfter(pid, made)) return undefined; // it ran before the claim: the owner
      }
    }
  } else {
    try { if (Date.now() - statSync(B(p)).mtimeMs <= 60_000) return undefined; } catch { return undefined; }
  }
  return `${c}.`;
}

// the text of a claim, or undefined
export const claimOf = (p: string): string | undefined => { try { return readFileSync(B(p)).toString('latin1'); } catch { return undefined; } };

// Takes the mutex at <p>: '' when held, else bash's message for die. A .break names its cleaner: it is removed when that
// cleaner's process is gone (a live one keeps it, also when paused; bash waits for the owner to delete it: ticket 051);
// a cleaner whose .break is no longer its own removes nothing.
export function mutex(p: string, tries0?: number, reuse = false): string {
  const max = tries0 ?? (Number(process.env.SQUAD_MUTEX_TRIES ?? 600) || 600);
  const me = `${process.pid} ${machineId()} ${Math.floor(Math.random() * 32768)}${Math.floor(Math.random() * 32768)}\n`;
  for (let tries = 0; ; ) {
    if (create(p, me)) return '';
    const d = dead(p, reuse);
    if (d !== undefined && !create(`${p}.break`, me)) {
      const b = dead(`${p}.break`, reuse); // its cleaner is gone; removed only while it is still that cleaner's
      if (b !== undefined && `${claimOf(`${p}.break`)}.` === b) { try { rmSync(B(`${p}.break`), { force: true }); } catch { /* gone */ } }
    }
    else if (d !== undefined) {
      const mine = (): boolean => claimOf(`${p}.break`) === me;
      if (dead(p, reuse) === d && mine()) { try { rmdirSync(B(p)); } catch { try { rmSync(B(p), { force: true }); } catch { /* as bash: || true */ } } }
      if (mine()) { try { rmSync(B(`${p}.break`), { force: true }); } catch { /* gone */ } }
    }
    tries++;
    if (tries >= max) {
      let why: string;
      try { statSync(B(`${p}.break`)); why = `a removal of it stopped halfway: delete ${p}.break`; } catch {
        try { why = `held by process ${readFileSync(B(p)).toString('latin1').split(/[ \t\n]+/)[0]}; if that process is gone, delete ${p}`; } catch { why = 'is its folder writable?'; }
      }
      return `cannot create the lock ${p} (${why}).`;
    }
    sleepMs(200);
  }
}
