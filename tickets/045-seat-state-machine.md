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
- [x] Every function that sends keys to a seat calls `seat_may_type` (a grep check in CI).
- [ ] A seat on a dialog, a permission prompt, a limit screen or a menu gets no keys; the
      sender queues or logs `DISPATCH_WAIT` with the seat state in the message.
- [x] `squad state --seats` prints each seat's state and how long it has been in it.
- [ ] `test/smoke.sh` passes in CI, with one test per state that fails before the change.

## Plan
- Starts after 039b, reusing its table reader.

## Tests
Smoke tests with the stand-in herdr screens for each state.

## Chosen (technical)
- `limit` has one positive sign: the seat's own `StopFailure` hook with `rate_limit`
  and a text that names the usage limit and its reset (a busy service has the same error)
  (`seats/<seat>.limit`: the time and the resets text). Words on a screen make no limit: they
  held the wrong seat (a quote, another seat's output) and the wrong day (the same reset text).
- It ends at the clock time of the resets text when that is 5 hours ahead at most (the length of
  a usage window), else after 60 minutes; and at once at the seat's next prompt, turn end or
  session start, when herdr shows it at work (not in the first 10 seconds: herdr can still show
  the turn that just ended), when squad starts it again, or when `limit_fallback` switches it.
- Not covered: a seat with no hooks (Codex, OpenCode, a Claude seat without its squad settings)
  is never `limit` for typing, as before this ticket. The owner's alert and `limit_fallback`
  keep the watchdog's words, so these seats still raise the alert.
- A message to a `stopped` seat is tried as before: herdr refuses a name that it does not list.
- A held dispatch always has a queue, so there is no `DISPATCH_WAIT` event; the state is at the
  end of the `DISPATCH_QUEUED` line.

## Assumptions & open questions
- **Open decision for val3ntin-ch:** "a limit screen gets no keys" covers Claude seats with squad's
  hooks; a Codex or OpenCode seat at its limit is typed into, as before. (a, recommended) accepted:
  these agents report no limit, and the screen guess held the wrong seats; (b) a hold on their screen's
  words too, for 60 minutes.
