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

// mutex_dead: the claim when it is left over, else undefined; a claim older than maxAgeMs is left over too
function dead(p: string, maxAgeMs = Infinity): string | undefined {
  let c = '';
  try {
    if (statSync(B(p)).isDirectory()) {
      return Date.now() - statSync(B(p)).mtimeMs > 60_000 ? '.' : undefined;
    }
    c = readFileSync(B(p)).toString('latin1');
    if (Date.now() - statSync(B(p)).mtimeMs > maxAgeMs) return `${c}.`;
  } catch { return undefined; }
  const [pid = '', machine = '', boot = ''] = c.trim().split(/[ \t\n]+/);
  if (/^[0-9]+$/.test(pid) && boot !== '') {
    const [myMachine, myBoot] = machineId().split(' ') as [string, string];
    if (machine !== myMachine) return undefined;
    const otherBoot = boot !== '-' && myBoot !== '-' && boot !== myBoot;
    if (!otherBoot) {
      try { process.kill(Number(pid), 0); return undefined; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') return undefined; }
    }
  } else {
    try { if (Date.now() - statSync(B(p)).mtimeMs <= 60_000) return undefined; } catch { return undefined; }
  }
  return `${c}.`;
}

// Takes the mutex at <p>: '' when held, else bash's message for die. A .break is held for a moment: one older than a
// minute is from a cleaner that was killed, and is removed (bash waits for the owner to delete it: ticket 051).
export function mutex(p: string, tries0?: number, maxAgeMs?: number): string {
  const max = tries0 ?? (Number(process.env.SQUAD_MUTEX_TRIES ?? 600) || 600);
  const me = `${process.pid} ${machineId()} ${Math.floor(Math.random() * 32768)}${Math.floor(Math.random() * 32768)}\n`;
  for (let tries = 0; ; ) {
    if (create(p, me)) return '';
    const d = dead(p, maxAgeMs);
    if (d !== undefined && !create(`${p}.break`, '')) { try { if (Date.now() - statSync(B(`${p}.break`)).mtimeMs > 60_000) rmSync(B(`${p}.break`), { force: true }); } catch { /* gone */ } }
    else if (d !== undefined) {
      if (dead(p, maxAgeMs) === d) { try { rmdirSync(B(p)); } catch { try { rmSync(B(p), { force: true }); } catch { /* as bash: || true */ } } }
      try { rmSync(B(`${p}.break`), { force: true }); } catch { /* gone */ }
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
