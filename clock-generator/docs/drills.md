# Mining drills

This page holds the game's mining drill mechanics as recorded, and how the simulator models each. The simulator page ([simulator.md](simulator.md#mining-drills)) summarises it; the rules are indexed in `src/rules-of-the-game/index.ts` (rules 3, 16 and 17) and [rules-of-the-game.md](rules-of-the-game.md).

## How a drill mines

A drill mines by two progress bars, as the game's does (since 0.20.0). The bars run from 0 to the resource's mining time (1 for iron and copper ore, coal, stone and calcite; 0.5 for scrap, 2 for uranium ore, 5 for tungsten ore), as the game's `mining_progress` and `bonus_mining_progress` read. In each tick the drill mines, its mining bar moves by `(speed bonus + 1) × mining speed × 0.016666666666666666` and its bonus bar by that step times its mining productivity. The game calculates the step with doubles, in this order (version 2.1.24), and the simulator does the same: a last bit more or less can move an item whose finish falls exactly on a tick to the tick before or after. An electric mining drill at +1,772.5% speed finishes an item exactly in its 4,800th tick. Each whole mining time in either bar is an item, so a drill faster than 60 items a second mines several in one tick: a big mining drill on scrap at +1,750% speed mines 92.5 a second, one or two items a tick. It mines them all whatever room its target has, holds them, and drops them in its next enabled tick. The bars are doubles summed tick by tick, as in the game's: a bar of 0.198 a tick wraps in its 97th tick, not in the 96th an exact sum gives. So a drill making less than one item a tick mines.

### The bonus bar near a whole item

The game's bonus bar has a tolerance near a whole item; its mining bar has none (since 0.20.0, `bonusBarTick`). In each tick the bonus bar:

1. A bar of 2 mining times or more makes its whole mining times as items and keeps what is left of a mining time. The game keeps that fraction as it is, in its own units: on scrap (0.5) a bar of 1.45 makes 2 items and keeps 0.9, which is another item. On tungsten ore (5), 10.01 keeps 0.002, where 0.01 would be left in units. A bar of 1 to 2 mining times makes one item and loses one mining time.
2. A bar 0.0001 or less below a mining time makes one more item and loses one mining time.
3. A bar that made an item and keeps 0.001 or less keeps nothing. A bar of 0.001 or less that made no item is kept, so a slow bonus bar still fills.

With a mining time of 1, a bar that reaches 0.9999 makes its item, and after an item a remainder of 0.001 or less is dropped. So a drill at +82% and 0.0875 a tick loses the 0.00025 its 223rd tick leaves (223 x 0.07175 = 16.00025), and its bar repeats every 223 ticks. A drill at +399,990% makes its 1,000th item from a sum 2.5e-8 short of 1,000. The double sum alone would carry the 0.00025 in the first case, and make one item fewer in the second.

The two tolerances were measured by setting the bars by script: they hold at bonus steps of 0.0005 to 1,000 a tick, at mining steps of 0.094 and 0.25, with the mining bar making an item in the same tick or not, with the drill built last or moved, and on all three mining times. They are in the game's units, not shares of a mining time.

## What a drill holds and when it drops

Each tick an enabled drill first drops what it holds. It holds an item it mines until its next enabled tick.
In one tick the inserters act first, then the machines craft, then the drills drop and mine. So a drill fills the room that a take or a craft makes in the same tick. The simulator does the same for every drill, into a machine, into a chest and onto a belt. It reads the drills' controls before the inserters act. Recorded for a machine in the drill-fed builds, for a steel chest and a car in `tests/game/mechanics/rocket-silo-fillers/`, and for a belt in the `same-update` builds of the drills family, with an electric and a big mining drill built first or last. No recording has a burner drill and an inserter in one tick. See [the simulator's tick order](../../clock-generator-core/crates/core/src/world/update.rs).

