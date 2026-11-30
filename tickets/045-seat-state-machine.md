# 045 · The seat state machine: one answer to "may squad type into this seat now?"
Status: Approved (val3ntin-ch, 27 Nov 2026: "add best solution for our squad based on the
findings ... begin")
Size: M (≤ 1 day)

## Goal
Every place that types into a seat builds its own check (`has_menu`, `input_line`,
`pane_ready`, limit and dialog checks); "never type into a dialog" was fixed site by site in
7 commits since 25 Oct. After this ticket one module holds the seat states (starting, ready,
busy, dialog, limit, stopped) and their transitions, and every sender asks it once.

## Scope
- In: a seat transition table in the same form as 039's; one `seat_may_type <seat>` answer
  used by dispatch, notices, clear and restart; `SEAT_*` events written through it;
  smoke tests.
- Out (not in this ticket): squad's own herdr interface (architecture candidate 4, later);
  the screen rules per agent kind (candidate 3).

## Done when
- [ ] Every function that sends keys to a seat calls `seat_may_type` (a grep check in CI).
- [ ] A seat on a dialog, a permission prompt, a limit screen or a menu gets no keys; the
      sender queues or logs `DISPATCH_WAIT` with the seat state in the message.
- [ ] `squad state --seats` prints each seat's state and how long it has been in it.
- [ ] `test/smoke.sh` passes in CI, with one test per state that fails before the change.

## Plan
- Starts after 039b, reusing its table reader.

## Tests
Smoke tests with the stand-in herdr screens for each state.

## Chosen (technical)
- `limit` holds a seat only for Claude Code's own line at the start of a line of the screen
  ("You've hit your … limit", then `·` or "resets"; "fast limit" is none), and it ends by itself:
  at the clock time of the resets text when that is 5 hours ahead at most (the length of a usage
  window; a later one had passed before the first look), else 60 minutes after the first sighting
  (also for a date or no readable time). Without that end, a seat whose
  screen keeps the old words would get no message and no dispatch after its reset.
- The owner's alert (watchdog) keeps its looser words: a Codex limit has no "resets" text, and an
  alert too many costs less than one that does not come.
- A seat that `limit_fallback` switched is not at its limit, whatever words stay on its screen.
- A message to a `stopped` seat is tried as before: herdr refuses a name that it does not list.
- A held dispatch always has a queue, so there is no `DISPATCH_WAIT` event; the state is at the
  end of the `DISPATCH_QUEUED` line.

## Assumptions & open questions
- None.
