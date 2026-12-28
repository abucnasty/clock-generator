# Two inserters switched on in one tick

**Of two inserters that are switched on in one tick, the one whose wire to a decider's output was made last acts first.**
This holds at a steel chest, a cargo wagon and an assembling machine, for two inserters on one decider and for inserters
with a decider each. The order in which the inserters, the deciders, the wires to the deciders' inputs and the inserters'
conditions were made plays no part.

It was recorded in Factorio 2.1.24 on 75 small builds in one game ([cases](cases.ts), [probe](probe.lua)). In each build a
constant combinator gives signal A, a decider gives E = 1 while A > 0, and two legendary stack inserters are enabled while
E > 0. Inserter A stands left of the container or machine and inserter B stands right of it. The probe makes a build in five
steps, each with A's part before B's or after it: the deciders, the wires to their inputs, the inserters, the wires from the
deciders' outputs to the inserters, and the inserters' conditions. The recording is
[recordings/same-tick-switch.json.zst](recordings/), and [recordings.test.ts](recordings.test.ts) reads it offline.

## How a build shows who acts first

The constant combinator is switched on at tick 60. Row t of the recording is the state before the update of tick t, so both
inserters are shown enabled in row 63 and the first items are in a hand in row 64.

- **Both take.** The place holds one hand of items or less. The first inserter takes everything in row 64, and the other
  never holds anything.
- **A fills and B takes.** The place is full, or the machine is at its output block. B's hand is full in row 64 in every
  build. A picks up plates from its supply only when it finds room. It has them in row 64 when it acts after B's take, and in
  row 65 when it acts before it, since the take then has to wake it.

## What the game does

Each of these ten pairs has one build with every step A before B, one build for each step turned round alone, and one with
everything but the wiring turned round. With a decider each there is also a build with the deciders and the wiring turned
round together.

| Pair | Builds | Inserter B wired last | Inserter A wired last |
|---|---|---|---|
| steel chest or machine, both take, one decider | 5 each | B takes everything | A takes everything |
| steel chest or machine, both take, a decider each | 8 each | B takes everything | A takes everything |
| steel chest, wagon or machine, A fills and B takes, one decider | 5 each | A picks up in row 64 | A picks up in row 65 |
| steel chest, wagon or machine, A fills and B takes, a decider each | 8 each | A picks up in row 64 | A picks up in row 65 |

Ten more builds are controls, in which B is switched on one tick before A or one tick after it. There the earlier inserter
always acts first, and a filling inserter picks up one tick after the take. An earlier run with fewer builds came out the same.

## Known differences

- **The simulator** updates the inserter first whose decider was built last. That is the game's order for a clock whose
  inserters are wired decider by decider in the order the deciders were built. The recorder wires a clock that way, so
  recordings made through it cannot tell the two orders apart. A user can wire the inserters in any order. For two
  inserters on one decider the simulator uses the order of its own list of inserters, which knows nothing of the wiring.
- **The wakeup count** goes by the simulator's order of the deciders for two inserters at one machine with a decider each.
  That is the game's order under the same condition as for the simulator. On one decider, and at containers, it takes the
  other inserter as the first one for each of the two. That is right for the inserter wired first and wrong for the one
  wired last.

## Not recorded

- inserters wired in a chain from one to the next, instead of each to the decider
- a wire that is removed and made again
- a build that is pasted as one blueprint
- two inserters that both take from a wagon, and cars, tanks and rocket silos
- three or more inserters, other inserter types, and green wires

## Record it again

```bash
npm test -- tests/game/mechanics/same-tick-switch/recordings.test.ts
# a new recording (Factorio and the harness save configured, see ../../README.md)
SAME_TICK_SWITCH_CAPTURE_DIR=.scratch/same-tick-switch/run-01 npm run test:game -- tests/game/mechanics/same-tick-switch/same-tick-switch.game.test.ts
```
