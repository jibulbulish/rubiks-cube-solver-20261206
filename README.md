[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/jibulbulish/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/jibulbulish/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube Solver — make.fun entry

An original two-phase (Kociemba) Rubik's Cube solver written from scratch in
TypeScript, standard library only, no dependencies. It solves all 10 cubes of
a set in one run and writes a solution for each.

## How it works

- **Own implementation.** Own cubie model, own coordinates (twist, flip, slice,
  corner permutation, U/D edge permutation, slice-edge permutation,
  URtoUL, UBtoDF), own move tables and own pruning tables (breadth-first
  search at startup, ~1.2 s). No code copied from the house baseline.
- **Phase 1** drives (twist, flip, slice) into subgroup H, exploring the
  phase-1 tree once per cube to depth 12 and tracking the best full solution.
- **Phase 2** finishes inside H with an iterative-deepening search that finds
  each H-state's shortest completion (heuristic = max over 8 pruning tables).
- **Four views per cube.** Each cube is also solved in three more views — its
  inverse, and the cube seen from the F/B axis, forward and inverse — and the
  shortest valid solution wins. A view is undone by inverting/reversing the
  moves and mapping them back to the original frame.
- **Deterministic.** Every budget is a node count (phase-1 ≤ 15 M nodes per
  view, phase-2 ≤ 60 M nodes per view); the program never reads the wall
  clock, so two runs write identical bytes.

## Run

```sh
node main.ts
```

Reads `/input/<id>/cube.txt`, writes `/output/<id>/solution.txt` for every
`id` found in the input directory. For local testing, set
`INPUT_DIR` / `OUTPUT_DIR` (or `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR`):

```sh
INPUT_DIR=path/to/practice/input OUTPUT_DIR=out node main.ts
```

Node 22, standard library only, nothing to install. One file, ~24 KB.

## Practice results (kit scorer, 5 Dec 2026)

| cube | par | moves | points |
|------|-----|-------|--------|
| i001 | 16 | 19 | 767.3 |
| i002 | 14 | 20 | 592.0 |
| i003 | 15 | 19 | 698.6 |
| i004 | 14 | 19 | 634.3 |
| i005 | 16 | 19 | 767.3 |
| i006 | 14 | 19 | 634.3 |
| i007 | 16 | 20 | 712.0 |
| i008 | 15 | 18 | 755.6 |
| i009 | 15 | 19 | 698.6 |
| i010 | 15 | 16 | 903.1 |

- **Mean score: 716,323** (10/10 answered, all solutions verified by the kit
  checker). House two-phase baseline: 585,405 — this entry beats it by
  130,918 points (+22%).
- **Runtime: ~31 s** for all 10 cubes (limit 60 s). Peak memory ~142 MB
  (limit 512 MB).
- **Determinism:** two runs produce byte-identical outputs.

## Limits

- Solutions average ~19 moves; the phase-1 depth cap (12) is the binding
  constraint — a deeper phase-1 search would cost ~13× the tree per level and
  does not fit the 60 s wall.
- If a cube ever had no solution within the budgets, an empty solution file
  is written (valid format, 0 points) rather than failing the run.
