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
- "Last" means both here: built last, and set free by the script or switched on last. The [game of several inserters](#several-inserters-at-one-container)
  shows that the last one set free or switched on counts.
- **A loader that a circuit switches behaves like one that is always on.** It stood over the full chest with a full hand when it was
  switched on.

## How the builds start

- The probe puts the first items into the loader's hand, because an empty hand takes nothing for a full container. The hand then swings
  to the full container and waits there. `setup` shows this without a take: its takers are filtered to an item that is not there, and
  every start is 8 ticks earlier.
- Where the loader arrives or is switched on shortly before the take and is built last, the taker first brings 16 items away. So it is
  set free before the loader.

## Several inserters at one container

A second game has 16 more small builds, listed in [order-cases.ts](order-cases.ts), and two of the first game again as a
control, which are the same in every row. `recordings/` holds the game (`order`, 100 ticks) and a shorter one that stops before
the first take or drop at tick 60 (`order-setup`), both recorded once in Factorio 2.1.24. [order.test.ts](order.test.ts) checks
them offline. In 14 of the builds two to four inserters share one container, and in two a drill fills an empty chest.

**An inserter that comes back to the update list joins it at the front, and of several woken ones the one that has been in sleep
longest acts first.** The update list has the inserters the game updates every tick. An inserter leaves it when it goes to sleep
at the container. It comes back when a take or drop wakes it, when a circuit switches it on, or when a script sets it free. The
build order counts only until then.

[order-rule.ts](order-rule.ts) writes this down as a small model of its own. It gives every row of the 14 builds and also every
row of the 25 builds of the first game. All other rules that were compared have wrong rows:

| Question | What the game does | Shown by |
| --- | --- | --- |
| Who of the woken acts first? | The one that has been in sleep longest. Two that went to sleep in one tick act in the order in which they acted in that tick, not by build order | `full-*`, `empty-*` |
| How many wake? | All that wait for it, also those that find no room or no items any more | `full-released` from row 78, `empty-released` from row 82 |
| Does a woken one act before one that never waited? | Yes, whichever was built last | `awake-built-last`, `awake-built-first` |
| Does it keep that place? | Yes, also after it has fetched its next items | `place-afterwards` |
| Where does a switched inserter stand? | In front, before a taker that was built last and that nothing has touched | `switched-loader-first` |
| Where does one stand that a script sets free? | In front too | `released-loader-first` |

- **This explains the first game's exception.** With the taker last, the loader that is switched on in the tick of the take finds room in the
  same tick. The script had set the taker free after the switch, so the taker stood in front.
- The rules for woken and switched inserters and the two for released ones were written down before the game. That they also give the
  first game's rows was seen afterwards.
- At a full container the status shows the waking: every waiting loader with items in its hand is "working" for the row after the take, also
  the one that then finds no room. At an empty container a woken taker keeps "waiting for source items", so only the later rows show it.

**A taker in sleep at an empty chest takes one tick after a drill's drop,** in both build orders. The big mining drill drops its
first ore in tick 72 (row 73), after the taker has waited for 70 ticks, and the taker's hand has it in row 74. The second ore,
for a hand that already holds one, takes a tick too (rows 77 and 78). An inserter that looked every tick and acted before the
drill would give the same rows. Only its status says that it waits.

How far this goes:

- The wagon and the car have one build each, in which the fastest inserter also goes to sleep first. Alone they do not tell "in sleep longest"
  from "fastest". The chest does.
- The builds with an inserter that never waited mix qualities, or a plain inserter with a stack inserter, because one has to arrive in the
  tick after the take. `place-afterwards` has one build order.
- For a switched or released inserter one row decides, row 25. The shorter game shows that both hands arrive in the right tick.

## A loader that is switched off with a part of its hand left

A third game (`switched-off`, 84 ticks, recorded once in Factorio 2.1.24) has five builds, listed in
[switched-off-cases.ts](switched-off-cases.ts): three steel chests and two cargo wagons with room for 8 more items. The loader,
a stack inserter of normal quality, drops 8 of its 16 in tick 12 and keeps 8. In three builds a circuit switches it off and never
on again. The takers take 4 items in tick 67 and 16 in tick 76. [switched-off.test.ts](switched-off.test.ts) checks the game
offline.

**Every take lets it drop once more, one tick later, although it is switched off.**

| Build | Switched off, first seen in row | Its hand in rows 13, 68, 69, 77 and 78 |
| --- | --- | --- |
| `chest-part-off-before` | 9, before it drops | 8, 8, 4, 4, 0 |
| `wagon-part-off-with` | 13, the row after the drop | 8, 8, 4, 4, 0 |
| `chest-part-off-after` | 31, while it waits | 8, 8, 4, 4, 0 |
| `chest-part-on`, `wagon-part-on` | never | 8, 8, 4, 4, 0 |

- The takes show in rows 68 and 77, its drops in rows 69 and 78. A loader that looks in every tick would drop in the tick of the take,
  because the takers were set free after it and act first.
- The status stays "disabled by control behavior" from the switch to the last row, also in the rows after the takes. The two loaders that
  are never switched off are "working" there.
- The first take was planned for tick 60. The plain inserter was set free then, and its hand needed 7 more ticks to reach the
  container.
- A loader with an empty hand that is switched off is recorded in [another game](../waiting-hands/README.md#at-a-steel-chest-and-a-cargo-wagon).
- Not recorded: a car, a tank or a rocket silo, and a take whose room another inserter fills first.

## Against the simulator

The first two games only.

[simulation.test.ts](simulation.test.ts) runs every build. Its controls are a circuit's, which the simulator knows a tick ahead.

- **The 25 builds of the first game are equal** in contents and hands from row 61 to row 160, the last one.
- **14 of the 16 builds with several inserters are equal** from the row before the first take or drop on: who wakes, who acts
  first and who keeps that place.
- **`drill-first` and `drill-last` differ in rows 72, 73, 76 and 77.** The simulator's drill starts to mine a tick before
  the game's, so it drops its ore a tick earlier. The taker acts a tick after the drop in both.

## Not recorded

- A tank with several inserters. A rocket silo with more than one loader or taker is not part of these games.
- Several inserters that wait at a full car or an empty wagon.
- Inserters that wait at a machine. For those at a belt see [What wakes a waiting inserter](../waiting-inserters/README.md).
- A drill beside other inserters that wait at an empty chest.
- A cargo wagon, a rocket silo or a fast inserter with one loader that is built first.

```bash
WAITING_LOADERS_CAPTURE_DIR=.scratch/waiting-loaders-run \
  npm run test:game -- tests/game/mechanics/waiting-loaders/loaders.game.test.ts -t 'loaders: loaders$'
```

The game of several inserters is `-t 'loaders: order$'`, the one of the loader that is switched off `-t 'loaders: switched-off$'`.
