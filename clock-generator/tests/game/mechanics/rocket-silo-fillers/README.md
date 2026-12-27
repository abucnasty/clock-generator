# Several fillers at one full container

`fillers.game.test.ts` records who fills the room when an inserter takes 16 items out of a full rocket silo, steel chest or
car and several fillers wait at it: two or three big mining drills, or a drill and an inserter. One container stands for each
build of [cases.ts](cases.ts), and the parts of a build are placed in the order they are listed. The probe is
[probe.lua](probe.lua). The three games are in `recordings/`: `fillers` with ten builds, `filler-last` with two more, whose
filling inserter is built last, and `small-hold` with four builds of drills that hold less ore. The last two games also hold
one build of the first again as a control. The probe was changed for `small-hold`, and of the older builds only that control
was recorded again with it. [recordings.test.ts](recordings.test.ts) checks them offline.

Recorded in Factorio 2.1.24 (build 87808), 460 ticks a build, with mining productivity +79,990%. Only `small-hold` has 300
ticks and, in its four new builds, +2,490%. A drill has 4 legendary speed modules 3 and mines about 200 ore at once, then
waits until all of it is dropped. This is its hold. The inserters are stack inserters with a hand of 16. The silos begin
empty. The chests and cars begin full of iron ore, and their takers start at tick 60.

A row is read before the game updates the tick's entities. What the update of tick `t` does is first seen in row `t + 1`.

## Two and three drills

At the recorded +79,990% two drills take turns by the hold, not by the drop:

- **One drill fills alone until it has dropped its last ore,** then it mines again and the other one fills alone. In the silo,
  where the ores differ, this shows at every take: the last built drill runs empty at takes 7, 32 and 57, the other at 19 and 44.
- **The last built drill begins** when both began to wait in the same tick.
- **All of it happens in the tick of the take.** At take 7 the last built drill drops its last 2 ore and the other one 14.
- **A chest and a car agree at the takes that show it.** All fillers bring iron ore there, so only a drill that runs empty can be
  seen: the last built at takes 13 and 38, the other at 25 and 50. The takes between do not show which drill dropped.

**The rule is the order in which the drills went to sleep.** It is shown at a steel chest. A drill that is left with ore,
because the chest is full, goes to sleep. A take wakes all drills in sleep, and they drop before the other drills, the
longest in sleep first. Drills that go to sleep in the same tick keep the order in which they acted in it. At the start the
last built drill acts first.

The `small-hold` game confirms it. A drill holds about 6 ore there, so a take of 16 can empty two drills at once. The rules
below were written down with their rows before the game ran, and [drill-order.ts](drill-order.ts) replays the first two of
them:

| Rule | Wrong rows of 299: two drills | three drills | control `chest-east-last` |
| --- | --- | --- | --- |
| The drill that went to sleep first goes first | 0 | 0 | 0 |
| The drill whose hold ran empty longest ago goes first, the last built one on a tie | 215 | 216 | 0 |
| The last built drill always goes first | 215 | 216 | 48 |
| The drills change after every drop | 215 | 216 | 96 |

Both build orders gave the same numbers. The second rule fails from row 86 with two drills and from row 85 with three.

The first two rules both fit every row of the two-drill builds of the first game, at the silo, the chest and the car. A hold
is about 200 ore there, and no take empties two drills. So only the steel chest of `small-hold` tells the two rules apart.

- **Only a script can build the three drills.** Two big drills fit at a chest of one tile. The third stands exactly on the first.
- **These builds cannot show whether a refusal while the target moves also puts a drill to sleep.** A chest does not move. That
  needs a belt.

## Entity numbers in a blueprint

The `small-hold` game also builds six electric drills twice on the same places, in two different orders, and makes a
blueprint of each group. In both the entity numbers rise with the drills' x, right after the building and in the last tick of
the run. So the numbers follow the position and do not hold the order in which the drills were built. This says nothing about
the order in which robots or a user build a pasted blueprint.

## A drill and an inserter

Recorded at a silo and at a steel chest, with the drill built first or last and the filling inserter before or after the taker.
The build order changes no row.

- **At a take the drill fills, in the same tick,** while the inserter waits with a full hand.
- **The inserter wakes at the take and can drop a tick later.** By then the container is full again, unless the drill has run
  empty. Then room is left after the tick's update, and in the next tick the inserter drops before the drill: 16 plates at takes 7
  and 33 of the silo, 9 ore at take 13 of the chest.
- **With an empty hand the inserter fetches nothing for a full container.** At the silo it stays empty from take 7 to
  take 20, until room is left after a tick's update. The probe therefore puts the first 16 items into its hand.

## Against the simulator

[simulation.test.ts](simulation.test.ts) runs the chest, car and silo builds of all three games, with the drills listed in the
order they were built in.

- **At the silo all 460 rows are equal** from the first drop on, every item, hand and bar, with the simulator one tick early:
  its drills mine their first ore a tick sooner than the game's.
- **At the chest and the car every row is equal from row 60 on:** the ore, the hands and the drills' bars. The takers
  start in that row. Before it the simulator's drills mine their first ore a tick sooner than the game's.
- **Two and three drills take turns as in the game,** also after a take that empties two of them.
- **A drill with a waiting inserter:** the inserter drops 9 ore after take 13, in all three build orders.

## Not recorded

Drills whose hold is smaller than a take, at a silo or a car. Three drills that a user can build, more than three fillers,
two inserters beside a drill, other drills and inserters, a drill and an inserter at a car, and fillers at a
container that a clock switches.

```bash
ROCKET_SILO_FILLERS_CAPTURE_DIR=.scratch/rocket-silo-fillers-run \
  npm run test:game -- tests/game/mechanics/rocket-silo-fillers/fillers.game.test.ts -t 'fillers: filler-last$'
```

`-audit` behind a run's name stops before the first take from a chest or car and only checks that every build stands as it should.
