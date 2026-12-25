# Drills onto a turbo belt

`belt.game.test.ts` records electric and big mining drills that drop onto straight turbo belts, many builds in a game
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
| `capacity` | the big drill at belt stack capacity 1, 2 and 3, plain and with plenty |

What the recordings show, in Factorio 2.1.24:

- **Lane.** A drill beside the belt fills the lane on its own side. One behind or ahead of the belt fills the right lane.
- **Items a drop.** An electric drill drops 1 item, a big drill a full stack of the belt stack capacity, and it waits for that many. Each
  drop is a new stack. None is added to a passing one, also where that holds a single item.
- **Place.** The drop spot is the middle of the tile for a drill beside the belt, 89/256 of a tile from the tile's start for one behind it
  and 167/256 for one ahead. On a belt held by a circuit the stack stands at the spot itself (recorded beside the belt only). On a moving
  belt it lands one step further (32/256), or 64/256 behind a stack ahead that is too near for that.
- **No room.** The drill waits when that place is 64/256 or more behind the spot, and when a stack stands exactly at the spot after the belt
  moved. No drill dropped in any recorded tick of the second kind.
  Another stack 32/256 or 64/256 behind the spot does not stop a drop (24 and 1,537 drops), also where the new stack then stands only
  32/256 ahead of it.
- **Cadence.** With plenty and an open belt the drill drops every 2 ticks: 30 items a second for an electric drill, 120 in stacks of 4.
- **More than a stack.** A drill that still holds a full drop after dropping one waits and does not mine in that tick. With less left it
  mines. So on scrap at 185 items a second its bars stand in the ticks in which it has a second stack.
- **A row.** The drills at the start of the belt keep their rate and the last ones get what is left. Six electric drills of 8 items a second
  give 8, 8, 8, 6.1, 0 and 0 (updates 201 to 600). Drills on both sides do not affect each other.
- **Passing items.** Behind single items every 2 ticks, that is without a gap, the big drill drops nothing until the lane shifts.

`DRILLS_CAPTURE_DIR` keeps each build's recording as `<game>/<build>.json.zst`.

```bash
DRILLS_CAPTURE_DIR=.scratch/drill-belt-run \
  npm run test:game -- tests/game/mechanics/drills/belt/belt.game.test.ts -t 'belt: facing$'
```
