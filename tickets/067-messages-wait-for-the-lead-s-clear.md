# 067 · squad's own messages do not stop the clear of the lead
Status: In review (found in the trial of 27 Dec 2026)
Size: S

## Goal
A lead that is asked for its handoff is cleared at the next look of the watch.

## Now
With `lead_clear_tokens` the watch asks the lead for `HANDOFF.md` and types `/clear` at its next look, up to a minute later. A message that arrives between the two
stops the clear, and squad asks again. Measured in one trial run of squad-ts: 5 questions from 241,000 tokens on, and the clear at 300,000, 11 minutes later. In
that time the lead made more than 50 calls with the old conversation. What came in between: "no task for 5 min", reports of seats, the notes of a restart.

## Scope
- In, both programs: for 3 minutes after the question squad's messages to the lead wait, as they already do while `/clear` is typed, and a kept line or an open
  notice does not stop the clear. They go to the new conversation, after its first line.
- After 3 minutes without a clear: as before. The messages go out, and the clear waits for a quiet moment.
- As before: a message of the owner stops the clear, and squad asks again.
- Out: the value of `lead_clear_tokens`.

## Done when
- [x] `ts/test/lead-clear.diff.test.ts`: a kept line and a notice that come after the question wait and do not stop the clear; 4 minutes after the question they go
      out. Both programs do the same, and the tests fail without the change.
- [x] The same with bash 3.2.
- [ ] The next trial with real agents: one question for each clear.
- [ ] The smoke test and the tests of `ts/` pass in CI.
