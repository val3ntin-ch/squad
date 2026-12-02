// How a command ends early: the message for "squad: <message>", the exit code, and what it printed before (bash prints as it goes).
import { Data, Effect } from 'effect';

export class Die extends Data.TaggedError('Die')<{ readonly message: string; readonly code: number; readonly out?: string }> {}
export const die = (message: string, code = 1) => Effect.fail(new Die({ message, code }));
