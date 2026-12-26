# Cars, tanks, wagons and loaders

What inserters and loaders do at a wagon limited with the red bar, at the fuel and ammunition slots of a car or a tank, and at
a vehicle that rides past them on a belt, recorded tick by tick in the game. Standing cars and wagons as plain chests are in
[containers](../containers/README.md).

`vehicles.game.test.ts` runs the five game runs of [cases.ts](cases.ts). Each sets up small builds side by side, and
[probe.lua](probe.lua) logs every tick: each inserter's status, hand, hand position and targets, a wagon's slots, a vehicle's
place, trunk, fuel and ammunition slots, a loader's container and lanes, a drill's status and progress, chests,
belts and what lies on the ground.

| Run | Ticks | What it records |
| --- | --- | --- |
| `one-of-each` | 600 | one case of each kind |
| `wagon-and-fuel` | 700 | the red bar, and the fuel and ammunition slots, in more states |
| `loaders` | 700 | yellow, red, blue and turbo loaders at a wagon; the bar, filters, places along the wagon; a car |
| `on-belts` | 900 | tanks and cars on belts of each tier, other inserters, a slow stretch, a missing tile, two tanks, a corner |
| `own-slots` | 100 | the fuel slot of a car: a big mining drill that fills it, and an inserter that waits while it fills |

`recordings/` keeps the logs as zstd. `recordings.test.ts` reads them without Factorio, asserts what they show and compares
the standing wagons and vehicles with the simulator. Unless something else is stated, the inserters are legendary stack
inserters with a hand of 16.

## What they show

**The red bar of a wagon**

- An inserter and a loader put items only into the slots before the bar. With one open slot they stop at 100 plates.
- Both take items from behind it, the last slot first. An inserter that fills and one that empties can work through one slot.
- If only slots behind the bar would take the item, by their filter or because they already hold it, the inserter does not
  even take it from its chest.
- A stack inserter that empties a wagon of two items stops with a part hand of the first (8 copper plates), and the second
  stays in the wagon. A plain inserter and a loader empty it.

**Fuel and ammunition**

- What an inserter brings goes into a fuel or ammunition slot that takes it until that slot has a full stack. The rest goes
  into the trunk, also within one hand. A car has one fuel slot and one for magazines. A tank has two for fuel and one each for
  shells, magazines and flamethrower ammunition. So a car keeps 50 coal, a tank 100, and each of the ammunition slots tried 100.
- A slot that holds another fuel or another magazine takes nothing: all goes into the trunk.
- No inserter takes from these slots. A car with a full trunk still takes fuel.
- A mining drill does the same. Of 12 coal, an empty fuel slot got all 12. A slot with 46 coal got 4, and the trunk the other 8.
- A drop that goes into the fuel slot alone wakes an inserter that waits at the car, as a drop into the trunk does. So does
  each coal of a drill, into the slot or into the trunk. An inserter with 4 iron plates in its hand of 16 shows it: it is
  "working" in the one row of each drop, although there is nothing for it.
- A parked car burns nothing and moves no coal from its trunk into the fuel slot (680 ticks).

**Loaders**

- A loader fills and empties a standing wagon at the speed of its belt: 15, 30, 45 and 60 items a second. From a belt with
  stacks of 4, a turbo loader puts in 240 items a second. What it takes out lies unstacked.
- It works 2.5 tiles from the wagon's middle and finds no wagon at 3.5.
- It does nothing at a parked car, at the one place tried: it has no container there. So whether a loader's coal goes into
  the fuel slot first is not recorded.

**Vehicles on a belt**

- A car or a tank moves at the belt's speed and stops one step after its middle has left the belt, an eighth of a tile at
  most. One missing tile stops it too. It follows a corner without turning. A second tank stops behind the first, their middles 2.625 tiles apart.
- An inserter whose drop or pickup place lies on the belt works with the belt and never with the vehicle above it.
- With one empty tile between belt and inserter it works with the vehicle only. Before the vehicle comes, a filling inserter
  drops one item on the ground, so its first hand has one item less.

