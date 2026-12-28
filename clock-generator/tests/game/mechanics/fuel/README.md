# Burner fuel

How a stone furnace, a steel furnace, a burner mining drill and a captive biter spawner use fuel, recorded tick by tick
in the game next to a biochamber, the control. The simulator fuels each of them from its energy source (docs/burner-fuel.md).

`fuel.game.test.ts` runs the five game runs of [cases.ts](cases.ts) and the eight of [detail-cases.ts](detail-cases.ts)
([below](#modules-spoiling-exact-fuel-other-fuels-and-circuits)); each builds its machines side by side on a spot beside
the recorder's idle assembler, and [probe.lua](probe.lua) logs every tick, for each machine, its burner's energy buffer
(`burner.heat`; the entity's `energy` is the same number), what is left of the burning item
(`remaining_burning_fuel`), the items in the fuel slot, the progress bar, the status, the output and the fuel inserter's
hand. The probe supplies ingredients and takes products away (it is a cheat the machine does not see), puts fuel in at
chosen ticks, and stops a machine's work at chosen ticks by taking its ingredients away, filling its output, or setting
`disabled_by_script`. The mining productivity research of the save is put at 0 except in `drill-productivity`.

| Run | Ticks | What it records |
| --- | --- | --- |
| `steady` | 6,000 | every burner working from a full slot, on coal, wood, solid fuel, bioflux or nutrients: the burn a tick, the buffer, the swap of the burning item |
| `stops` | 3,000 | machines with no work from the start; furnaces, the biochamber, the drill and the spawner stopped for 300 ticks by their ingredients, a full output or a script; machines run out of fuel and given one item; a drill dropping into a furnace |
| `drill-productivity` | 1,200 | the drill with the save's mining productivity research, alone and into a furnace |
| `feed-hand-1`, `feed-hand-4` | 900 | an inserter from a chest of fuel into each burner, the hand set by the force's bonuses (1 and 5 for a stack inserter; 4 and 16) |

A run builds up to 20 machines in rows of ten, nine tiles apart; a furnace that takes a drill's ore stands where the
drill drops (`at_drop_of`).

`recordings/` keeps these runs' logs as zstd (`<run>.json.zst`, about 0.6 MB in all). `recordings.test.ts` reads them
without Factorio and asserts what they show (`tests/core/replays/fuel-machine.test.ts` and `fuel-slot.test.ts` hold the
simulator to them tick by tick, with the replay of [simulation.ts](simulation.ts)): the usage and buffer of each prototype, the buffer-and-top-up
rule in every tick of every machine, the swap of the burning item, stops and restarts, running out of fuel, and the
inserter's fill. A game run writes a new log with `FUEL_CAPTURE_DIR`, an empty directory:

```bash
FUEL_CAPTURE_DIR=.scratch/fuel-run \
  npm run test:game -- tests/game/mechanics/fuel/fuel.game.test.ts
```

Each run takes a few seconds. Copy a run's `<run>/<run>.json.zst` from the capture into `recordings/` to replace a log.

Measured conditions: Factorio 2.1.21 (build 87673), the staging save's surface, a plain `inserter`, `fast-inserter` and
`stack-inserter` powered by an electric energy interface. Recorded again in 2.1.24 (build 87808), the five runs gave the
same value in every column and tick but one: a burner drill reports `waiting_for_space_in_destination` for `working` in the
first tick of a run and in the tick its full chest is emptied. The numbers of `defines.entity_status` changed between the
two versions, so statuses are compared by the names that each log keeps.

## Modules, spoiling, exact fuel, other fuels and circuits

The runs of [detail-cases.ts](detail-cases.ts), recorded in Factorio 2.1.24 (build 87808), set `detail`: the probe writes
the energies and bars as full doubles and adds the buffer size, the effect on energy usage, the stacks in the slot and the
hand with their spoiled shares, and what every inventory holds. `detail-recordings.test.ts` asserts what they show.
`detail-simulation.test.ts` holds the simulator to them in every tick. It names each difference with its case and ticks, and
the 19 cases for which the simulator has no counterpart.

| Run | Ticks | What it records |
| --- | --- | --- |
| `modules` | 1,500 | a biochamber with speed, productivity, efficiency and quality modules and 1 to 12 beacons, from -80% to +1309.8% energy usage |
| `modules-stops` | 1,300 | the same at three effects, stopped by its ingredients or a full output, and run out of fuel and refuelled |
| `modules-feed-hand-1`, `modules-feed-hand-4` | 900 | an inserter filling a biochamber whose slot takes 5, 7, 8, 9 or 12 nutrients |
| `spoiling` | 1,300 | nutrients and bioflux partly spoiled, spoiled in the slot, in the hand and while they burn, and fresh ones put on old |
| `exact` | 900 | fuel for exactly a number of crafts, and the first ticks of a restart |
| `fuels-and-circuits` | 1,200 | another fuel or quality in the slot or the hand than the one that burns; every burner switched off and on by a circuit; the prototypes of the burners and their fuels |
| `fuel-quality` | 1,200 | an inserter from a chest of legendary coal into a stone furnace and of legendary nutrients into a biochamber, beside the same on normal fuel; chests that hold both qualities |

What they show:

- **Modules and beacons.** A tick of work burns the usage times 1 plus the effect the game reports, and the buffer is 16/15
  of that. The slot's limit is the nutrients that hold 180 buffers, at least 5.
- **Stops.** As without modules. A machine whose bonus bar is full while its output is full stops in the middle of its craft,
  keeps a full buffer and starts again with a whole tick.
- **Spoiling.** A partly spoiled item gives its full energy, and a burning one burns on when its time is over. What spoils in
  the slot goes to the trash slot, and an inserter fills the slot again. What spoils in the inserter's hand is dropped in the
  machine's output: a biochamber then holds its finished craft for as long as the spoilage lies there, a spawner goes on.
  Fresh items on old ones make one stack with the mean of the spoiled shares.
- **Exact fuel.** The game spends the last of the buffer however little it is. A biochamber on one nutrient ends its second craft of 120 ticks with
  the 6.7e-9 J that rounding leaves; a furnace or drill has nothing left and its last craft waits a few 1e-15 short.
- **Other fuels and qualities.** The burning item is used up before the slot's fuel is lit. An inserter neither picks up nor
  drops a fuel while another one, or another quality of it, lies in the slot. Quality does not change the energy. An inserter
  brings legendary fuel as it brings normal fuel, and the machine works the same in every tick. From a chest of both
  qualities it takes the last filled slot first.
- **Circuits.** A machine switched off by a circuit does what one switched off by a script does, two ticks after the signal of
  a constant combinator is changed. The spawner takes no wire (`get_max_circuit_wire_distance` is 0); the probe connects one
  by script.

Not recorded: a burnt result, which no fuel of these burners has (only the `uranium-fuel-cell` does), modules or beacons on the
furnaces, the drill and the spawner (no module slots), and two kinds of fuel in one slot (there is one slot).
