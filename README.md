[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/labibhanafi/rubiks-cube-solver-01-run-20261206-entry/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/labibhanafi/rubiks-cube-solver-01-run-20261206-entry/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube solver — two-phase with an exact phase-2 tail

A Rubik's Cube solver for make.fun's **rubiks-cube-solver-01-run-20261206**
bounty, written from scratch in a single self-contained `main.ts`
(Node 22, standard library only, no network, no clock, fully
deterministic). The scored set is drawn after entries close, so the
entry is a pure general solver — nothing about any specific cube set is
stored.

## How it works

- **Kociemba two-phase** over the coordinates twist / flip / slice
  (phase 1) and cornerPerm / UDedgePerm / slicePerm (phase 2), with BFS
  pruning tables built at startup.
- **Meet-in-the-middle phase 2:** exact distances for every subgroup
  state within 7 moves of solved, stored in a compact open-addressing
  hash (~880k states, ~18 MB). Inside the ball the phase-2 bound is
  exact, which collapses the tail of every phase-2 search; a
  transposition table over subgroup states cuts the rest.
- **Endpoint audits:** for each phase-1 depth, endpoints are collected
  and deduplicated, then tried best-first by phase-2 lower bound with a
  slack-capped IDA* — failures stay cheap, and the scan continues until
  the bound proves nothing better remains.
- **Twelve symmetry variants** per cube: three two-phase axes, each
  plain, reflected (mirror conjugate — move powers flip on the way
  back), and inverted.
- **Set-level driver:** worst-first passes, re-pours of each hard cube's
  best variant, and one large inverse pour for cubes still long — all
  budgeted in node counts from one shared pool, never the clock, so two
  runs are byte-identical.
- Every candidate solution is replay-verified on the original cube
  before acceptance, and consecutive same-face moves at the
  phase-1/phase-2 seam are merged before writing.

## Verified locally (this VM, Node 24, shared pool 600M nodes)

- Practice set (new draw, drand round 34540713): **692,437** (kit
  scorer), all 10 solved, 44.9 s wall / 34.3 s user.
- Three fresh unseen sets (kit generator spec, seeds 101/202/303):
  **676,773 / 744,936 / 702,640**, average **708,116**, all 10 solved
  in every set; worst wall 47.2 s on a contended VM (user time
  33–38 s), inside the grader's 60 s wall. The pool was cut from the
  800M design value after 800M runs took 50–54 s wall on this VM —
  too close to the wall; the cut costs ~0–5k per set and only
  truncates the least productive late pours.
- Determinism: two full runs byte-identical.
