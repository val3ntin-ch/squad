// Differential test of `squad nightly` (ticket 048e): bin/squad and squad-ts on copies of one team, with a gh stand-in.
// It prints the newest scheduled run of the nightly workflow, and puts a run on record once (event, lead line, owner).
import './env.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, nowS, type Case } from './cmdlib.ts';

const GH = `#!/usr/bin/env bash
echo "gh $*" >>"$MOCK_LOG"
case "$2" in list) printf '%s\\n' "$MOCK_GH_LIST" ;; view) printf '%s\\n' "$MOCK_GH_VIEW" ;; esac
[ "\${MOCK_GH_RC:-0}" = 0 ] || { echo "\${MOCK_GH_ERR:-HTTP 401: login needed}" >&2; exit "$MOCK_GH_RC"; }
`;
const CONF = 'seat lead claude lead\nseat dev-a claude dev\nnotify_os off\nnightly_workflow nightly.yml\n';
const iso = (s: number): string => new Date(s * 1000).toISOString().replace(/\.000Z$/, 'Z');
const run1 = (concl: string, status = 'completed', age = 3600): string => JSON.stringify([{ databaseId: 77, headSha: 'abcdef1234567890', conclusion: concl, status, createdAt: iso(nowS() - age), url: 'https://gh/run/77' }]);
const jobs = (n: number): string => JSON.stringify({ jobs: [...Array(n).keys()].map((i) => ({ name: `job ${i}`, url: `https://gh/job/${i}`, conclusion: i % 2 ? 'success' : 'failure' })) });
const gh = (env: Record<string, string>): Partial<Case> => ({ bin: { gh: GH }, env: { SQUAD_GH: 'gh', MOCK_AGENTS: '{"result":{"agents":[{"name":"lead","agent_status":"idle"}]}}', ...env } });

test('squad nightly: squad-ts does what bash does', () => {
  const cases: Record<string, Case> = {
    'no workflow set': { args: ['nightly'], conf: 'seat lead claude lead\n' },
    'no gh': { args: ['nightly'], env: { SQUAD_GH: 'no-such-gh' } },
    'a run that passed': { args: ['nightly'], ...gh({ MOCK_GH_LIST: run1('success') }) },
    'a run that failed, 3 failed jobs of 6': { args: ['nightly'], ...gh({ MOCK_GH_LIST: run1('failure'), MOCK_GH_VIEW: jobs(6) }) },
    'a run that failed, 7 failed jobs': { args: ['nightly'], ...gh({ MOCK_GH_LIST: run1('failure'), MOCK_GH_VIEW: jobs(13) }) },
    'a failed run already on record': { args: ['nightly'], ...gh({ MOCK_GH_LIST: run1('failure'), MOCK_GH_VIEW: jobs(2) }), files: () => ({ 'observer/.nightly-runs/77': '' }) },
    'a run 3 days old': { args: ['nightly'], ...gh({ MOCK_GH_LIST: run1('success', 'completed', 3 * 86400) }) },
    'a run not ended yet': { args: ['nightly'], ...gh({ MOCK_GH_LIST: run1('', 'in_progress') }) },
    'no run yet': { args: ['nightly'], ...gh({ MOCK_GH_LIST: '[]' }) },
    'an answer that is no list': { args: ['nightly'], ...gh({ MOCK_GH_LIST: '{"x":1}' }) },
    'gh needs a sign-in': { args: ['nightly'], ...gh({ MOCK_GH_LIST: '', MOCK_GH_RC: '1' }) },
    'gh fails otherwise': { args: ['nightly'], ...gh({ MOCK_GH_LIST: '', MOCK_GH_RC: '1', MOCK_GH_ERR: 'no such workflow' }) },
  } as Record<string, Case>;
  const { effects } = compare(cases, CONF, assert);
  assert.ok(effects >= 6, `bash made ${effects} effects`); // the test is not empty
});
