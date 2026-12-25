// The help of bin/squad (its usage()), word for word: printed by 'help', '-h', '--help', a command's -h or --help, and
// (on stderr) before an unknown command's error.
export const VERSION = '0.9.2';

export const helpText = (userConf: string): string => `squad ${VERSION} - a team of coding agents on your repository, inside herdr

Usage:
  squad new <dir> [--preset NAME]   create a new project with git and a team
  squad init [--preset NAME]        add a team to the current repository
  squad up [--fresh [seat...]]      start or resume the team in this repository's own herdr session
                                    (from any terminal; --fresh: new conversations, no resume;
                                    --fresh <seat>...: only those seats start fresh)
  squad brief                       start the lead again (and brief seats that need it)
  squad status                      show seats, agent states and the task table
  squad down                        stop the team (close its herdr workspace)
  squad clean                       remove the team's worktrees (clean ones only)
  squad config [--preset NAME]      create or show your personal default team
  squad update-conf                 add the settings and seats a new squad version needs to
                                    .team/team.conf (squad up and init do it; 'upgrade off' stops it)
  squad upgrade [<tag>]             run another release (the newest, or the named one: also the way back);
                                    in a repository with a team, its role files are written again
  squad version                     the release that runs
  squad doctor                      check that everything needed is installed
  squad presets                     list the built-in team presets
  squad permissions                 once per machine: Claude's usage status line, Codex's rules for squad's commands
  squad herdr <args>                herdr, bound to this team's session (used by agents)
  squad watch [--observe]           live board: usage, tasks, seats and their trouble (team tab);
                                    --observe also starts the observer's passes (observer tab)
  squad report [--live|--open]      the report page: decisions, observer, timeline, QA, cost
                                    (.team/report.html; --live is the report tab)
  squad usage                       one line of plan usage
  squad tokens                      tokens and model calls per seat and per task, from the agents' session files
  squad statusline                  Claude Code status line: shows and records Claude's usage
  squad done <seat> <task> <status> a worker tells the lead it finished (used by agents)
                                    (the tester, for a failed candidate: FAIL --task <ID> names the task that failed)
  squad git <args>                  git writes for agents (switch/add/commit/merge...; push only the integration branch; no force/delete)
  squad heavy <seat> [task] [--limit min] [--batch file] -- cmd   run a heavy command: one at a time,
                                    first a run that has waited 15 minutes, then the tester's, then first come first served (agents); --batch: a candidate's commands under one lock
  squad dispatch <seat> <task>      clear a seat, give it the task, confirm it started (the lead)
  squad queue <seat> [first <task>] the dispatches that wait for a seat; move one to the front (the lead)
  squad candidate CANDIDATE-<n> <task...>  build a candidate from the lead's approved task commits (the lead)
  squad candidate CANDIDATE-<m> --from CANDIDATE-<n> --without <task>   the tasks of a failed candidate without
                                    the task that failed, as the next candidate (the lead)
  squad merge CANDIDATE-<n>         the tested candidate becomes the integration branch, exactly (the lead)
  squad nightly                     the newest scheduled run of the full suite on GitHub (nightly_workflow in team.conf)
  squad notify "<where>" "<rule>"   tell the seats at work that a rule changed (the lead)
  squad consult "<question>" [f..]  an independent GPT brainstorm from official sources (the lead)
  squad plan "<goal>" [--feature]   the planner researches and proves the plan before any work
  squad timed <seconds> -- <cmd>    run a command and stop it after the seconds (a viewer or screenshot script)
  squad plan --check|--critique|--approve [F-n]   check it, let GPT critique it, approve it (the owner only)
  squad decisions [--check]         list the decisions; --check: every field filled
  squad metrics [--by release]      numbers per period from the event log (--since, --periods, --compare, --csv)
  squad defect <task> "<what>"      a defect found after the task was merged
  squad state <task>                where a task is, read from the event log; --check [log]: the events the table
                                    does not allow; --diagram: the table as a Mermaid diagram;
                                    --seats: each seat's state and for how long
  squad feedback "<text>"           your feedback after testing what can be seen: saved, logged, sent to the lead
  squad wait-owner "<what>"|--done  the team waits for you: you are told now and reminded; --done ends the wait (the lead)
  squad seen <task>                 a task's pending notices need no action: they are not sent again (the lead)

A team is defined in .team/team.conf. 'squad init' copies your personal
default (${userConf}) if it exists, otherwise the
'default' preset. Edit the file to change seats, agents or models.
`;
