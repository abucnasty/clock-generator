# What wakes a waiting inserter

`waiting.game.test.ts` records what wakes an inserter that waits at a belt that stands still, or at a chest, a cargo wagon, a car
or a tank. There are 36 small builds in one game, listed in [cases.ts](cases.ts). The probe is [probe.lua](probe.lua).
`recordings/` holds the game (`waiting`) and the same builds without the rivals (`setup`), and
[recordings.test.ts](recordings.test.ts) checks both offline.

Each was recorded once in Factorio 2.1.24, 570 ticks long, and not repeated. The belts are turbo belts with single stacks, unless a
table says otherwise. The first take or drop comes in tick 450.

A row is read before the game updates the tick's entities. What the update of tick `t` does is first seen in row `t + 1`.

## How a build shows it

- `W` waits. `V`, its rival, is held still by the script until a chosen tick `u` and then never waits.
- Both come to one last item, or to room for one item, in the same tick. Only one of them gets it.
- An inserter that is woken or set free acts before those that were on the update list already, and it keeps that place:
  [several inserters at one container](../waiting-loaders/README.md#several-inserters-at-one-container).
- So `W` is first when it was woken in tick `u` or later. `V` is first when `W` was woken before `u`, or never went to sleep.
- Two builds with another `u` narrow down the tick. A `V` alone does not tell a wakeup before `u` from an inserter that never
  went to sleep, which the builds with a `W` rule out.

In every build both came in the tick that was set for it. Six builds are controls, in which the winner was known before: `chest-before`,
`chest-after`, `chest-take`, `car-no-take`, `chest-other-drop` and `moving-belt`. All six came out right.

## At a belt that stands still, waiting for an item

**The first step of the belt wakes it, on either lane, before the item comes.** The take is in tick 450 and the first step in
tick 451.

| Question | What the game does | Shown by, with the winner |
| --- | --- | --- |
| When does an empty hand wake? | In tick 451, with the first step | `near-s0` W, `near-s1` W, `near-s2` V |
| Also with the item on the far lane, on a yellow belt, with stacks of 4? | Yes, before the item comes: in one of the ticks 450 to 453, 447 to 453 and 450 to 454 | `far-s0` W and `far-mid` V, `yellow-before` W and `yellow-mid` V, `stacks-of-4-s0` W and `stacks-of-4-mid` V |
| Also with a part of a hand? | Yes, in one of the ticks 450 to 453. The status is "working" from row 452 on | `pick-part-s0` W, `pick-part-mid` V |
| Does it wake when only the lane without its item moves? | Yes, before ticks 457 and 455. The lane with the item moves from tick 465 on | `near-moves-first` V, `far-moves-first` V (1) |
| Does a take further up the belt wake it, while the stacks in front of it stand still? | Yes, before tick 455. The stacks in front of it move from tick 465 on | `taker-upstream` V (1) |
| How many wake? | Both of two that wait at one belt | `two-waiting` V and V |
| Does a drop that starts an empty belt wake it? | Yes, in one of the ticks 450 to 453. The drop is in tick 450, and the item is put on in tick 462 or 466 | `drop-starts-s0` W (1), `drop-starts-mid` V (1) |

(1) The times of these four builds were set after the run without rivals and before the game. The run without rivals showed
that `W` comes 2 or 3 ticks earlier than calculated, so the rival or the item was moved by as much. That run holds no contest, and the
times were chosen from the tick `W` comes in. The answers on a take further up the belt and on a start by a drop rest on three of
these builds alone.

`near-after` says nothing. Its rival was set free after the item had come, as a cross-check. The game had split its lane between the
taker and `W` before the first take, and such a build is not counted.

## At a belt that stands still, waiting for room

**The take from its lane wakes it, in the tick of the take.** The belt moves only in the tick after it.

| Question | What the game does | Shown by, with the winner |
| --- | --- | --- |
| When does a full hand wake? | In tick 450, with the take | `full-s0` W, `full-s1` V, `full-s2` V, `full-s4` V |
| Also when it has dropped a part of its hand? | Yes, in one of the ticks 450 to 453 | `drop-part-s0` W, `drop-part-s4` V |
| Does it stay on the update list when only the lane it does not drop on moves? | No | `other-lane-first` W |

- **The status does not show this wakeup.** The hand is "waiting for space in destination" in every row until it drops. So a status that
  does not change says nothing about a wakeup at a belt.
- **Open: the other lane.** `other-lane-first` shows only that a start of the other lane does not keep a full hand on the update list.
  It may wake and go back to sleep at once.

## At a container

`states-*` has one inserter that waits for items with a part of its hand, and one that waits for room. A taker takes another item,
which makes no room for the second. Then a loader drops an item that the first does not want. A woken inserter with items in its hand is
"working" for one row, although it can do nothing.

| Container | The take wakes | The drop wakes |
| --- | --- | --- |
| Steel chest, cargo wagon | the one that waits for room | the one that waits for items |
| Car, tank | both | both |

`car-take` shows the same for an empty hand: a take from the car wakes the inserter that waits for items there. At the chest it does
not (`chest-take`).

## Against the simulator

[simulation.test.ts](simulation.test.ts) runs the 10 builds at a container. **All are equal** from row 435 to row 570, the last one: every hand, and
the state of every inserter that waits.

- A chest of the simulator holds one item. So a cargo wagon stands in for the steel chest that several items go into or out of: the
  one in `states-steel-chest`, `chest-take` and `chest-other-drop`. Every other steel chest is a chest in the simulator too.
- The two are not alike for an empty hand that comes back from a full one: it is shown waiting for space at the chest, and working and
  then waiting for source items at the wagon.
- The script stops `X` with its hand full. The simulator has a control only, which lets the hand finish, so `X` is compared up to its take.
- The state of an inserter that the script holds at first is not compared.
- Both that wait in `states-car` and `states-tank` find nothing. So these builds do not show which of the two acts first.

## How the builds start

- The game holds each new belt tile as a line of its own and joins them later
  ([one transport line or two](../../../../docs/belt-drop/glossary.md#one-transport-line-or-two)). Here every lane was one line by tick
  176. The first take comes long after that, in tick 450.
- The probe reads in every tick which tiles are one line. A contest is not counted when a lane that moves is split between the taker and
  `W` before `W` leaves the belt, or when another line is joined to the one `W` stands at before the contest.
- The run without rivals (`setup`) shows when each `W` comes. The times of the game were set by it, so nine builds differ
  between the two recordings. The test names them.

## Not recorded

- Several full hands that wait for room on one lane, and a lane that is full up to its start.
- A drop that starts the lane a full hand waits over.
- Red and blue belts, stacks of 2 and 3, belts longer than 24 tiles.
- Bends, splitters, side loads and underground belts.
- A waiting inserter that is no stack inserter. One that a circuit switches off while it waits at a belt, and one whose machine takes no more
  of the item, are recorded in [other games](../waiting-hands/README.md).
- An empty hand at a tank or a wagon.
- The simulator beside the builds at a belt.

```bash
WAITING_INSERTERS_CAPTURE_DIR=.scratch/waiting-inserters-run \
  npm run test:game -- tests/game/mechanics/waiting-inserters/waiting.game.test.ts -t 'inserters: waiting$'
```
