# Mechanics experiments

These local game checks isolate a rule or a recording behavior. See the [game guide](../README.md) for setup,
targeted commands and screenshot regeneration. Screenshots are layout references, rather than timing evidence.

- [Belt pickup](belt-pickup/README.md): exposed reach, moving lane fallback, backed-up supply and front exit mirroring.
- [Belt lanes](belt-lanes/README.md): physical lanes in recordings and opposite-lane ingredient layouts.
- [Source pickup](source-search/README.md): destination refusal, source inventory shapes and real pickup quantities.
- [Circuit evaluation](circuit-evaluation/README.md): fixed/changing condition checks and a carried full hand.
- [Busy inputs](busy-input/README.md): bounded target-full and pickup-check observations with explicit observation exclusions.
- [Activation order](activation-order/README.md): bounded observed alarms, wakes, sleeps and updates in an offline scheduler replay.
- [Source order](source-order/README.md): compact native shared-source allocations replayed without Factorio.
- [Staged start](staged-start/README.md): saturated belts and fresh inserters of the build put down in a controlled order.
- [Clock wiring](clock-wiring/README.md): replacing inserter conditions inherited from a real build.
- [Always on during a clock stop](clock-stop/README.md): agricultural science with the inserters between its egg biochambers set to Always on, its clock stopped four times: it makes its packs again after each stop.
- [The clock of the productivity module chain after its second tightening](chest-chain-clock/README.md): 410 periods from the staged start, and a run with the coal cut, the output blocked and the iron foundries stopped. One copy of the six, one run each, in Factorio 2.1.24: no hand is missing once the build is full, and it recovers from each loss.
- [Clocks chosen after their enable windows are shortened](shortened-neighbour-clocks/README.md): the new clocks of seven recorded builds, most with their losses. Each test ran once in Factorio 2.1.24: every clock holds its rate and recovers from each loss.
- [Clocks planned with the hands of each item in a shared container](shared-container-clocks/README.md): the planned clock of the steel plate wagon build in two build orders, with its losses. Each ran once in Factorio 2.1.24 and holds.
- [Containers](containers/README.md): cars, wagons and rocket silos as chests, against the simulator inserter by inserter.
- [Cars, tanks, wagons and loaders](vehicles/README.md): a wagon limited with the red bar, fuel and ammunition brought to a car or a tank, by inserters and by a drill, loaders at a wagon and at a car, and vehicles that ride a belt past inserters, tick by tick, against the simulator's standing wagon and car.
- [Rocket silo during a launch](rocket-silo/README.md): when the cargo takes full hands, new hands and a drill's ore, from the order to the next ready rocket, also with late parts and in better silos, against the simulator's silo, which launches nothing.
- [Rocket silos and platform requests](rocket-silo-requests/README.md): when a silo launches for a space platform's request, and what a silo set to automatic requests keeps out of its cargo.
- [A loader waiting at a full container](waiting-loaders/README.md): an inserter that fills a chest, car, wagon or silo and one that empties it, no drill: in which tick the waiting one acts, in both build orders and switched by a circuit, against the simulator. Also several inserters that wait at one container: who acts first and how many wake, a drill that fills an empty chest, and a loader switched off with a part of its hand left.
- [What wakes a waiting inserter](waiting-inserters/README.md): inserters in sleep at a turbo or yellow belt that stands still, with an empty hand, a part of a hand or no room to drop, and at a chest, wagon, car and tank: which take, drop or step of the belt wakes them, and whether all of them. Recorded only.
- [An inserter in sleep that is switched off, or whose machine refuses the item](waiting-hands/README.md): whether a steel chest and a cargo wagon also wake an empty hand that a circuit switched off, and what a running belt does to an inserter whose machine takes no more of the item, always on and switched off. Recorded only.
- [Trains](trains/README.md): a train that arrives, stands and leaves beside a filling and an emptying inserter, tick by tick: the first hand, hands kept at the departure and in the next wagon, trains at a red signal, in manual mode and passing, and the standing time against the simulator.
- [Drills](drills/README.md): mining drills at a low research level, their progress bars against the simulator tick by tick.
- [Burner fuel](fuel/README.md): furnaces, a burner drill and a captive biter spawner against a biochamber, tick by tick: the energy buffer, the top-up, stops and restarts, running out of fuel, an inserter filling the slot.
- [Insertion limit](insertion-limit/README.md): inserters dropping into assembling machines and furnaces near the automated insertion limit: where they stop, how much goes in, against the simulator's rule.
- [Output block](output-block/README.md): recipes with several item products, one product left in the machine: when it keeps ingredients out, what a craft does whose product has no room, and when the productivity bonus of a second product comes out. The simulator does the same.
- [When a recycler stops](recycler-stop/README.md): recyclers with a nearly full output: from how many of each result they and their inserters stop, and the craft that waits finished.
- [Stop between hands](stop-between-hands/README.md): a supply that stops between two hands of plates that make one hand of gears, and the machine that then makes half its gears for good. The simulator does the same.
- [Ingredients of rocket silos](rocket-silo-ingredients/README.md): inserters at silos that make parts, at speeds from 1 to 10.3: the insertion limit, full slots, a full cargo, and a silo that has made both rockets and takes no new hands.
- [Drill status](drill-status/README.md): the status the game shows for mining drills that are switched off, blocked by a full chest or at a machine's stop, against the simulator's tick by tick.
- [Belt drop lane](belt-drop-lane/README.md): the lane an inserter drops on, from each side and each end of a belt running in each direction, against the simulator's two lane choices.
- [Control latency](control-latency/README.md): a decider switching inserters waiting at a chest, in sleep at a machine, over a belt, in pairs and while moving; inserters woken by a take or a craft.
- [Two inserters switched on in one tick](same-tick-switch/README.md): two inserters at one chest, wagon or machine, on one decider or a decider each: the one whose wire to a decider was made last acts first, whatever else was built first.
- [Several fillers at one full container](rocket-silo-fillers/README.md): two or three drills, or a drill and an inserter, at a full rocket silo, steel chest or car: who fills the room a take makes, against the simulator.
- [Drop spacing](drop-spacing/README.md): the hands of several copies on one belt lane, why a pitch and an offset make them fit or collide.
- [Belt join](belt-join/README.md): side loads and splitters of turbo belts, every stack's line and position in every tick, against the engine's join model.
- [Splitter without priority](splitter/README.md): turbo splitters with no priority set, an output shut or both inputs full, every stack's line and position in every tick: which output and which input goes first, against a written rule that the engine does not have yet. Also with priorities, when the front stack passes a shut output.
- [Input lane gap](input-lane-gap/README.md): rows of assemblers on one dead-end belt of iron plate, and the second assembler that finds the gap the first one's hand made: the crafts it loses in the game, against the engine's lane check from the inserters' places.
- [Labs](labs/README.md): biolabs with beacons and their inserters: the count at which a hand starts, how long a science pack lasts, and what happens when a level ends or the research changes. Recorded only, the simulator has no labs.

The mechanics game tests are run again only when the Factorio version changes; their offline replays run in `npm test`.

The [screenshot catalog](screenshots.json) references 18 mechanics fixture blueprints. Pictures are of the
mechanics fixtures only; a topic that uses a sample links to the sample's scaffold. Their [generated provenance](screenshots.generated.json) records source hashes, Factorio version,
framing and compressed image sizes. Run `npm run screenshots -- --all` from `clock-generator/` to backfill missing
or stale images, or `--case=<id>` to capture one.
