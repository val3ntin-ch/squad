// Takes the lock, says "held", and waits to be killed inside the transaction.
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(`${process.argv[2]}/.lock.db`, { timeout: 10000 });
db.exec('BEGIN IMMEDIATE');
process.stdout.write('held\n');
setInterval(() => {}, 1e6);
