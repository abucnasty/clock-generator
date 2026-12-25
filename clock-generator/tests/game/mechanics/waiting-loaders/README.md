# A loader waiting at a full container

`loaders.game.test.ts` records in which tick a waiting inserter acts when another one makes that possible. An inserter that fills
a container (the loader) waits at it with a full hand, and one that empties it (the taker) takes. There is no drill and no other
inserter. There are 25 small builds of this kind in one game, listed in [cases.ts](cases.ts), most of them in both build orders. The
probe is [probe.lua](probe.lua). `recordings/` holds the game (`loaders`) and a shorter one that only shows where each hand is
before the first take (`setup`), and [recordings.test.ts](recordings.test.ts) checks both offline.

Recorded once in Factorio 2.1.24, 160 ticks long. The inserters are legendary stack inserters with a hand of 16, unless a table
says otherwise. The containers begin full of one item. The first take comes in tick 60, the later ones 8 ticks apart.

A row is read before the game updates the tick's entities. What the update of tick `t` does is first seen in row `t + 1`, so the
first take is seen in row 61.

## What the game does

**An inserter that waits acts one tick after the take or the drop that it waits for.** The build order does not change that.

| Build | Recorded build orders | Loader's first drop, seen in row |
| --- | --- | --- |
| Steel chest | both | 62 |
| Steel chest, a taker with a hand of 4 | both | 62: 4 of 16, then 4 more a tick after each take |
| Car | both | 62 |
| Cargo wagon, rocket silo (1,000 plates) | loader last | 62 |
| Steel chest, a fast inserter with a hand of 4 as loader | loader last | 62 |

- The wagon, the silo and the fast inserter agree with the rule but do not prove it alone: with the loader built last, a fixed order
  that starts with the last built gives row 62 too. The chest and the car exclude that order, since both build orders give row 62.
- **An empty hand waits the same way.** From the second take on the loader waits over its source with an empty hand, and takes its
  next items one tick after the take.
- **The other direction is the same.** A taker that waits at an empty chest takes one tick after the drop, in both build orders.

**It waits like this from the tick after its arrival on.** Only in the tick of its arrival can the order of the two count:

| The loader arrives, or its circuit condition is switched on | Taker last | Loader last |
| --- | --- | --- |
| 1 tick before the first take (switched on also 6 ticks before) | 62 | 62 |
| in the tick of the first take | **61** | 62 |
| 1 tick after it (arrival only) | 62 | 62 |
| 2 ticks after it (arrival only) | 63 | 63 |

- In the tick of the take the inserter that is last acts first. If that is the taker, the loader finds room in the same tick. If it is
  the loader, it finds the container full and waits for the next tick.
- "Last" means both here: built last, and set free by the script or switched on last. The recording does not show which of the two counts.
- **A loader that a circuit switches behaves like one that is always on.** It stood over the full chest with a full hand when it was
  switched on.

## How the builds start

- The probe puts the first items into the loader's hand, because an empty hand takes nothing for a full container. The hand then swings
  to the full container and waits there. `setup` shows this without a take: its takers are filtered to an item that is not there, and
  every start is 8 ticks earlier.
- Where the loader arrives or is switched on shortly before the take and is built last, the taker first brings 16 items away. So it is
  set free before the loader.

## Against the simulator

[simulation.test.ts](simulation.test.ts) runs every build and holds the differences. Its controls are the plain ones without look-ahead.

- **A waiting inserter that was built first answers in the same tick,** a tick too early: with a full, a part and an empty hand, in
  both directions. The first differing row is 61, 64 for the empty chest, and 69 where the loader comes or is switched on in the tick of the first
  take or comes later.
- **The 14 other builds are equal** in contents and hands from row 61 to row 160, the last one. There the waiting inserter was built last, and the
  simulator's order gives the same row as the game.

## Not recorded

A cargo wagon, a rocket silo or a fast inserter with the loader built first, more than one loader or taker, belts, and inserters below
legendary quality.

```bash
WAITING_LOADERS_CAPTURE_DIR=.scratch/waiting-loaders-run \
  npm run test:game -- tests/game/mechanics/waiting-loaders/loaders.game.test.ts -t 'loaders: loaders$'
```
