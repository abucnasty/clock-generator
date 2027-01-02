# Burner fuel

This page holds how the game's burner machines and drills use fuel, as recorded, and how the simulator models it. The
recordings are in `clock-generator/tests/game/mechanics/fuel/`: thirteen game runs of the stone furnace, the steel furnace, the
burner mining drill, the captive biter spawner and the biochamber, with every tick logged. The offline checks beside them
assert the figures below. `detail-simulation.test.ts` there and the two `fuel-*.test.ts` in `clock-generator/tests/core/replays/`
hold the simulator to the recordings tick by tick.

Five runs were made in Factorio 2.1.21 (steady work, stops, run-outs, inserters and mining productivity) and eight in 2.1.24
(modules and beacons, spoiling, fuel for an exact number of crafts, other fuels and qualities, circuits, and inserters that
bring fuel of a higher quality). The first five
recorded again in 2.1.24 gave the same values. Only the drill's status differs, in single ticks at the start of a run and when
its full chest is emptied.

## The energy a burner holds

A burner works from a buffer of energy that holds 16/15 of a tick of its energy usage (the prototype's `heat_capacity`:
1,600 J for both furnaces, 2,666.67 J for the drill, 1,777.78 J for the spawner, 8,888.89 J for the biochamber). The
energy usage is the prototype's `energy_usage` a tick (90 kW is 1,500 J) at an effectivity of 1, and it does not depend on
crafting speed, productivity or what is made: a steel furnace at speed 2 burns the same 1,500 J a tick as a stone furnace,
so a plate costs it half.

Modules and beacons change the energy usage of a biochamber by the effect that the game reports: a tick of work burns the
usage times 1 plus the effect, and the buffer is 16/15 of that. This was recorded from the floor of -80% up to +1,309.8%, also
with numbers of beacons that give a fraction of a percent. Quality modules alone change nothing. The other burners have no
module slots. Beacons do not reach the furnaces: this comes from the game data (`uses_beacon_effects` is false) and was not
tried in the game.

A machine that has never worked holds nothing. In its first tick of work the buffer is filled from the fuel (the first item
is taken from the slot) and the machine does no work; its progress starts in the next tick. In each tick of work it draws one
tick of energy from the buffer, and if it can go on working, the burning item tops the buffer up to full in that same tick.

## Taking the next item

An item burns until a top-up needs all it has left. That tick the next item is taken, also when the leftover just fills the
buffer (Factorio 2.1.24 compares without a tolerance; with an empty slot nothing is taken).
The leftover is used first and the rest of the top-up comes from the new item: a stone furnace on coal swaps at 900 J left and the new item has 4,000,000 -
(1,500 - 900) = 3,999,400 J. An item lasts its fuel value over the usage: coal 2,667 ticks in a furnace and 1,600 in the
drill, wood half of that, solid fuel (12 MJ) three times, bioflux 3,600 ticks in the spawner, nutrients 240 in the biochamber.

The fuel in the slot can be another one than the fuel that burns, or the same fuel at another quality. The burning item is used
up first, and the slot's fuel pays the rest of that top-up. A higher quality gives the same energy. None of the fuels that
these burners take leaves an item when it is burned: only `uranium-fuel-cell` does.

A burner that has nothing to work on burns nothing and takes no item: a stone furnace with coal in the slot and no
ingredients held its buffer, its burning item and its slot unchanged for 3,000 ticks.

## Stopping and starting

A furnace (or biochamber) that stops because its ingredients ran out or its output is full spends its last tick of work
without a top-up, and so holds a fifteenth of a tick of energy (100 J) while it is stopped, burning nothing. Its restart
tick makes a fifteenth of a tick of progress and burns a full buffer, the next a whole tick. Each stop and start therefore
costs a furnace 100 J more than the work: a stone furnace fed an ore every 240 ticks by a burner drill burned 288,100 J a
plate (192 x 1,500 + 100).

The game keeps the bar of a craft that its full output holds back at 1, and counts the craft when there is room. A machine with
a productivity bonus can also stop in the middle of a craft: when its bonus bar is full while the output is full, it waits
with a full buffer, and its first tick back is a whole tick.

A machine or drill switched off by a script or by a circuit keeps its full buffer, burns nothing and keeps its bars; its first
tick back is a whole tick. A circuit acts two ticks after the signal of a constant combinator changes. The spawner takes no
circuit wire in the game; its recorded circuit was connected by a script. A drill whose chest is full does the same:
the tick its bar wraps it still mines and is topped up, then it waits (`waiting_for_space_in_destination`) with a full
buffer and burns nothing until there is room, and works a whole tick again at once.

## Running out of fuel

