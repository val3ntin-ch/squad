# Short commands over one log, with a transaction

squad stays a set of short commands over one append-only log; there is no server. Each command that moves a task takes a lock, reads the log again, decides, appends, and frees the lock; a call to the outside (a seat, git) is announced in the log before it and confirmed after it. We chose this because most measured defects were wrong readings of a seat, wrong rules, and two things at once, and because it can start in the bash program before the TypeScript one exists.

## Considered Options

- One supervisor process that the commands and the hooks talk to: it removes races by construction, but adds "the supervisor is down or old" and is a server.
- A durable workflow per task on SQLite: timers and retries come with the library, but the log is no longer the truth and the parts are marked unstable.

## Consequences

- It does not fix a misread screen, and it does not stop an agent that writes a line in the log by hand.
- One lock and one log live on one machine. A second machine may run tests; it may not hold the log.
- It is the target. Ticket 050 builds it in parts: dispatch in 050b (bash). The merge with its intent is in `squad-ts` only (ticket 048c); bash's `squad merge` logs after the branch has moved.
