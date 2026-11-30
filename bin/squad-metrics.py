#!/usr/bin/env python3
"""squad metrics: numbers per period from a team's event log (ticket 037). Read only.

A task is an id that starts with T-. Only dated lines count. Definitions (those of the study of 23 Nov 2026):
- active hours: the gaps under 30 min between consecutive work events (any event that is not the observer's and not
  OBSERVE, IDLE, STALLED (now SEAT_STALLED), NOTIFY_NOT_SHOWN).
- merged: the first MERGE of a task by the lead. Review rounds: 1 + the lead's CHANGES before it; sent back: 2 or more.
- dispatch to merge: from the first DISPATCH to a dev, for the tasks first dispatched in the period and merged by now.
- batch: a CANDIDATE-<n>, from its build (before squad built them: the tester's first DISPATCH) to the tester's first
  PASS or FAIL. Withdrawn ones are left out. It counts in the period of its start.
- alarms: STALLED or SEAT_STALLED, HUNG, HEAVY_STALE, SEAT_BLOCKED and a dev's BLOCKED. Defect: a DEFECT line (squad
  defect) of a merged task. Still open: first dispatched in the period, not merged and not withdrawn by now.
- changed lines: non-merge commits whose subject names a task merged in the period (a proxy for size).
- lead's answer: from the first reviewer verdict to the lead's next verdict; a dev's DONE in between ends the wait uncounted.
- tokens: input + cache read + cache write + output of the seats' own session files, each model call once, by its time. The
  lead, observer, planner and Codex seats have only the sessions that squad recorded.
"""
import argparse, collections, csv, glob, json, os, random, re, subprocess, sys
from datetime import datetime

NOT_WORK = {'OBSERVE', 'IDLE', 'STALLED', 'SEAT_STALLED', 'NOTIFY_NOT_SHOWN'}   # SEAT_STALLED: the name of STALLED since 21 Nov 2026
FMT = '%Y-%m-%d %H:%M:%S'


def when(s):
    s = s.strip()
    for f in (FMT, '%Y-%m-%d %H:%M', '%Y-%m-%d'):
        try:
            return datetime.strptime(s, f)
        except ValueError:
            pass
    sys.exit(f"squad metrics: '{s}' is not a date (YYYY-MM-DD [HH:MM[:SS]]).")


def read_events(path):
    out = []
    try:
        lines = open(path, encoding='utf-8', errors='replace').read().split('\n')   # only a newline ends an event
    except OSError:
        sys.exit(f'squad metrics: no event log ({path}).')
    for n, l in enumerate(lines):
        p = l.split(' ', 5)
        if len(p) < 5 or not re.match(r'\d{4}-\d\d-\d\d$', p[0]):
            continue
        try:
            t = datetime.strptime(p[0] + ' ' + p[1], FMT)
        except ValueError:
            continue
        out.append((t, p[2], p[3], p[4], p[5] if len(p) > 5 else '', n))
    return sorted(out, key=lambda e: (e[0], e[5]))


def quantile(x, f):
    if not x:
        return None
    x = sorted(x)
    k = (len(x) - 1) * f
    i = int(k)
    return x[i] + (x[min(i + 1, len(x) - 1)] - x[i]) * (k - i)


def p_value(x, y, n=20000):
    """Two-sided permutation test of the difference of medians; a fixed seed, so a run repeats."""
    rnd, z = random.Random(1), x + y
    seen = abs(quantile(x, .5) - quantile(y, .5))
    hit = 0
    for _ in range(n):
        rnd.shuffle(z)
        hit += abs(quantile(z[:len(x)], .5) - quantile(z[len(x):], .5)) >= seen - 1e-9
    return (hit + 1) / (n + 1)