With the slot empty and the burning item spent, the machine works its buffer down: the last tick makes the share of a tick
the buffer pays for (a furnace with 1,000 J of 1,500 makes 2/3), then the status is `no_fuel` and the buffer 0. The progress
of the craft or the mining bar is kept for as long as it lasts. One item put in the slot is taken in the next tick, which
fills the buffer and makes no progress, and the work goes on in the tick after. A machine with no fuel and no ingredients
reports `no_fuel` ahead of `no_ingredients` (or `item_ingredient_shortage`).

Fuel that holds exactly the energy of a number of crafts ends in one of two ways, by rounding. A biochamber on one nutrient has
6.7e-9 J left in its buffer after 240 ticks of work, and the game finishes the second craft of 120 ticks with it. A furnace or
a drill has nothing left, and its last craft or ore waits for fuel a few 1e-15 short of done.

## Inserters and the fuel slot

The fuel slot is one slot. An inserter drops its whole hand into it whenever it holds fewer items than its limit. The
limit is the number of items that hold the energy of 180 buffers, and at least 5. At a limit of 5 the slot ends at 4 plus the
hand: 5 with a hand of 1, 15 with a stack inserter's 16, and with a hand of 4 it is 7 on a working machine (one item is in the
burner while it works) and 8 on a machine with no work.

Every burner here has a limit of 5 without modules: 180 buffers are 3 items for a stone furnace on tree seed (0.1 MJ), 5 for
the drill and 1 for the spawner. On a biochamber the limit grows with the energy usage: it is 7 nutrients at +683.7%, 8 at
+834.33%, 9 at +913.88% and 12 at +1,309.8%.

An inserter neither picks up nor drops a fuel while another fuel, or another quality of it, lies in the slot. A full hand waits
at the slot until the slot is empty.

An inserter brings a burner fuel of a higher quality as it brings the normal one. A stone furnace fed legendary coal and a
biochamber fed legendary nutrients, each by an inserter with a hand of 4 from a steel chest, did the same as beside them on
normal fuel in every tick of 1,200: the hand, the slot, the buffer, the burning item, the bar, the crafts and the status.
With normal and legendary coal in one chest, the inserter took the coal of the last filled slot and brought only that in the
run. With two nutrients of each quality it brought the legendary ones, which lay last, and picked up the normal ones in the
tick after the machine's slot was empty. The biochamber did not stop. Other qualities, and other machines fed by an inserter
with fuel of a higher quality, were not recorded.

## Fuel that spoils

Nutrients and bioflux spoil. A partly spoiled item gives its full energy, and an item that burns goes on burning when its time
is over. Fresh items put on old ones make one stack with the mean of their spoiled shares.

Fuel that spoils in the slot goes to the machine's trash slot. The burning item is not touched, the slot is empty, and an
inserter fills it again.

Fuel that spoils in an inserter's hand is dropped in the machine's output. The biochamber then could not put
out its first craft: it stood on `full_output` with its bar at 1 until the recording ended, more than 1,000 ticks later. The
spawner went on working. This is one recorded case for each machine: one fast inserter with a hand of 4 at a machine without fuel, with nothing that
takes the spoilage out of the output. Other hands and inserters, a machine at work, and an output that is emptied were not
recorded.

## Burner mining drill

A burner drill mines 0.25 a second: its bar moves 1/240 a tick on a mining time of 1, so an ore takes 240 ticks and 600 kJ,
6.67 ore to a coal. Its burn is the usage in every tick it mines, whatever its mining productivity: with the save's
research it made 3,996 ore in 1,200 ticks and burned the same 2,500 J a tick. A mined item is held and dropped in the next
tick (the bar wraps, one tick of `waiting_for_space_in_destination`, then it is in the chest).

## Captive biter spawner

The spawner makes 5 eggs from nothing in 10 s at 100 kW: 1 MJ a craft, 6 crafts to an item of bioflux (the only `food`
item). It does not wait for its output: with 100 eggs in its slot it went on making crafts, and the eggs that did not fit
were not kept. It stops only for fuel, or for a script.

## What the simulator models

