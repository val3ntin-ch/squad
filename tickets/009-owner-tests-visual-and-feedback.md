# 009 · The owner tests the visual items and gives feedback
Status: Done — merged (PR 11, 13 Nov 2026). Approved (the owner, 13 Nov 2026)
Size: S

## Goal
the owner's role in a squad team is to test what can be seen and give feedback (the owner, 13 Nov 2026). The lead
decides everything the eye cannot see, from sources, and never waits for the owner. the owner gets one clear list
of what to test, and one command to give feedback that the team turns into work.

## Scope
- In: team.conf `owner visual` (default for the shipped presets; `owner all` keeps the old rule);
  lead role text for both modes; a "To test" list in the report (the visual decisions that wait,
  each with the place to look); `squad feedback "<text>"`; README.
- Out: changing project A's or project B's running teams by hand (they get it at their next `squad up`
  through update-conf); a feedback form in the HTML page.

## Done when
- [x] With `owner visual`, the rendered lead role says: decisions the eye cannot see are the lead's
      and final once sourced; only a visible difference is "To test by the owner", with where to see it
      (story, page or screen) and its expected value; with `owner all` the v2 text stays.
- [x] A decision block may carry `- See: <story id, URL or screen>`; the report's "To test" list
      (HTML tab and live view) shows each decision with status `to test by the owner` and its See line.
- [x] `squad feedback "<text>"` (or `squad feedback --file <path>`) appends a dated entry to
      `.team/FEEDBACK.md`, logs `FEEDBACK` in events.log and tells the lead in one line; the lead
      role turns each entry into a brief or a decision, and marks the entry done with the task id.
- [x] `squad update-conf` adds `owner visual` to older teams; the shipped presets have it.
- [x] `bash test/smoke.sh` and `shellcheck` pass under bash 5 and 3.2.

## Plan
- `bin/squad`: `owner` in load_conf and render (`$OWNER_MODE` sections), `cmd_feedback`,
  report "To test" (decisions_tsv + the See field), `DECISION_FIELDS` unchanged (See optional).
- `templates/roles/lead.md` ("Who decides" in two variants), `templates/FEEDBACK.md`, presets, README.

## Tests
- smoke: rendered lead role per mode; report lists a `to test by the owner` decision with its See line and
  not a final one; `squad feedback` writes the file, the event and the lead line; update-conf adds
  `owner visual`.

## Assumptions & open questions
1. "Visual" means anything the eye can see in the product: the look, layout, motion, copy on screen.
2. GLOBAL.md's "all decisions belong to the owner" still holds outside squad teams (architecture, product,
   privacy, legal decisions in the owner's own sessions).

## Evidence (13 Nov 2026)
`bash test/smoke.sh`: 299 passed under bash 5 and /bin/bash 3.2.57; `shellcheck -S warning`: clean.
Smoke: 'with owner visual the lead decides what the eye cannot see', 'with owner all the v2 text stays', 'the To test tab lists the visual decision with where to look, not the final one', 'the live view lists what to test', 'a decision to test without a See line is refused', 'squad feedback saves, logs and tells the lead', 'squad feedback --file takes a longer note as F-2', 'the report shows the open feedback', 'update-conf gives an older team owner visual'.