class Log:
    def __init__(self, ev, roles):
        self.ev = ev
        self.work = [e[0] for e in ev if roles.get(e[1]) != 'observer' and e[3] not in NOT_WORK]
        self.first, self.merged, self.withdrawn = {}, {}, set()
        self.changes, self.fails, self.defects, self.alarms = collections.Counter(), [], [], []
        self.batch = {}
        self.approve, self.approve_merge = {}, []
        self.review, self.answer = {}, []
        for t, s, k, e, rest, _ in ev:
            role = roles.get(s)
            if e in ('STALLED', 'SEAT_STALLED', 'HUNG', 'HEAVY_STALE', 'SEAT_BLOCKED') or (e == 'BLOCKED' and role == 'dev'):
                self.alarms.append(t)
            if k.startswith('CANDIDATE-'):
                b = self.batch.setdefault(k, {'start': None, 'end': None, 'result': None, 'withdrawn': False})
                if e == 'CANDIDATE' or (e == 'DISPATCH' and role == 'tester' and not b['start']):
                    b['start'] = t
                elif e in ('PASS', 'FAIL') and role == 'tester' and not b['result'] and b['start']:
                    b['result'], b['end'] = e, t
                elif e == 'WITHDRAWN':
                    b['withdrawn'] = True
            if not k.startswith('T-'):
                continue
            if e == 'DEFECT' and k in self.merged:
                self.defects.append(t)
            if e == 'WITHDRAWN':
                self.withdrawn.add(k)
            elif e == 'DISPATCH' and role == 'dev':
                self.withdrawn.discard(k)
            if e == 'FAIL' and role == 'tester':
                self.fails.append(t)
            if e == 'DISPATCH' and role == 'dev':
                self.first.setdefault(k, t)
            if k in self.merged:
                continue
            if role == 'reviewer' and e in ('APPROVE', 'CHANGES'):
                self.review.setdefault(k, t)
            if role == 'dev' and e == 'DONE':
                self.review.pop(k, None)
            if role == 'lead' and e in ('APPROVE', 'CHANGES') and k in self.review:
                x = self.review.pop(k)
                self.answer.append((x, (t - x).total_seconds()))
            if role == 'lead' and e == 'CHANGES':
                self.changes[k] += 1
            if role == 'lead' and e in ('APPROVE', 'CHANGES'):
                self.approve[k] = t if e == 'APPROVE' else None
            if role == 'lead' and e == 'MERGE':
                self.merged[k] = t
                if self.approve.get(k):
                    self.approve_merge.append((self.approve[k], (t - self.approve[k]).total_seconds()))


def measure(log, a, b, lines, tokens, seats):
    """-> (rows [(metric, text)], samples {name: [seconds or counts]})"""
    inside = lambda t: t is not None and a <= t < b
    ts = [t for t in log.work if inside(t)]
    hours = sum(g for g in ((y - x).total_seconds() for x, y in zip(ts, ts[1:])) if g < 1800) / 3600
    merged = [k for k, t in log.merged.items() if inside(t)]
    nm = len(merged)
    cohort = [k for k, t in log.first.items() if inside(t)]
    d2m = [(log.merged[k] - log.first[k]).total_seconds() for k in cohort if k in log.merged]
    rounds = [1 + log.changes[k] for k in merged]
    res = [x for x in log.batch.values() if inside(x['start']) and x['result'] and not x['withdrawn']]
    passed = [(x['end'] - x['start']).total_seconds() for x in res if x['result'] == 'PASS']
    am = [s for t, s in log.approve_merge if inside(t)]
    la = [s for t, s in log.answer if inside(t)]
    num = lambda v, d=2: '-' if v is None else f'{v:.{d}f}'
    per = lambda v, n: num(v / n) if n else '-'
    div = lambda v, d: None if v is None else v / d
    changed = sum(lines.get(k, 0) for k in merged)
    calls = [(v, s) for t, v, s in tokens if inside(t)] if tokens is not None else []
    tok = sum(v for v, _ in calls) if calls else None   # no call measured is not 0
    rows = [
        ('active_hours', num(hours)), ('tasks_merged', str(nm)), ('merged_per_active_hour', per(nm, hours)),
        ('changed_lines_per_active_hour', f'{changed / hours:.0f}' if hours else '-'),
        ('dispatch_to_merge_median_h', num(div(quantile(d2m, .5), 3600))), ('dispatch_to_merge_p90_h', num(div(quantile(d2m, .9), 3600))),
        ('dispatch_to_merge_n', str(len(d2m))), ('dispatch_to_merge_still_open', str(sum(k not in log.merged and k not in log.withdrawn for k in cohort))),
        ('review_rounds_median', num(quantile(rounds, .5))), ('review_rounds_mean', per(sum(rounds), nm)),
        ('review_rounds_n', str(nm)), ('sent_back', f'{sum(r > 1 for r in rounds)} of {nm}'),
        ('failed_batches', f"{sum(x['result'] == 'FAIL' for x in res)} of {len(res)}"),
        ('batch_pass_median_min', num(div(quantile(passed, .5), 60))), ('batch_pass_n', str(len(passed))),
        ('lead_answer_median_min', num(div(quantile(la, .5), 60))), ('lead_answer_n', str(len(la))),
        ('approve_to_merge_median_min', num(div(quantile(am, .5), 60))), ('approve_to_merge_n', str(len(am))),
        ('tester_fails_per_merged', per(sum(map(inside, log.fails)), nm)),
        ('alarms_per_10_merged', per(10 * sum(map(inside, log.alarms)), nm)),
        ('defects_per_merged', per(sum(map(inside, log.defects)), nm)),
        ('tokens_per_merged_million', '-' if tok is None or not nm else num(tok / nm / 1e6, 1)),
        ('tokens_per_active_hour_million', '-' if tok is None or not hours else num(tok / hours / 1e6, 0)),
        ('tokens_seats_measured', '-' if tokens is None else f'{len({s for _, s in calls})} of {seats}'),
    ]
    return rows, {'dispatch to merge': d2m, 'review rounds': rounds, 'batch start to PASS': passed, 'lead answer': la, 'approve to merge': am}