- **Into a machine** up to the drill's [stop into a machine](#the-stop-into-a-machine).
- **Into a chest** as far as it has room (since 0.20.0, a drill's `target` of type `chest`; `src/rules-of-the-game/index.ts` rule 16). There is no cap on a tick's drop: a drill holding 25,000 ore fills a legendary steel chest's 6,000 in one tick. The drill drops what it mines as far as the chest has room, by the chest's own rules: the free slots of a car, a tank or a wagon in slot order, the rocket inventory of a silo by weight, a buffer chest of its item. A drill may fill a rocket silo alone, together with a second drill, or together with one inserter that brings cargo. With any other filler, Build check and Generate refuse the build. What does not fit stays in the drill, which mines no more until it has dropped it: a full chest stops the drill. A drill into a full chest that gets room puts in what it held in that tick and what it mines then in the next (5, then 11, in the containers family's filtered car).
- **Several drills at one full chest** take turns. The drill that has waited longest drops first, then the next one. A drill that still holds items keeps its turn. One that runs empty mines again and then waits behind the others. At the start the last drill in the configuration goes first. In the game that is the drill built last, and a configuration does not say which one that was. With different ores in the free slots of one car or wagon, this choice can decide which clock is selected, whether it is stable, and whether a clock is found at all. Recorded with two big mining drills at a steel chest and at a car, and with three at a steel chest (`tests/game/mechanics/rocket-silo-fillers/`).

## Waiting while it holds anything

While a drill still holds anything after dropping, it waits, and its bars stand still. Otherwise it mines. What it drops into is not checked before it mines, so a drill into a full car or a machine at its limit mines on until it holds an item.

## A drill disabled by its circuit

A drill disabled by its circuit neither drops nor mines, and keeps what it holds and both bars, also while an inserter takes from the chest it waits on. Its circuit reaches it in the same tick as an inserter's: a constant combinator wired to both, they act in the same tick after it changes, the drill built first or last.

The state timeline (`factorio_states`) shows `disabled_by_control_behavior` from the last tick before the circuit switches the drill off to the last tick it is off. The drill-state timeline shows the simulator's internal drill status.

In the recorded chest and machine layouts, the state timeline shows `waiting_for_space_in_destination` while the drill holds its first ore before the first drop attempt, and when its last enabled update left ore after trying to drop it. In the steel chest recordings, burner and electric drills also show waiting as soon as the chest refuses held ore. A big drill shows this wait after its next blocked drop attempt. The replay uses circuit control to match the timing of recorded script-disabled drills (`tests/game/mechanics/drill-status/`).

An electric drill that feeds a belt shows `waiting_for_space_in_destination` in the tick it mines its very first item, when its mining bar makes the item and the belt has no room for it. For every later item without room, it shows the wait a tick after it mines the item. The simulator does the same.

A drill that reads its resources (Read resources, on by default on a wired drill) puts the ore under it on its own circuit wire, so "Anything > 0" is always true there and the drill is never disabled. A clock's drill is set to Enable if Anything > 0 with Read resources off, as the clock's wiring line says.

## A drill into a chest on a clock

Since 0.20.0 a drill into a chest is clocked just in time (`src/crafting/generate/chest-drill-windows.ts`), unless its config sets it to ALWAYS or CLOCKED. Its windows are made after the inserters', from the windows of the inserters that take its item out of the chest, and change nothing of theirs:

- each window ends the tick before a take, and the first ends before the first take after the period's longest stretch without one; where what is taken between two windows would not fit in the chest's room for the item, another window is put in;
- each window is as long as the ticks the drill needs to mine what is taken until the next window, plus the smallest margin that passes a replay of the engine's drill against the takes (each window's hands taken in its first tick, before the drill, from an empty chest and hold, until the state at a period's start repeats or the chest has filled and the drill has mined a few times at its top);
- what a window mines in its last tick is held while the drill is disabled and dropped first in its next window, so in the steady state a window costs no extra tick for the drop. A window of one tick that has to mine when the hold runs out brings less than a period's takes, which the chest covers or the window is two ticks;
- a clock that does not meet goal 1 with these windows (the clock-only check or a disturbance trial) is made again with them a tick longer, then with the drill always enabled; the first that does is kept, and the result says why a drill stays always enabled. It stays so where nothing times it too: no inserter of the plan takes its item out of the chest, another drill or an inserter fills the chest with the same item.

The windows are not part of the swing counts and do not stretch the period. The wakeups count inserters only, so a drill's window changes them only through what the inserters do: a clocked drill's first ore comes up to a period later than an always-on drill's, and on the steel wagon the furnaces then run at another phase against the clock (81.6 against 84.1 wakeups a minute on its recommended clock), while each disabled tick saves the drill's own update. The car build (617 ore a tick against 64 a 72-tick period) gets one tick a period, the steel wagon (a period of 886.15 ticks) a window of two positions, enabled 1 or 2 ticks a period, 1.08 on average.

### The fill time and the extra tick

From an empty hold, a drill fills a chest's room in ceil(room / rate) + 1 enabled ticks from 10 items a tick up (the bars decide it below): what a tick mines drops in the drill's next enabled tick, so filling takes one tick more than the mining ticks. A window whose hold already covers the chest's room fills it in its one tick, mining nothing.

## The stop into a machine

A drill fills a machine to the larger of the item's stack size and the automated insertion limit, plus the drill target's `stop_margin`. If the config omits the margin, the simulator uses 64 items, even when the config has a research block.

Pasting a blueprint or applying a research profile sets the margin to four times the stack inserter's hand for that profile. No research gives a margin of 20 items. With stone, that gives a stop of 70 for rail and 170 for landfill. A margin of 64 gives stops of 114 and 214.

Stone reaches 114 in the rail builds and 214 in `landfill-l45`, including its drill-last and moved variants. [Drills mechanics recordings](../tests/game/mechanics/drills/README.md)

The force comparison leaves open the effects of varying only the bulk inserter bonus, changing research after building the receiver, researching inserter capacity on a new force, and putting the drill and receiver on separate forces.

A recycler adds 64 items to the larger of the stack size and the automated insertion limit. The target takes the results its recipe uses. The generator plans only a target that uses exactly one of them. Other results stay in the recycler for inserters to remove. The recycler stops as soon as its next results might not fit there ([When a recycler stops](../tests/game/mechanics/recycler-stop/README.md)). Its `result_target` names the target machine or container.

## Mining productivity

Each drill has its own productivity (`productivity` of its config, in percent, as a machine's; since 0.20.0). In the game a drill's `productivity_bonus` is the force's mining productivity research bonus (`force.mining_drill_productivity_bonus`, 10% a level researched) and its productivity modules' together, not capped, and its bonus bar moves by its mining step times that bonus in every tick: recorded in the drills family with no modules and with four legendary productivity modules 3 and no research (+100%), and checked in the game with modules on top of research when the level went (+70% and four legendary productivity modules 3: +170%; +440% and two of them: +490%; +70% and three normal productivity modules 1: +82%). Sidecar exports it per drill from 0.12.0 on (`productivity_bonus` x 100). The harness save's research, mining productivity 3 at level 8000, is 7,999 levels, +79,990%.

## The first tick

The game's drill has no mining target in its first tick, so it mines a tick after the simulator's, and its first drop into a chest comes a tick after the simulator's too. Not modelled; the recordings count game row k as the simulator's k-th tick.

## Evidence

Recorded in Factorio 2.1.21 by two families of game tests:

- **The drills family** (`tests/game/mechanics/drills/`, [README](../tests/game/mechanics/drills/README.md); #308, the stop asserted in #310). 18 builds of a big mining drill, with the research set by script: 0.0167, 0.25, 0.34, 0.43, 0.93 and 1.35 items a tick, one with four productivity modules and no research, into a car emptied by an inserter and into an assembling machine that crafts or never crafts, built last, moved to another chunk, and disabled by its circuit while it holds items. Driven by the game's takes, the simulator's drill has the game's bars, waits and drops in every tick; the simulator's run of the whole build equals the game's in every tick where the build's other entities are modelled as the game has them. The stop into a machine is the 114 on rail and 214 on landfill above. Six more builds set the drill's bars by script near a whole item, on iron ore at two mining steps, built last and moved, and on scrap and tungsten ore; the simulator's bonus bar gives the game's bar and items in every trial (`remainder.game.test.ts`).
- **The drill-into-chest builds of the drills family** (`tests/game/mechanics/drills/chest.game.test.ts`; 0.20.0). A big mining drill into a legendary steel chest (6,000 ore of room) at 0.425 to 25,000 ore a tick, filled from empty with the drill always enabled, and refilled from full after takes of all, 1,000, 100 and 10 ore with the drill enabled 1, 2 or 3 ticks by its circuit; built last and moved. Six more builds mine scrap with the mining bar at 58.75, 60 and 92.5 items a second (Factorio 2.1.24). The simulator's drill gives the game's chest count and bars in every tick.
- **The drill-onto-belt builds of the drills family** (`tests/game/mechanics/drills/belt/`, [README](../tests/game/mechanics/drills/belt/README.md); Factorio 2.1.24). Burner, electric and big mining drills on every side of straight turbo belts: with other items on the lane, several drills in a row, two drills on one tile, ore that runs out, a drill switched off by its circuit, and a belt built after its drill. In the control build, a drill placed as the simulator accepts it, the game's drops equal the simulator's in every tick.
- **The containers family** (`tests/game/mechanics/containers/`, [README](../tests/game/mechanics/containers/README.md); #299). A big mining drill on iron ore into a car (4,000 ore in its 80 slots), into a car with five slots filtered to copper plates (3,750 ore, the five slots empty), into a steel chest (2,400) and into a rocket silo (500 ore in its rocket inventory, nothing in its input slots), each emptied by one stack inserter, at two places. The containers end as the simulator has them, slot for slot, with every hand equal, and fill by the simulator's amounts in every tick from the drill's first drop.

The stop into a machine was changed in #310 to the larger of the stack and the insertion limit, + 64, after the drills family's stops (the previous rule added one craft's ingredients to the limit and gave 115 and 264).

## Known limits

- The turns of several drills at one full chest are not recorded for burner and electric drills, for a tank or a cargo wagon, or for a drill that its circuit switches off while it waits. The simulator uses the same rule there. A drill that is switched off keeps its turn until the next take, and at a car or a tank only until the next take or drop.
- The timing of reported drill status in the drill-fed machine replays is still open (A24-3).
- A chest drill's windows are made from the takes the plan gives its takers: the steel wagon's ore taker takes 320 ore a period in the clock-only run where the plan gives it 160. The clock-only check, the disturbance trials and the fallback decide goal 1; the windows can be longer than they need where the plan undercounts.
- The recording harness wires a clocked drill to the built drill that drops into the machine the config's drill does, in each copy of the build (since 0.22.0; before, only in a build with one drill). A drill into a chest (a car, a cargo wagon, a rocket silo) is wired to the built drill that drops into the chest the config's does, found through the inserters that move items of it; where the config has two chests of one type the match cannot tell them apart and the harness refuses the clock.
- A rocket silo that a drill fills is a chest to the simulator: it builds and launches no rocket.
- When a silo that a drill fills gets two items, each must be used up, or the unused one fills the silo and the build stops. An item counts as used up only where an inserter puts it straight from the silo into a machine that keeps running, into an infinity chest, or onto a belt that goes on. After a longer way, over a belt or another container, no clock is called stable, also where the build does hold (`src/config/used-up.ts`).

- The first-tick offset above is not modelled.
- The mining bar is recorded up to 92.5 items a second, on scrap.
- The simulator accepts one shape of drill onto a belt: a big mining drill on stone without bonuses, beside an eastbound turbo belt with dead ends that nothing else feeds, in stacks of 4 for one inserter. It refuses every other shape.
  - The blueprint import reads a drill of this shape, with the belt and the lane it drops onto, and asks for its ore where nothing in the blueprint tells it. The drill faces north. Its belt goes on for exactly four tiles after the drop, and the inserter stands south of the last tile. The build has one copy.
  - The import leaves out every other drill onto a belt, and its note says why. It then takes the lane as full, as it does for a lane without a drill.
  - An entity that the site has no data for, such as one of a mod, may put items onto a belt within three tiles of it, so it leaves the drill out too. Electric poles and circuit parts do not count.
- The simulator's rules for a drill onto a belt differ from the recorded ones outside that shape:
  - When stacks on a belt stand very close together and the belt backs up, the simulator can fit one stack more on it than the game does. Single mining drills may then drop a little earlier or later. We compared this with game recordings of rows of drills that put more on the belt than it can carry: there, the belt delivered the same number of items.
  - In the game the tiles of a belt that were not joined into one line yet can make a drop wait where the simulator's goes down. See [the state of the lines](simulator.md#what-stays-different-in-a-drop-onto-a-belt).
  - Of two drills that want the same place on a tile, the one built last drops first in the game. The simulator updates drills in the order of the configuration.
  - No recording has a belt without room for the first item of a burner drill or a big mining drill, or for a first item from the bonus bar. In these cases the simulator shows no wait in the tick that mines the item.
- Some builds of the drills family are compared through the drill alone: a yellow inserter taking from a car leaves with what is there, where the simulator's waited to fill its hand, and an assembler started its next craft a tick later in the simulator than in the game (recorded before the simulator kept a craft's progress as the game does, #760). The simulator's inserter now also leaves with what is there, and only a stack inserter waits for a full hand. The builds have not been compared since.
- The drills family's research levels are set by script, and the containers family uses the harness save's 7,999 levels; no other level is recorded. One build of the drills family has productivity modules.
- A drill that drops into something the import does not read, or onto a belt in a shape the simulator does not accept, is listed as left out ([game-data-and-scope.md](game-data-and-scope.md)).
- The game tells what a drill mines (`mining_target`) only once it has mined and what it drops into (`drop_target`) only once it has dropped; a drill just built, or fast-replaced by one of another quality (a new entity), beside a full container may tell neither for a long time. Sidecar 0.12.0 reads them from the build then (#316): the one kind of resource under the drill it can mine, and the one machine or chest whose collision box reaches 12/256 of a tile into the tile under its drop position (11/256 gets nothing; measured on every side of the tile, the drill facing each way, for a chest, a car and a tank at three orientations, a cargo wagon, a rocket silo and a furnace: `tests/game/mechanics/drills/sidecar-export.game.test.ts`). A drill over two kinds of resource that has not mined, or with two machines or chests at its drop tile that has not dropped, is listed as left out: let it run.
- Two inserters acting on one container in the same tick are a known limit of the containers rule, listed in `src/rules-of-the-game/index.ts` and [simulator.md](simulator.md#cars-wagons-and-rocket-silos-as-chests).
- A drill on a clock can now and then cause an inserter to miss an output swing. This can occur where the chest of the drill holds less than the inserters take from it in two periods. One simulated build made 0.1% less this way, and the check for a stable clock is too short to see it. The game was not checked.
