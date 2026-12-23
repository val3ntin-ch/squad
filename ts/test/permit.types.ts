// A compile-time test (ticket 048c, architecture point 4): `npm run typecheck` fails when an outside move can be made
// without the Permit that only the commit of its own log line gives. Each @ts-expect-error line must stay an error.
import type { Permit } from '../src/shell/ledger.ts';
import { seatSend, seatSendTask } from '../src/shell/seat.ts';
import type { Team } from '../src/shell/seat.ts';

declare const t: Team;
// @ts-expect-error a task prompt with no permit
seatSendTask(t, 'dev-a', 'Task T-1', () => true);
// @ts-expect-error a permit cannot be made by hand
const forged: Permit = { id: 'x' };
void forged;
seatSendTask(t, 'dev-a', 'Task T-1', (): Permit | false => false);
// @ts-expect-error a task through the plain send
seatSend(t, 'task', 'dev-a', 'Task T-1');
import { moveBranch } from '../src/shell/merge.ts';
// @ts-expect-error the team branch moved with a hand-made permit
moveBranch({ id: 'x' }, '/i', 'team/integration', 'a', 'b', '');