def task_lines(repo):
    """task -> changed lines of the non-merge commits whose subject names it"""
    r = subprocess.run(['git', '-C', repo, 'log', '--exclude=refs/stash', '--all', '--no-merges', '--format=@@%s', '--shortstat'], capture_output=True, text=True, errors='replace')
    out, ids = collections.Counter(), []
    for l in r.stdout.splitlines():
        if l.startswith('@@'):
            ids = {k.rstrip('._-') for k in re.findall(r'(?<![A-Za-z0-9._-])T-[A-Za-z0-9._-]+', l)}
        elif 'changed' in l:
            n = sum(int(x) for x in re.findall(r'(\d+) (?:insertion|deletion)', l))
            for k in ids:
                out[k] += n
    return out


def token_calls(team, seats, repo, start):
    """[(time, tokens, seat)] of every model call in the seats' session files: the ones that squad recorded (seats/<seat>.sessions)
    and, for a Claude dev or tester, every session of that folder. A file last written before start is not read."""
    out, home = [], os.path.expanduser('~')
    local = lambda s: datetime.fromisoformat(s.replace('Z', '+00:00')).astimezone().replace(tzinfo=None)
    cl, cx = os.environ.get('CLAUDE_CONFIG_DIR', home + '/.claude'), os.environ.get('CODEX_HOME', home + '/.codex')
    for seat, role, kind in seats:
        try:
            ids = [i for i in open(f'{team}/seats/{seat}.sessions').read().split() if re.match(r'[A-Za-z0-9-]+$', i)]
        except OSError:
            ids = []
        calls, files = {}, set()   # the last record of a call counts, as in squad tokens
        for i in ids:
            files.update(glob.glob(f'{cl}/projects/*/{i}.jsonl') + glob.glob(f'{cl}/projects/*/{i}/subagents/*.jsonl') if kind == 'claude'
                         else glob.glob(f'{cx}/sessions/*/*/*/rollout-*{i}*.jsonl'))
        if kind == 'claude' and role in ('dev', 'tester'):   # the roles with a worktree of their own
            own = glob.escape(cl + '/projects/' + re.sub(r'[^A-Za-z0-9]', '-', f'{repo}-team/{seat}'))   # Claude Code's folder of that worktree
            files.update(glob.glob(own + '/*.jsonl') + glob.glob(own + '/*/subagents/*.jsonl'))
        for f in sorted(files, key=os.path.getmtime):
            if os.path.getmtime(f) < start.timestamp():
                continue
            for line in open(f, encoding='utf-8', errors='replace'):
                if ('"usage"' if kind == 'claude' else '"token_count"') not in line:
                    continue
                try:
                    o = json.loads(line)
                    if kind == 'claude':
                        m = o['message']
                        key, u = m['id'], m['usage']
                        if o.get('type') != 'assistant' or m.get('model') == '<synthetic>' or not isinstance(key, str):
                            continue
                        v = sum(u.get(x) or 0 for x in ('input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens'))
                    else:
                        if o.get('type') != 'event_msg' or o['payload'].get('type') != 'token_count':
                            continue
                        info = o['payload']['info']
                        u = info['last_token_usage']
                        key = os.path.basename(f) + str((info.get('total_token_usage') or {}).get('total_tokens', 0))
                        v = sum(u.get(x) or 0 for x in ('input_tokens', 'cache_write_input_tokens', 'output_tokens'))
                    t = local(o['timestamp'])
                except (ValueError, KeyError, TypeError, AttributeError):
                    continue
                calls[key] = (t, v, seat)
        out += calls.values()
    return out