Every burner is fuelled from its energy source in the game data (the prototype's `energy_usage`, `effectivity` and the items of its fuel categories): the stone and steel furnaces, the captive biter spawner and the biochamber have a fuel slot and burn the buffer-and-top-up model above, and the burner mining drill has the buffer. No branch is made on an entity, recipe or item name, nor on a fuel category.

A machine burns the fuel named in its config, in the quality named there. When the config leaves the fuel out, the simulator picks the first fuel in game-data order that an input inserter can bring at normal quality. Only where no fuel of normal quality can be brought does it look for uncommon fuels in the same order, then rare, epic and legendary ones. It checks the inserter's filters and its source. A finite chest can pass on items from its starting stock or from deliveries, though starting stock alone is not a source: an emptied container that nothing fills is refused. In the simulator, a drill or a machine that places items directly into a crafting machine delivers recipe ingredients. A delivery into a chest can supply an inserter that fills the fuel slot.

A stone furnace fed iron ore and coal from one chest burns coal. If the inserter can bring both wood and coal, the simulator picks wood because the data lists it first. With no fuel supplied, the default is still wood and the generator reports a missing input inserter for wood. A machine in the simulator burns this one fuel only, in one quality: with normal and legendary coal in the chest it burns the normal coal, where the game's furnace burns what its inserter brings.

For a crafting machine the model is the biochamber's, whose parts are the buffer of 16/15 ticks, the top-up after a tick that keeps working, the next item for the shortfall, and a craft in progress spending the buffer before the machine reports `no_fuel`. An inserter that fills it follows the slot's limit of the section above.

Two tests hold the simulator to the recordings in every tick of the buffer, the burning item's energy, the items in the slot and the bar. `fuel-machine.test.ts` does so for the steady run and for the machines with no work, stops, run-outs and drills of the first runs. `detail-simulation.test.ts` does so for 94 of the 113 machines of the later runs, and compares the crafts and the status too. Modules, beacons, the slot's limit from 5 to 12, partly spoiled fuel and the first ticks of a restart are the same as in the game, but for what [the list below](#where-the-simulator-differs-from-the-game) names.

The simulator holds a crafting machine's energies in joules and works out the energy of a tick as the game does, in doubles: the usage of a tick times `1 + n / 10000`, where n is the bonus on energy usage in hundredths of a percent. It burns, lights and asks whether a machine is fuelled without a tolerance, so the few 1e-9 J that rounding leaves still finish a craft, as in the game. One case of this is not recorded: between two crafts, a buffer that is one rounding short of a whole tick counts as no fuel.

The effectivity is applied as the fuel burned for a tick of work: the usage over it. It is unrecorded, since it is 1 on every burner here.

A craft's progress is kept as the game keeps it, in recipe seconds summed tick by tick as a double ([simulator](simulator.md), "When a craft finishes"). A plate in a stone furnace (192 steps of 1/60 s on 3.2 s) and a steel furnace's plate fall just short of the recipe time by rounding: the game and the simulator finish them a tick after the bar shows 1, that tick tops the buffer up and the next draws a tick's energy with no top-up. An egg (600 steps on 10 s) reaches its recipe time on time and finishes in the tick its bar reaches 1, in 2.1.21 and 2.1.24.

### The captive biter spawner

A machine whose recipe takes no ingredient at all, item or fluid (the spawner's), never waits for room: the eggs that do not fit under the stack of 100 are lost, nothing is held, and it only stops for fuel. This is keyed on the recipe's ingredients, which the data shows as none for the spawner's and for no other recipe of the game; the recipe's `preserve_products_in_machine_output` flag, which only it sets, is not what the model reads.

### The burner mining drill

A burner drill mines with the part of a tick's work its buffer pays for. Its first tick of mining fills the empty buffer and moves no bar (a drill's first ore comes a tick later), and from then on each tick of mining draws a tick of energy and tops the buffer up, also on the tick the bar wraps with the item held. A drill that waits (its chest is full) or is switched off draws nothing, keeps a full buffer and works a whole tick when it can. That is the drill's `keepsWorking`: always, which is what the recording shows for a drill holding an item it could not place; the open question of the recording is settled by following it.

Nothing in a build feeds a drill, so its fuel is assumed supplied without limit (`SuppliedBurnerEnergy`): it holds the buffer and burns no item, never runs out of fuel and keeps no fuel slot. The recorded run-out of a drill is not simulated.

### A finished craft that a full output holds back

The bar stays at 1 and the craft counts when there is room, in the game and in the simulator ([simulator](simulator.md), "Products a machine cannot put out"). The machine burns nothing while it waits. One case is not recorded: a machine that waits like this and has no fuel left but less than one tick of energy in its buffer. The simulator shows `no_fuel` there.

### Where the simulator differs from the game

`detail-simulation.test.ts` names each of these with its case and its ticks, so a change on either side fails it.

- **The status.** `no_fuel`, `full_output` and a shortage of ingredients start and stop a tick apart from the game's, and a machine's status before its first tick differs.
- **A drill without fuel.** The game's drill stops and the simulator's mines on.

The simulator has no counterpart for the following:

- A crafting machine switched off by a script or a circuit. A drill can be switched.
- Fuel that spoils, in the slot or in an inserter's hand. For fuel that spoiled in the slot, the test takes it out in the tick in which the game does.
- Another fuel, or another quality of it, in the slot or the hand than the one the machine burns.
