# Planner facts

`toPlannerFacts(config)` (`src/crafting/facts/to-planner-facts.ts`) gives a build's traits (`src/entities/traits/`) as
plain nodes and edges, the input of the planner graph and the feasibility pass of 0.25.0. It reads the traits and the
config's layout (which entity an inserter takes from and drops into, where it drops on a belt), never the state of an
entity. Each generation calls it for the feasibility test (`plan/feasibility/assert-feasible.ts`) and
for the balance (`plan/balance.ts`). The types are in `src/data-types/planner-facts.ts`, exported from the
light entry, and each sample's facts are kept in `src/crafting/facts/__snapshots__/<KEY>.facts.json`.

- **Nodes**, in the entity registry's order (`src/crafting/sequence/config-registry.ts`) with the inserters, which
  are edges, left out: the two sides of every belt, belt by belt (`belt:2/lane:1`, `belt:2/lane:2`), machines (`machine:3`), containers (`chest:4`: chests,
  infinity chests, cars, tanks, wagons and silos) and drills (`drill:1`). Ties are broken by this order. A node carries
  its traits field for field: production (with the most crafts a second, `speed / energy_required`, exact in the
  configured float), yield, input limits, output block, recipe selection, placement, energy, spoilage and loop for a
  machine; storage for a container; the lane for a lane.
- **No item on a lane** has two values: `""` on a listed lane that carries nothing, `null` on the unlisted second side.
  Treat both as no item.
- **Inserter edges**, one for each item an inserter carries (`inserter:5/1`), from the node it takes from to
  the node it drops into. The edges of one inserter share its capacity group, and `capacity_groups` lists each group's
  edges with their hands and floor cycles, so that the rates of a group obey the sum of rate x cycle / (60 x hand) <= 1.
  An edge from a belt names the lane it takes the item from (its nearest lane where both carry it) and every lane that
  carries it (`from_lanes`). An edge onto a belt drops on the lane its hand of the item is
  rounded to: the lane of the config's drop spot where it gives one, else the lane that carries the item. `lands_in` says where the item goes: a machine's ingredients or fuel slot,
  a container, a silo's input slots or a lane.
- **Fuel by edge.** An item that is both an ingredient and a machine's fuel lands in `"ingredients"` and feeds the fuel
  too. Fuel comes by edge wherever an in-edge carries the machine's `energy.fuel.item`, whatever its `lands_in`.
- **Placement edges**, one for each result of a machine that places its results itself or of a drill, into its target
  (`placement:drill:1/1`), with `lands_in` (a machine's ingredients, a container, a silo's input slots; null
  where the target takes none and the result stays in the placer). A placer without a target has none. A placement edge
  has no bound of its own: its source's production bounds it.
- **Planned and floor figures are kept apart.** `planned` is today's swing as the strategies count it (pickup, drop,
  cycle and what that moves a second). `floor` is the fewest ticks a pickup, drop and swing ever take: 1 at a machine or
  chest, a belt stack a tick at a belt (onto a belt, one item a tick for every inserter but the stack inserter), the
  swing `pickup + 2 x rotation + drop`. `ceiling` is `hand x 60 / floor cycle`,
  exact. The hand is the one the simulator moves of the item (`hand.by_item`), beside the nominal and research hands.
  The floors and the ceiling are the timing and throughput traits' own, except where an inserter that puts down one item
  a drop is timed with its fastest hand.
- **Standings.** Each floor carries its standing (`floor_standing`, from `TRAIT_BASIS`). A floor whose standing is below
  "measured" is null, as is a belt pickup by an inserter whose belt pickup is not calibrated, and nothing may refuse a
  build on a null.
- **Export demand is per item.** `export_per_second` is set per lane, but the demand to check is the sum over the lanes of
  all output belts of the item, filled by every edge onto any of those belts (`src/crafting/trial/export-delivery.ts`,
  `plan/feasibility/demand.ts`): a belt is held to no rate of its own.
- **Target lanes that the build takes from.** `endless_target_lanes` lists those that state an infinite end, and
  `supplied_target_lanes` those that state a supply from outside. Only the feasibility pass reads them, to know where a
  target that the build takes back in part leaves it (`plan/feasibility/target-edges.ts`).
- **Read-only.** A node's trait fields are the objects of the traits built for that call.