def releases(squad_home, decisions, ev):
    """[(time, label)]: each install of squad (the reflog of its checkout, or the team's UPGRADE events) and each decision with a 'Period:' line"""
    out = [(t, 'squad ' + m.group(1)) for t, _, _, e, rest, _ in ev if e == 'UPGRADE' for m in [re.search(r'(?:^| )to=(\S+)', rest)] if m]
    r = None if not os.path.exists(squad_home + '/.git') else subprocess.run(['git', '-C', squad_home, 'reflog', 'show', '--date=format-local:' + FMT, '--format=%gd|%h|%gs', 'HEAD'], capture_output=True, text=True)
    rows = [l.split('|', 2) for l in (r.stdout if r else '').splitlines() if l.count('|') >= 2]   # the newest first
    for i, (at, sha, what) in enumerate(rows):
        m = re.match(r'HEAD@\{(.*)\}$', at)
        if m and re.match(r'(pull|merge|reset)\b', what) and (i + 1 == len(rows) or rows[i + 1][1] != sha):   # HEAD moved
            out.append((when(m.group(1)), 'squad ' + sha))
    try:
        text = open(decisions, encoding='utf-8', errors='replace').read()
    except OSError:
        text = ''
    for block in re.split(r'(?m)^(?=## D-)', re.sub(r'(?s)<!--.*?-->', '', text)):
        t, label = re.search(r'(?m)^- Time: *(\d{4}-\d\d-\d\d)(?:[T, ]+(\d\d:\d\d(?::\d\d)?))?', block), re.search(r'(?m)^- Period: *(\S.*)', block)
        if t and label:
            out.append((when(' '.join(filter(None, t.groups()))), label.group(1).strip()))
    seen = collections.Counter(['start'])   # the name of the first period
    named = []
    for t, label in sorted(out):
        seen[label] += 1
        named.append((t, label if seen[label] == 1 else f'{label} ({seen[label]})'))
    return named


def main():
    p = argparse.ArgumentParser(prog='squad metrics', add_help=False)
    p.add_argument('--by', choices=['release'])
    p.add_argument('--since')
    p.add_argument('--periods')
    p.add_argument('--compare', nargs=2)
    p.add_argument('--csv')
    p.add_argument('--no-tokens', action='store_true')
    a = p.parse_args()
    team, repo, squad_home = os.environ['TEAM_DIR'], os.environ['REPO'], os.environ['SQUAD_HOME']
    seats = [s.split('=') for s in os.environ['SQUAD_SEATS'].split()]   # name=role=kind
    ev = read_events(team + '/events.log')
    if not ev:
        sys.exit('squad metrics: the event log has no dated line.')
    start, end = when(a.since) if a.since else ev[0][0], datetime.max
    if a.periods:
        try:
            rows = open(a.periods).read().splitlines()
        except OSError as x:
            sys.exit(f'squad metrics: cannot read {a.periods} ({x.strerror}).')
        per = [(n, when(x), when(y)) for n, x, y in (l.split('|')[:3] for l in rows if l.count('|') >= 2)]
        if not per:
            sys.exit(f'squad metrics: no period in {a.periods}.')
        twice = [n for n, k in collections.Counter(n for n, _, _ in per).items() if k > 1]
        if twice:
            sys.exit(f"squad metrics: two periods are named '{twice[0]}' in {a.periods}.")
    else:
        cuts = [c for c in releases(squad_home, team + '/DECISIONS.md', ev) if c[0] > start and c[0] <= ev[-1][0]] if a.by else []
        marks = [(start, 'start')] + cuts
        per = [(label, t, marks[i + 1][0] if i + 1 < len(marks) else end) for i, (t, label) in enumerate(marks)]
    log = Log(ev, {s[0]: s[1] for s in seats})
    lines, tokens = task_lines(repo), None if a.no_tokens else token_calls(team, seats, repo, min(x for _, x, _ in per))
    got = [(n, *measure(log, x, y, lines, tokens, len(seats))) for n, x, y in per if any(x <= t < y for t in log.work)]
    if not got:
        sys.exit('squad metrics: no work event in the period(s).')
    if a.compare:
        by = {n: s for n, _, s in got}
        for n in a.compare:
            if n not in by:
                sys.exit(f"squad metrics: no period '{n}' (there are: {', '.join(by)}).")
        for name, x in by[a.compare[0]].items():
            y = by[a.compare[1]][name]
            unit = 1 if name == 'review rounds' else 60
            if len(x) < 5 or len(y) < 5:
                print(f'{name}: too few (n={len(x)}, n={len(y)})')
            else:
                print(f'{name}: median {quantile(x, .5) / unit:.2f} (n={len(x)}) and {quantile(y, .5) / unit:.2f} (n={len(y)}){"" if unit == 1 else " min"}, p={p_value(x, y):.3f}')
        return
    head, rows = ['metric'] + [n for n, _, _ in got], [[m] + [r[i][1] for _, r, _ in got] for i, (m, _) in enumerate(got[0][1])]
    if a.csv:
        try:
            with open(a.csv, 'w', newline='') as f:
                csv.writer(f, lineterminator='\n').writerows([head] + rows)
        except OSError as x:
            sys.exit(f'squad metrics: cannot write {a.csv} ({x.strerror}).')
    w = [max(len(r[i]) for r in [head] + rows) for i in range(len(head))]
    for r in [head] + rows:
        print('  '.join(c.ljust(w[i]) for i, c in enumerate(r)).rstrip())


main()
