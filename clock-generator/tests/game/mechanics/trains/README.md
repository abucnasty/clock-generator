# Trains that arrive, stand and leave

What inserters do beside a train that arrives, stands and leaves, recorded tick by tick in the game. One inserter fills the
cargo wagon from a chest, one on the other side of the track empties it into a chest. The simulator has no moving train: only
the time in which a train stands is compared with its standing wagon.

`trains.game.test.ts` runs the four game runs of [cases.ts](cases.ts). Each builds up to 20 straight tracks side by side,
with a locomotive and one wagon to a train, and [probe.lua](probe.lua) logs every tick: each train's state, speed, station,
wagon position and slots, and each inserter's status, hand, hand position, pickup and drop target and chest.

| Run | Ticks | What it records |
| --- | --- | --- |
| `next-train` | 900 | two trains, one after the other, at one stop |
| `departure` | 900 | the first train leaves in each of the 8 ticks of a legendary stack inserter's cycle, and at 8 places, 9 ticks apart, of a plain inserter's 70; hands that wait at the wagon when it leaves; then a second train |
| `other-item` | 1,000 | a second wagon that does not take, or does not hold, the item in the hand |
| `standing` | 700 | trains at a red signal, with a full destination, without a path or a schedule, in manual mode, creeping and passing |

`recordings/` keeps the logs as zstd. `recordings.test.ts` reads them without Factorio, asserts what they show and compares
them with the simulator.

## What they show

Ticks are counted from the tick in which the game raises the train's state event.

- **Arrival.** The train's state becomes `wait_station` a few ticks after the wagon has stopped. One tick later both inserters
  have a full hand: the wagon is found, and the filling inserter takes from its chest only then. It waits for a train with an
  empty hand. A legendary stack inserter's first hand is in the wagon 5 ticks after the state.
- **Departure.** Both inserters still act in the tick in which the train's state changes, with the wagon that leaves. From the
  next tick on they have no wagon, although it has hardly moved.
  - A filling hand with items finishes its swing, waits over the rail and keeps them. The next wagon gets them one tick after
    its train's state changes.
  - An empty hand goes back and stays empty. An emptying hand with items drops them into its chest.
  - A stack inserter that waits for a full hand at an emptied wagon keeps its part hand; the next wagon fills it up.
  - No item is lost or made in any tick.
- **Full wagon.** The filling inserter waits with an empty hand, so nothing is carried over.
- **Another item.** A kept hand that the next wagon refuses stops the filling inserter as long as that train stands. Whether a
  hand is kept depends on the tick in which the last train left. One open slot for the item is enough to go on. A part hand of
  an emptying stack inserter waits in the same way for more of its own item.
- **Standing is not enough.** A train that stands at a red signal (`wait_signal`), or in the states `destination_full`,
  `no_path` or `no_schedule`, is neither loaded nor emptied, even when its wagon has not moved since its time at the station
  ended. The inserters show `waiting_for_train`.
- **Manual mode.** A train that stands in manual mode is loaded and emptied anywhere, from one tick after it stands. While it
  rolls, at 0.02 tiles a tick, nothing goes in or out.
- **Passing.** Nothing goes into or out of a train that does not stop.

An inserter's sleep is not visible from Lua. The recordings show when a hand or a status changes, not when an inserter wakes.

## Against the simulator

The simulator's wagon starts with the slots that the game's wagon has when its train has stopped. In the 49 stands that begin
with empty hands or with a hand at the pickup side, every hand and every slot is equal in every tick. The simulator's
part request can put items only into a hand at the pickup side. So in the 14 stands that begin with a hand kept over the rail
each inserter is compared by itself, the filling one from the drop of that hand on: every hand is equal. Two stands
are not compared, because the item in the hand is nowhere else in the build. Nor are the two that begin with the run, in the
tick in which the power comes on (`manual-parked`, and `creeping` before it rolls).

## What the script does that a normal train would not

- The probe builds the tracks, trains and stops by script, on cleared ground, with power on the whole surface. It loads the
  wagons and fuels the locomotives before the start.
- `manual-parked`, `no-schedule` and `creeping` begin with a train placed beside the inserters. In `creeping` the script sets
  the speed for 100 ticks. The switches to and from manual mode are made by script, at the start of a tick.
- In `manual-parked` the train still takes a drop one tick after its switch to automatic, before it first moves.
- `red-signal` uses a signal held red by a constant combinator.

Not recorded: trains of several wagons, inserters between two wagons, trains that arrive from the other side, fluid and
artillery wagons, inserters at a locomotive, wait conditions other than time.

## Record again

Measured conditions: Factorio 2.1.24 (build 87808), the staging save's surface and research (hands of 16 for a stack inserter
and 4 for a plain one). A game run writes a new log with `TRAINS_CAPTURE_DIR`, an empty directory:

```bash
TRAINS_CAPTURE_DIR=.scratch/trains-run \
  npm run test:game -- tests/game/mechanics/trains/trains.game.test.ts
```

Each run takes a few seconds. Copy a run's `<run>/<run>.json.zst` from the capture into `recordings/` to replace a log.
