# Tasks

Only the lead edits this file. It holds the status table and nothing else: each task's brief is in `tasks/<ID>.md`.

Status is one of: `todo`, `dev`, `test`, `review-1` (`review-2`, …), `merged`, `blocked`, `stopped` (at the round limit: it waits for the owner).

| ID | Title | Owner | Status | Depends on |
|---|---|---|---|---|
| T-001 | <short title> | dev-a | todo | - |
| T-002 | <short title> | dev-b | todo | - |
| T-003 | <short title> | dev-a | todo | T-002 |
