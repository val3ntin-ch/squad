# 031 · A withdrawn task is not dispatched; squad does not type into a draft; a lock has an owner; a seat loads only the MCP servers it needs
Status: Approved (val3ntin-ch, 23 Nov 2026: "ok all, only defer the sandbox one")
Size: M (≤ 1 day)

## Goal
Remove three defects seen on a live team and in the reviews of ticket 030 (val3ntin-ch, 22 Nov 2026: "do all
of them"):
- The lead withdrew batch 85, and squad still sent its queued dispatch to the tester (21 Nov).
- Squad typed a line into the lead's input while the lead held text it had not sent; the two
  texts became one message.
- A short lock older than 1 minute is taken as abandoned. This can remove a lock that is in
  use (`squad candidate` and `squad merge` hold theirs for more than a minute), and two
  waiters can both remove a stale lock and both go on (review of ticket 030, known limit d).
- Every seat of a live team loads 13 MCP servers; their tool names and instructions are about 20,000
  tokens of the 80,600 that every call of every seat re-reads (measured 20 to 22 Nov: about
  400 M tokens, 8 % of the team). Only the devs use one server (Playwright, 267 calls; all
  other seats 0). `seat_mcp` knows only "all" or "none" (val3ntin-ch, 22 Nov: "do we need it? if yes
  add it").

## Scope
- In: the dispatch queue (`squad dispatch`, `squad withdraw` or the command that withdraws,
  the queue tick in `squad watch`); the sends to the lead (`tell_lead`, `lead_lines_tick`,
  `notices_tick`); `mutex()` and the places that release a short lock; the `seat_mcp`
  setting and the start options of a Claude seat; the smoke tests; README.
- Out: the heavy test lock (it has an owner already); what a dev or the lead does after a
  withdrawal; any change to review, test or merge rules; the heavy lock's identity per
  repository; a trial script with real agents per release.

## Done when
- [ ] After a task or a candidate is withdrawn, its queued dispatch is removed: no later tick
      sends it, and an event line says so.
- [ ] While the lead's input line holds text that was not sent, squad types nothing into the
      lead's pane; the line waits and is sent, once, when the input is empty again. A waiting
      line older than 10 minutes tells val3ntin-ch with one herdr notification.
- [ ] A short lock records its owner (the process id and the host). A waiter removes the lock
      only when that owner is no longer alive; a lock whose owner is alive is never removed,
      also after more than 1 minute. A lock folder of an older squad (no owner) keeps the
      1-minute rule.
- [ ] Two waiters that find the same abandoned lock at the same moment: exactly one takes it.
- [ ] `seat_mcp only <server>[,<server>…] <seat> [<seat>…]` starts those Claude seats with
      only the named MCP servers, taken from the user's configuration by name (verified on
      the real Claude Code CLI: the seat lists those servers and no other); a name that is
      not configured is refused at load. `none` and `inherit` work as before. Each seat's
      instruction file names the MCP servers that seat has (or "none"), so the seat knows
      what it can use (val3ntin-ch, 22 Nov 2026: "they must be aware of what they have").
- [ ] `test/smoke.sh` passes in CI (Ubuntu, macOS with bash 5 and bash 3.2), with a test for
      each item above that fails before the change.

## Plan
- Find where a withdrawal is recorded and where the queue keeps a dispatch; remove the queue
  entry in the same step, under the queue's lock.
- "Holds a draft": read the lead's visible screen the way `has_menu` and the free-prompt
  check do (the input line between the two rules is not empty); reuse the kept-line path of
  `tell_lead` so the line is delivered later, once.
- `mutex()`: write `pid host` into the lock file at the claim; the stale rule reads it and
  tests the process (`kill -0`) on the same host; removal of an abandoned lock goes through
  an atomic rename so only one waiter wins.
- `seat_mcp only`: write a per-seat MCP file with the named servers' entries and pass it with
  `--strict-mcp-config --mcp-config <file>` (the documented way to give a short list). The
  file is made by a tool that copies the entries; squad never prints them. First find out on
  the real CLI whether a server that comes from a plugin (Playwright does) can be named this
  way; if it cannot, say so and stop that item before building a guess.
- Tests with the stand-in herdr of `test/smoke.sh`; a real check on the throwaway team for
  the draft case (a real Claude Code input line).

## Tests
One smoke test per "Done when" item, each failing before the change; one real trial for the
draft case.

## Assumptions & open questions
- "Text that was not sent" is read from the screen; a hook cannot see it (measured on Claude
  Code 2.1.323: no hook fires while the user types).
- The 10-minute notification to val3ntin-ch is a proposal. Open decision for val3ntin-ch: 10 minutes, another
  value, or no notification.
- Ticket 021 (coloured review and observer strips, approved on 18 Nov) is built in the same
  pull request, by its own ticket.
