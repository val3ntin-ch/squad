// A compile-time test (ticket 048d, architecture point 5): the task table is total. `npm run typecheck` fails when a
// move has no row, a row misses a state, or a cell names no state. Each @ts-expect-error line must stay an error.
import { MOVES, type Cell, type Move } from '../src/core/table.ts';

type Table = { readonly [M in Move]: readonly [Cell, Cell, Cell, Cell, Cell, Cell, Cell, Cell] };
const { 'lead:MERGE': _gone, ...rest } = MOVES;
void _gone;
// @ts-expect-error a move with no row
const missing: Table = rest;
void missing;
// @ts-expect-error a row with a state missing
const short: Table = { ...MOVES, 'lead:MERGE': ['!merged', '!merged', '!merged', '!merged', '!merged', '!merged', 'merged'] };
void short;
// @ts-expect-error a cell that names no state
const wrong: Table = { ...MOVES, 'lead:MERGE': ['!merged', '!merged', '!merged', '!merged', '!merged', '!merged', 'done', '!merged'] };
void wrong;
const whole: Table = MOVES;
void whole;
