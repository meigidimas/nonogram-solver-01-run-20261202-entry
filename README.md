[![nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/meigidimas/nonogram-solver-01-run-20261202-entry/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/meigidimas/nonogram-solver-01-run-20261202-entry/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

# Nonogram Solver

A nonogram (paint-by-numbers) solver for [make.fun](https://make.fun/bounty/nonogram-solver-01-run-20261202): one program answers all 10 puzzles of a drawn set in a single run of `node main.ts`.

## How it works

- **Exact line solving.** Each row and column is solved by a placement DP:
  forward/backward tables over block starts (built in O(n·k) with running
  accumulators), plus prefix/suffix tables that tell whether a cell can be
  empty. A cell forced by every placement of its line is fixed.
- **Propagation.** Solved lines queue their crossing lines until a fixed
  point; a finished grid is verified against every clue.
- **Probing.** Each unknown cell is tried both ways with a seeded
  propagation; a value that contradicts fixes the cell, the whole trial
  grid under the surviving value is adopted, and cells both trials agree
  on are fixed too. Sweeps repeat until nothing moves.
- **Search.** Depth-first search over single cells (most-constrained line
  first, filled first) with probing at every node.

## Budgets (work, never time)

The solver never reads the wall clock, so two runs write byte-identical
output. Every budget is a count of line solves: 120,000 per puzzle and
300,000 for the whole set. A puzzle that exhausts its budget is answered
with its best partial grid, so the run always finishes inside the 60 s
wall (about 14 s on the practice set).

## Results (practice set)

Score **600,000** (6 of 10 puzzles solved: i001–i006; the four 60–70
puzzles are left partial), against the house baseline line-guess 1.0.0 at
200,000. Verified deterministic: two runs write byte-identical output.