| Vehicle | Belt | Inserter | Drops in | Hands out |
| --- | --- | --- | --- | --- |
| tank | yellow | legendary stack | 15 (239 items) | 14 (224) |
| tank | red | legendary stack | 8 (127) | 7 (112) |
| tank | blue | legendary stack | 5 (79) | 5 (79) |
| tank | turbo | legendary stack | 4 (63) | 4 (63) |
| car | yellow | legendary stack | 12 (191) | 12 (191) |
| car | turbo | legendary stack | 3 (47) | 3 (47) |
| car, sideways | turbo | legendary stack | 3 (47) | 3 (47) |
| tank | turbo | normal stack | 2 (31) | 2 (31) |
| tank | yellow | plain, hand of 4 | 2 (7) | 2 (7) |
| tank | turbo | plain, hand of 4 | 1 (3) | 1 (3) |

Each line is one pass. The place of the vehicle in the inserter's cycle was not varied, so a count may differ by one. The
emptying inserter took the plates just put in, which lie in the last slot; its last hand can stay a part hand. A stretch of
seven yellow tiles in a turbo belt gave a tank 15 drops, as a whole yellow belt did.

## Against the simulator

23 builds with a standing wagon or vehicle and inserters were given to the simulator, from the tick in which the contents are
put in.

- **Equal** in every hand and slot of every tick: 13 builds. Six have a wagon with the red bar: the slots behind it are
  blocked slots in the config, and for the two builds that only empty the wagon the bar is left out. Seven have a vehicle whose
  fuel and ammunition slots take nothing.
- **The simulator has no fuel or ammunition slot.** In six builds every hand is equal, and its trunk holds more from the first
  drop on (tick 25): 50 coal for a car, 100 for a tank, 10 where the slot held 40, and 100 magazines or shells.
- `coal-through-car`: the simulator's emptying inserter has coal in tick 25, the game's in tick 50.
- `coal-into-full-trunk`: the simulator's inserter takes no coal. The game's brings 50 and keeps 14 in its hand.
- **Three builds of `own-slots`**, two of them with a drill: every hand and every state of the inserters is equal, the wakes
  included. The trunk is not, for the same missing slot. It holds more from the first drop on: at tick 100 it is 50 coal
  where an inserter fills it (from tick 25), and 12 and 4 where a drill does (from tick 10). A test names these
  rows, and it fails when the simulator gets the slot.
- **Refused:** `bar-room-behind` and `bar-fill-and-empty`. A config cannot state items behind the bar.

`coal-through-car` in `own-slots` repeats the first 100 ticks of the build in `wagon-and-fuel`, and every value is the same.
The simulator has no loader and no moving vehicle, so those builds are not compared.

## What the script does that a normal game would not

- The probe builds everything by script, on cleared ground, with power on the whole surface. Wagons stand without a locomotive.
- Contents are put in at tick 20. From then on the script keeps the loaders' supply belts full and clears the ends of the
  outgoing ones.
- The car beside a drill holds its contents before the first tick. The drill stands on ore placed by script and has four speed
  modules 3, and the mining productivity of the force is set to 0. So it gives one coal every 8 ticks.
- The vehicles have no driver. Loaders are in the game's data but have no recipe that a normal game unlocks.
- In `loaders`, the outgoing belt of `bar-empty` touches the supply belt of `filter-fill` beside it, so the script's
  counts of items fed and taken away are wrong for these two. The check that no item is lost leaves them out.

Not recorded at these slots: a wake of an inserter with an empty hand, a drill at a tank or with ammunition, a wake by a drop
into an ammunition slot, and a recycler. `own-slots` is one recording, with coal and a car only.

Not recorded: a vehicle that is driven, spidertrons, a loader at other places of a car, a belt built after the vehicle stands
on it.

## Record again

Measured conditions: Factorio 2.1.24, the staging save's surface and research (hands of 16 for a stack inserter and 4 for a
plain one). A game run writes a new log with `VEHICLES_CAPTURE_DIR`, an empty directory:

```bash
VEHICLES_CAPTURE_DIR=.scratch/vehicles-run \
  npm run test:game -- tests/game/mechanics/vehicles/vehicles.game.test.ts
```

Each run takes a few seconds. Copy a run's `<run>/<run>.json.zst` from the capture into `recordings/` to replace a log.