**The planner reads the same traits** where it works a figure out of a build (`traitsOf(config)`,
`src/entities/traits/traits-of.ts`: `buildTraits` once per config object, kept with it; a clock's or a trial's
config is a new object and gets its own): the output capacity of the machines that make the target (`yield` of each,
its main product's exact rate), the machines' rates at the target (`yield`, `production`, `placement` and the takers'
`hand`), the sinks whose terminal outputs are judged as a rate or get room for one more output swing
(`storage.never_refuses`). The lane check reads what a
lane carries off the Lane traits of the belt it checks, and the room for a hand of fuel counts
a hand as the timing floor does, one belt stack a tick, with the hand of the fuel it reads. The cycle plan's transfers are the balance equations over the facts and the graph (`plan/balance.ts`): what a
craft takes and makes of each item (`production.inputs`, the exact `yield.results[].per_craft`), the hands of the edges,
the fuel by edge and the lanes' exports. The target's own edges, which seed it, are found on the registry made from the
same config (`sequence/cycle/cycle-transfers.ts`).

Two traits of the catalogue are not in the facts: the inserter order (its decider build order is the clock's, not the
config's) and the wakeup rule of a node (read by the wakeup count only). Neither the graph nor the feasibility pass
reads them; they come with the planner that does.

`machineFactsOf` (`src/entities/traits/machine-facts-of.ts`) gives a machine's facts for the UI and the insights from its
traits, and nothing else makes them: a result's `machine_facts` (`machineFactsOfEntity`, each machine's traits built once from
the configuration its entity keeps) and the UI's facts query (`computeMachineFacts`, from a machine's parameters) both project
traits, and a test holds both to the traits `buildTraits` builds from the config, for every machine of every sample.

**The utilization of a machine group** is recorded with the feasibility result (`Feasibility.utilizations`, `src/crafting/plan/feasibility/utilization.ts`):
the crafts a second the group must make (the pass's own demand figure) over the crafts a second its machines make at their
crafting speed, as an exact fraction, for each group that must craft. It is recorded only: it skips no check, refuses nothing and
changes no clock, and a utilization of 1 can still clock (the biochamber fuel test config's one machine, `tests/configs/`, is asked exactly what it makes).

**The build plan** (`planBuild`, `src/crafting/plan/allocation/plan-build.ts`; types in `src/data-types/build-plan.ts`) is one arithmetic
pass after the feasibility pass and before any simulation, over the facts, the graph and today's cycle plan
(`CraftingCyclePlan`). It holds, each decision with the terms it was made from:

- **Groups**: the connected parts of the condensed graph once the SINK and the sources of no known bound are taken out (a
  container or lane port nothing drops on, and a port of a container of constant supply outside every loop). Two groups
  share no node; a loop is one member, by its key. Every sample is one group.
- **Main period choices** per group: the output swing counts today's alternatives are listed for (the planned count, the
  counts it backs off through, the main one, the counts above and below it and fractional swings;
  `swingCountsListed` makes the lists for both, and the alternatives leave out 3 and 5, `otherSwingCountsOffered`), each with the ticks of one part of the period and the group's number of parts, kept or pruned. Only
  P-limit prunes: a period of 500,000 ticks or more, or a fractional one whose whole counter has that many ticks. A count whose cycle the cycle plan refuses is listed with the
  plan's reason (`cycle-refused`), as today its run fails. The planned count is the planning run's (its prepare step);
  a count the simulator later finds unstable is not known here.
- **Utilization**: that of each machine group (`Feasibility.utilizations`) in the group that holds its machines.
- **Composition**: the main period, the ticks of one part times the lcm of every hand's denominator or the config's own lcm,
  with each group's number of parts, and what is done over the limit (today's swing backoff, or refused).
- **Result windows** of a target that counts an item destroyed: whole hands, or windows of their own for results that
  come by small chances (`src/crafting/plan/allocation/exhaust.ts`).

Nothing reads the plan yet but the result windows' decision: a planning run of a destroyed target makes its cycle plan
with the decision of the config's plan (`buildPlanOfConfig`, once per config object), the same decision it made itself
before. Each sample's plan is kept in `src/crafting/plan/allocation/__snapshots__/<KEY>.plan.json`; `vitest run -u` writes them
again after a deliberate change, and the test holds every sample's main period to the planning run's
(`validateConfig`) and its utilization to the feasibility pass's.
