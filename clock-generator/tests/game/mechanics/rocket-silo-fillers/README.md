# Several fillers at one full container

`fillers.game.test.ts` records who fills the room when an inserter takes 16 items out of a full rocket silo, steel chest or
car and several fillers wait at it: two big mining drills, or a drill and an inserter. One container stands for each cell of
[cases.ts](cases.ts), and the parts of a cell are built in the order they are listed. The probe is [probe.lua](probe.lua).
The two games are in `recordings/`: `fillers` with ten cells, and `filler-last` with two more, whose filling inserter is
built last, and one cell again as a control. [recordings.test.ts](recordings.test.ts) checks them offline.

Recorded in Factorio 2.1.24 (build 87808), 460 ticks a cell, with mining productivity +79,990%. A drill has 4 legendary speed
modules 3 and mines about 200 ore at once, then waits until all of it is dropped. This is its hold. The inserters are stack inserters
with a hand of 16. A silo's cells begin empty. The chests and cars begin full of iron ore, and their takers start at tick 60.

A row is read before the game updates the tick's entities. What the update of tick `t` does is first seen in row `t + 1`.

## Two drills

The drills take turns by the hold, not by the drop:

- **One drill fills alone until it has dropped its last ore,** then it mines again and the other one fills alone. In the silo,
  where the ores differ, this shows at every take: the last built drill runs empty at takes 7, 32 and 57, the other at 19 and 44.
- **The last built drill begins** when both began to wait in the same tick.
- **All of it happens in the tick of the take.** At take 7 the last built drill drops its last 2 ore and the other one 14.
- **A chest and a car agree at the takes that show it.** All fillers bring iron ore there, so only a drill that runs empty can be
  seen: the last built at takes 13 and 38, the other at 25 and 50. The takes between do not show which drill dropped.

"The drill whose hold ran empty longest ago goes first, the last built one on a tie" fits every take. The rows refute that the
last or the first built always goes first, and that the drills change after every drop. Two drills cannot tell the longest wait from
"whoever runs empty goes to the back". That needs a third drill.

## A drill and an inserter

Recorded at a silo and at a steel chest, with the drill built first or last and the filling inserter before or after the taker.
The build order changes no row.

- **At a take the drill fills, in the same tick,** while the inserter waits with a full hand.
- **The inserter wakes at the take and can drop a tick later.** By then the container is full again, unless the drill has run
  empty. Then room is left at the end of the tick, and in the next tick the inserter drops before the drill: 16 plates at takes 7
  and 33 of the silo, 9 ore at take 13 of the chest.
- **With an empty hand the inserter fetches nothing for a full container.** In the silo's cells it stays empty from take 7 to
  take 20, until room is left at the end of a tick. The probe therefore puts the first 16 items into its hand.

## Against the simulator

[simulation.test.ts](simulation.test.ts) runs the chest and car cells and holds the differences. It refuses a drill into a silo.

- **The simulator's drill fills a tick after the take,** from the first take on. For one tick the container lacks 16 items.
- **Of two drills only the first in the config fills.** It runs empty in rows 158, 262 and 366, the other never does.
- **A waiting inserter drops in the tick of the second take** when it is built before the taker, where the game's drill fills. It
  brings 128 ore in 17 takes, in the game 9. Built after the taker it never drops.

## Not recorded

Three or more fillers, two inserters beside a drill, other drills and inserters, a drill and an inserter at a car, and fillers
at a container that a clock switches.

```bash
ROCKET_SILO_FILLERS_CAPTURE_DIR=.scratch/rocket-silo-fillers-run \
  npm run test:game -- tests/game/mechanics/rocket-silo-fillers/fillers.game.test.ts -t 'fillers: filler-last$'
```

`-audit` behind a run's name stops before the first take from a chest or car and only checks that every cell stands as it should.
