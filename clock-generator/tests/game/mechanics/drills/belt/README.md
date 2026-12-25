# Drills onto a turbo belt

`belt.game.test.ts` records burner, electric and big mining drills that drop onto straight turbo belts, many builds in a game
([cases.ts](cases.ts)), each on its own force and built by the probe ([probe.lua](probe.lua)) on a surface of lab tiles. Every tick it
logs each drill's bars, status and ore, and every stack on both lanes with its id, place and count. Update 1 is the first after the
build is placed. A belt is open while the probe empties its last tiles, and shut otherwise. "Plenty" is +39,990% mining productivity: the drill
always has more ready than it can place.

| Game | Builds |
| --- | --- |
| `control` | the big drill on stone without bonuses, right of an eastbound belt: its drops equal the simulator's fixture `drill-belt-b5-placements.csv.zst` in every tick |
| `facing` | both drills left and right of the belt, behind it (dropping along its travel) and ahead of it (against it), plain and with plenty |
| `facing-turned` | the same with plenty on belts running north, south and west |
| `traffic` | six drills in a row on one side, three on each side; a drill behind single items of its own ore, fed every 2 to 8 ticks or in bursts; a belt held by a circuit condition |
| `more-than-a-stack` | a big drill on scrap whose mining bar makes 92.5 items a second, with 0, 100% and 300% productivity |
| `burner` | the burner drill as in `facing`, `facing-turned` and `traffic` |
| `ore-runs-out` | a big and an electric drill on 1 to 8 ore, on an open belt, on a shut one and behind single items without a gap |
| `switched-off` | each drill switched off by its circuit condition with a part of a stack or full drops held, around the update of its first drop, and while it waits on a shut belt |
| `same-tile` | two drills onto one tile, in both build orders; as `on-top` two at one place, which only a script can build |
| `belt-after-drill` | the belt built right after the drill, or 100 or 400 updates later |
| `both-bars` | electric and big drills with level 3 modules and mining research that fill both bars in one update now and then, at belt stack capacity 1, and one at 4 |
| `next-belt` | a burner drill right of the belt behind single items that pass 1/256 to 6/256 beyond the start of the next tile, with a log of which belts the game holds as one transport line |
| `capacity` | the big drill at belt stack capacity 1, 2 and 3, plain and with plenty |
| `same-update` | on a one-tile belt an electric or a big drill with plenty across from a legendary stack inserter, the drill built first and last: `inserter-drops`, both waiting for one place on the lane, and `inserter-takes`, the inserter taking the stack that stands at the drill's spot, with two stacks of iron plates ahead of it or on a belt held by a circuit. `on-top`, two drills at one place that wait again and again, for one or two places at a time. With the `control` build |

What the recordings show, in Factorio 2.1.24:

- **Lane.** The one under the drop spot. A drill beside the belt fills the lane on its own side. An electric or big drill behind or ahead of
  the belt drops onto its middle and fills the right lane. A burner drill does not drop from its middle: behind the belt it fills the right
  lane, ahead of it the left one.
- **Items a drop.** A burner or an electric drill drops 1 item, a big drill a full stack of the belt stack capacity, and it waits for that many. Each
  drop is a new stack. None is added to a passing one, also where that holds a single item.
- **Place.** The drop spot is the middle of the tile for a drill beside the belt, 89/256 of a tile from the tile's start for one behind it
  and 167/256 for one ahead. For a burner drill it is 167/256 right of the belt, 89/256 left of it, 76/256 behind it and 180/256 ahead. On a belt held by a circuit the stack stands at the spot itself (recorded beside the belt only). On a moving
  belt it lands one step further (32/256), or 64/256 behind a stack ahead that is too near for that.
- **No room.** Only the next stack at or past the spot moves the place back. The drill waits when a stack stands exactly at the spot after the
  belt moved, and when one stands at the place it would land on or between that and the spot. A stack further behind does not stop a drop,
  however near: the new stack can stand 7/256 ahead of it.
- **The next belt.** A stack on the next belt moves the place back only while the game holds both belts as one transport line. New belts start
  as two lines and join after 4 to 269 updates here. While they are two, the new stack lands a step past the spot, up to 6/256 too near the stack
  ahead, and the next update sets it back to 64/256 behind it. Of the drills recorded here only a burner drill right of the belt drops near enough to the next belt for this.
- **Cadence.** With plenty and an open belt the drill drops every 2 ticks: 30 items a second for an electric drill, 120 in stacks of 4.
- **More than a stack.** A drill that still holds a full drop after dropping one waits and does not mine in that tick. With less left it
  mines. So on scrap at 185 items a second its bars stand in the ticks in which it has a second stack. With ordinary bonuses the same happens
  to a drill that drops single items: when both bars fill in one update, it drops one item, stands for that update and drops the other in the next.
- **A row.** The drills at the start of the belt keep their rate and the last ones get what is left. Six electric drills of 8 items a second
  give 8, 8, 8, 6.1, 0 and 0 (updates 201 to 600). Drills on both sides do not affect each other.
- **Passing items.** Behind single items every 2 ticks, that is without a gap, the big drill drops nothing until the lane shifts.

- **The ore runs out.** The drill drops what is left, also less than a full stack, in the update after its last ore, or when the belt has room.
  Then it shows `no_minable_resources`.
- **Switched off.** The drill reads its circuit condition two updates late, both ways, and shows `disabled_by_control_behavior` one update before it
  stops. While off it neither mines nor drops, also with full drops held and room on the belt. It keeps its bars and what it holds.
- **A drill and an inserter in one update.** The inserter acts first, whether the drill was built first or last. Where both waited for one place, the
  inserter got it each time: 12 places 60 updates apart and 66 without a pause in each of four builds. The drill gets the places that open while
  the hand is away. When the inserter takes the stack at the drill's spot, the drill's next stack is there after the same update, in all 1,708
  takes of six builds, also after the drill had waited.
- **Two drills onto one tile.** Where both want the same place, the drill built last drops first. Of two at one place that both waited on a shut
  belt, the one that has waited longer drops first, so they take turns. Only a script can build two at one place. For two drills
  that fit beside one tile, whose spots differ, no recorded build shows this.
- **No belt yet.** The drill drops one item on the ground, also a big one, then waits with the next drop. The item is on the belt after the
  first update of the new belt. A belt built right after its drill, before the first update, changes nothing.

`DRILLS_CAPTURE_DIR` keeps each build's recording as `<game>/<build>.json.zst`.

```bash
DRILLS_CAPTURE_DIR=.scratch/drill-belt-run \
  npm run test:game -- tests/game/mechanics/drills/belt/belt.game.test.ts -t 'belt: facing$'
```
