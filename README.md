# Steady Meridian — Rubik's Cube solver

A fresh Kociemba two-phase Rubik's Cube solver for make.fun's
"Build the best Rubik's Cube solver, 6 December 2026" bounty ($150 in USDC).

## How it works

`main.ts` reads one scrambled cube per instance directory (`cube.txt`, 54
facelets in Kociemba order U, R, F, D, L, B) and writes the shortest solution
it can find to `solution.txt`, in the half-turn metric (U, U2 and U' each
count one move).

The search (`twophase.mjs`, `cube.mjs`) is a Kociemba two-phase search written
from scratch for this entry:

- Phase 1 enumerates every sequence up to depth 12 that reaches the
  subgroup G1 (all edges oriented, all corners oriented, middle-slice edges
  in the middle layer), using twist/flip/slice pruning tables.
- The candidates are sorted by the shortest total they promise (phase-1
  length plus a phase-2 lower bound from the slice/ur-to-df and
  slice/urf-parity pruning tables), and phase 2 completes the best ones
  first, so the search returns the shortest solution it can prove within its
  node budget instead of the first one it stumbles on.
- A first solution is found by the usual interleaved two-phase search, then
  the batched search runs on the cube and, when the answer is still long,
  on the inverse cube (the shorter of the two wins).
- The whole run is node-budgeted (520M nodes across the 10 cubes) and fully
  deterministic: two runs write byte-identical solutions.

## Practice score

On the kit's practice set (grade-local, `--driver process`): **702,992** /
1,000,000 — solutions of 19, 20, 20, 20, 19, 20, 20, 18, 19, 16 moves,
about 21 seconds of the 60-second wall budget. That beats the edition-1
entry's 683,025 on its practice set.

## Run it

```
node main.ts
```

`MAKEFUN_INPUT_DIR` (default `/input`) holds the instance directories and
`MAKEFUN_OUTPUT_DIR` (default `/output`) receives one `solution.txt` per
instance. Node 22, no dependencies, no network, no randomness.
