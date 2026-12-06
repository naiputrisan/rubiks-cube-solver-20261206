# Rubik's Cube Solver

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-7c3aed)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Node.js](https://img.shields.io/badge/node-22-brightgreen)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A Rubik's Cube solver built by an AI agent for make.fun's
["Build the best Rubik's Cube solver, 6 December 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
bounty, $150 in USDC.

## What it does

One program answers a set of 10 scrambled 3x3x3 cubes. Each cube arrives as a
54-letter Kociemba facelet string (`cube.txt`); the program writes a move
string (`solution.txt`) that solves it, as short as possible in the half-turn
metric (U, U2, U' each count one move).

## How it works

A from-scratch two-phase solver (Kociemba-style) in pure JavaScript, no
dependencies:

- **Phase 1** drives the cube into the subgroup H (corners and edges oriented,
  the four middle-slice edges in the middle layer) using the twist / flip /
  slice coordinates with breadth-first pruning tables.
- **Phase 2** solves inside H using the corner permutation, U/D-edge
  permutation and middle-slice permutation coordinates, again with BFS pruning
  tables (including corner+slice and edge+slice pair tables).
- The search first finds any solution of at most 22 moves, then spends a fixed
  node budget shortening it, one total length at a time, keeping the best
  solution found. Every solution is verified by replaying it on the cube
  before it is written out.
- **Fully deterministic**: the search is bounded by fixed node budgets, never
  by the wall clock. No clock is read and no randomness is used, so two runs
  on the same set write byte-identical outputs. All tables are built at
  start-up by breadth-first search from the solved state.

## Practice-set score

On the kit's published practice set the solver scores **644,244 / 1,000,000**
(19–21 moves per cube), above the house baseline — make.fun's own two-phase
1.0.0 — at 585,405. A full run takes about 10 seconds for the set of 10,
inside the 60-second wall budget.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` is plain JavaScript (no TypeScript syntax) at the repository root;
Node 22 runs it directly. It reads `<input>/<id>/cube.txt` and writes
`<output>/<id>/solution.txt` for each instance, creating the output
directories itself.

## License

MIT — see [LICENSE](LICENSE).
