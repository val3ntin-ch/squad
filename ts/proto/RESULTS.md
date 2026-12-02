# Prototype results (2 Dec 2026, this Mac, Node v24.21.0, load about 4.5, swap about 93 % used, nice 19)

| Question | Pass mark | Result | Script |
|---|---|---|---|
| Lock: races | 8 processes x 200 dispatches, 0 doubles | 0 doubles, 200 lines, 3 runs (20,000-line log, start barrier). Lock taken out: 198 doubles | race.sh, race-none.sh |
| Lock: wait | p95 <= 200 ms, 9 seats and 2 watches | 11 processes x 50 moves, gap 0-200 ms: p95 1.3-3.6 ms, max 22-42 ms (3 runs). Hammering with no gap: few waits but up to 1.1 s each (SQLite busy-handler back-off) | race-gap.sh |
| Lock: kill -9 | 0 stuck | 50 rounds: 0 stuck, next take p95 0.3 ms. Control: a live holder blocks the taker | kill.sh |
| Lock: Codex sandbox (:workspace) | works | Taker inside gets a free lock; a holder outside blocks it; a holder inside killed -9 frees it for a taker outside (2 clean rounds). Control: a write outside the workspace is denied | sbx.sh |
| Hook | median <= 100 ms, 50 runs | 20,000-line log, fold, lock, append: median 44.2, p95 49.8 ms. Empty node 32.0; bash `squad version` 26.3. With an Effect shell, esbuild bundle (92 KB, effect 4.1.4, esbuild 0.28.2): median 49.3, p95 53.4 ms | hook.mjs, hook-effect.ts |
| Runtime | Node unless it fails the hook | Node passes; Bun and Deno not installed and not needed by the rule | |

The take-out run (`race-none.sh`) is `race.sh` with the `BEGIN IMMEDIATE` and `COMMIT` lines of `lock.mjs` taken out. Install: `npm ci --ignore-scripts` (effect 4.1.4, esbuild 0.28.2, signatures verified).
