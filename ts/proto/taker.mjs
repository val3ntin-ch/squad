// Takes the lock once and prints the wait in ms.
import { openLock } from './lock.mjs';
process.stdout.write(openLock(process.argv[2]).hold(() => 0).waited.toFixed(1) + '\n');
