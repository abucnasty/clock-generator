# Rust engine changelog

This log covers the Rust simulator, its Node and WebAssembly bindings, and the request and response contracts they share.
It is not continued. `git log -- clock-generator-core`, run in the root folder, lists all changes, the later ones included.

## [0.3.0]

### Added

- build: an output inserter of `output_belt` can drop onto a belt curve, in `drop_tile` of a point or of a side belt, and in line onto a straight belt, at the drop spots recorded in Factorio
- build: opt-in incremental local profiles (`local`, `local-addon`) writing to `target/local/`
- contracts: a loss trial that does not recover carries `failure`, the inserters and machines as it left them
- contracts: publish a decoded `return_witness` on each proved repeat in long runs, loss trials and priced proofs
- contracts: run answers report executed, omitted and credited loop ticks and loss cut outcomes
- contracts: the planning run option `belt_inputs_on_latch`, with `fill_late_output_hands`, also runs belt-fed inputs on their latch alone
- contracts: the run option `record_next_repeat` also records the repeat after the detected one in the stock and the timetable
- contracts: the run option `log_timetable` marks the maker log's timetable; a session counts that answer toward its bounds as the same run without it
- contracts: a session keeps finished warm-ups, 6 MiB at most, and a later run with the same start goes on from one; the loop ledger names the ticks as `warmup_reused`
- contracts: a preparation that a filled rocket silo stops for good is refused as `silo_filled:` with the silo, its items, the machine and the missing item as JSON
- simulation: a run that does not record its output hands moves the output lines that feed each other as one path; records and state keys still name each line
- simulation: a tick visits the inserters on the update list without a copy of it, and reads all wake-ups in one pass
- contracts: a request's JSON is read in one pass, and a config that differs from the last one only in its inserters' enable controls takes over the rest of its parsed build
- contracts: the periodic stock is written into the answer one series at a time, with the same bytes
- contracts: the member `line_events` gives the output lines of a run as one row of numbers a hand, in place of `output_lines`
- contracts: the members `flat_copies` and `flat_drops` give what the copies made, stopped at, took and dropped as flat rows of numbers, and `copies_belt` gives only the output belt of the copies at the ends of a run that goes on
- contracts: a session counts a compact answer toward its bounds as the same answer in the ordinary form
- contracts: the run option `wake_count` counts the wake-ups and working times of the inserters in the recorded stock, given in the answer member `wake_count`; a session counts such a run toward its bounds as the same run without it
- contracts: an inserter of `wake_count` has the optional `source_container_id` and `sink_container_id`, and the takes and drops at that container count as wake-ups; with `source_container_wakes_all` or `sink_container_wakes_all` (a car, a tank) each of them wakes all that wait there; `source_placer_ids` and `sink_placer_ids` name all machines that place their results into the one it takes from and into the one it puts into; the recorded series `drill_drops` and `sink_drill_drops` give what drills put into the container an inserter takes from and into the one it puts into; the recorded series `waits_for_room` says when an empty hand from a container waits for room at a car, a tank, a wagon or a silo, which its shown state does not say
- contracts: `wake_count` counts the wakeups by a belt, and a line of `belt_lines` needs `item` and `flows`
- contracts: `wake_count` counts an inserter that a result woke as updated before one that a craft start or a fuel item woke
- contracts: the run option `stop_off_output` ends a run at the first bin whose output is off, for a caller that reads only whether the build keeps up
- simulation: the drill warm-up replay also runs where a run records its timetable, and records the cycles it leaves out
- simulation: a drop from beside or from upstream onto an underground entrance with two free tiles or more lands as in the game, a hand's first four stacks after 0, 1, 3 and 5 ticks; an output hand of such a drop carries `free_span`

- planning: balance ingredient transfers across imported splitter routes

- contracts: add narrow hand-items and hand-inputs stock detail modes, span-only run-length timetables and first-cycle stability checks
- contracts: `late_output_hands_check` is answered in every planning run with late output hands, over the proved repeat
- contracts: the `loss_feeds` answer member gives each supply-loss cut its pickups per inserter and the crafts in its last period
- generation: count each item quality separately when generating clocks
- build: apply static blacklist filters to supported belt pickups
- contracts: `machines[].use_recipe_quality` makes a recipe's items use its recipe quality
- contracts: configs accept `fluid_topology` for modeled molten setpoints
- contracts: stability responses include `fluid_balance` with fluid stock and craft counts per repeat
- planning: judge fluid stock, starvation and blocked payouts over two repeats of a clock
- generation: make clocks for supported legendary stack inserter pickups from turbo belt bends
- simulation: big mining drills can feed a turbo belt with stacks of four
- belts: support kept-fed front pickups from the last tile of a turbo belt with legendary stack inserters
- contracts: `sink.drop.front_end_position` accepts the recorded turbo belt drop and refuses other positions and tiers
- output lines: report a configured front drop before planning
- recording: retain every stack in long dead-end queues
- planning and simulation: lava foundries can count molten output while their stone uses the item inventory
- planning and simulation: fixed terminal fluid recipes use base-craft cycles and measure payouts directly
- output lines: runs install `output_lines`, with a config-only preflight of each drop, `runtime-refused` fallback records and an `output_lines` evidence member
- belts: every inserter and quality takes from a belt, admitted against game recordings
- belts: long-handed inserters support the remaining recorded pickups from moving turbo belts
- contracts: a config decodes `output_lines`, in full or as fallbacks alone, and is refused beside `output_belt`
- belts: a test replays the kept belt-join game recordings on the output belt's join model, tick for tick
- docs: added a contributor guide to host requests, simulator modules and recording order
- bindings: introduced an opt-in Rust simulator with a native Node add-on and browser WebAssembly binding [#940](https://github.com/abucnasty/clock-generator/pull/940)
- contracts: an entry of `inserter_clocks` carries `windows` where the inserter has several
- build: a drill can place into a rocket silo, alone or with a second drill or one inserter

### Changed

- planning: the texts of refusals name the period, its length and its parts
- contracts: a supply loss on one copy also stops between the hands of an item that a machine needs for one hand of its product; `planned_trials` counts these stops
- build: the workspace uses Rust edition 2024; the Node add-on uses `napi` 3.18 and `napi-derive` 3.9
- build: dev test builds optimize outside dependencies (`opt-level = 2`) with line-table debug info
- simulation: a machine's tick releases products once, finds its records by place and skips more settled asks
- simulation: a clock looks for its next window beside the last one, and a hand's update asks less of its machines
- simulation: a hand finds its belt stack once a pickup, and the channels a hand waits on are looked up once a run
- simulation: replay recurring warm-up windows for eligible single belt drills
- belts: reuse stack storage and compute output belt shifts between movement events
- contracts: verdict-only runs can omit the output-line hand trace
- simulation: a trial of a supply loss or an output blockage with no repeat stops once the build has held its output for 48,000 ticks (80,000 with a loss limit), in 8 to 40 periods

- recording: keep series as runs of equal values and write answers straight from the records
- execution: read exact certificate keys directly from an advanced world and hash state keys with FxHash
- simulation: a line of a shared lane moves only its own stacks, and a lane that stands still is passed over
- simulation: every inserter without the calibrated arm turns and extends its arm at every belt pickup, also in front of a belt and at a bend; one description of each place gives the distances, for a reach of one or two tiles
- simulation: the legendary stack inserter also turns and extends its arm in front of an underground entrance, at the dead end of a straight belt and beside an underground exit, as its recordings do
- contracts: a pickup at the upstream side of a right bend names its physical lines like every other bend; the form without lines and its capture version 3 are refused
- simulation: the unmirrored legendary stack inserter there takes two items, any hand, any belt stacks and any lane ends with the arm that turns and extends
- belts: every electric inserter in every quality takes from the last tile of a kept-fed straight turbo belt, with stacks of 4 and the hand of all the research
- contracts: a session keeps its 64 most recently used parsed configs; `jobSizes` counts a dropped config that is parsed again

- contracts: store machine recipes as a name and quality and qualify their item ingredients and products

- contracts: item names and qualities travel together in config, stock, run options and timeline responses

- contracts: a belt has exactly two lanes; `sink.drop.lane` may be left out, for a drop on either lane
- execution: distinguish discrete repeat states and support opt-in whole-bin judging and orbit-sized loss holds
- simulation: hold an empty hand while its producer’s fluid output is full
- build: the core builds with Rust 1.101.0
- execution: a run of the copies takes inserters that carry only fuel on the planner's control, each later copy on its twin's clock
- core: use IEEE minimum and maximum (libm) and ties-away rounding in place of the JavaScript-style helpers
- belts: compute pickup distance in Rust when an arm targets a stack
- core: grouped diagnostic options, world construction and selected plan results by responsibility
- execution: grouped preparation, repeat checks, loss trials and run results in dedicated modules
- world: grouped tick updates, belt behavior and recording in dedicated modules
- core: grouped game data, build construction and planning in dedicated modules
- core: group request and response contracts, serialization helpers, and session admission in dedicated modules
- world: gave inserter phases and machine statuses distinct one-byte types with their existing engine codes [#961](https://github.com/abucnasty/clock-generator/pull/961)
- storage: made vehicle and silo slot counts and limits unsigned; refused fractional transfers [#961](https://github.com/abucnasty/clock-generator/pull/961)
- core: shared typed request decoding, borrowed responses and typed repeat keys across both bindings [#960](https://github.com/abucnasty/clock-generator/pull/960)
- simulation: Node and browser workers generate clocks, check builds and record timelines, refusing unsupported runs [#959](https://github.com/abucnasty/clock-generator/pull/959)
- world: `ChestInput` is now `MachineInput`, and planner nodes that read what a machine holds take it instead of `InvKind`
- contracts: a feeder of a shared lane states `drop_items`, what it puts down at once; left out, it is the lane's stack size

### Fixed

- build: an inserter without filters from a car, tank, wagon or silo also brings what is put into it, not only what it holds at the start; a rocket silo's ingredient that comes this way is refused
- contracts: refuse `go_on_at` with `orbit_judging`, whose whole repeat can put several ends at one tick
- contracts: `go_on_at` may also ask a run after its recorded periods, up to the last tick of the repeat; such a run no longer gives an error
- planning: keep off the inserters of a machine the target gives no work, and share a container's items among the machines that place them
- planning: an inserter with enable windows from the config is no longer refused where no fuel or by-product clock could keep up
- simulation: an inserter on an output list and an input list that are told in one machine pass wakes with the outputs
- build: accept an infinity chest filter of count 0, which removes the item
- build: judge a pickup lane that states no lane end as a dead end, and give each open lane the lane end of its role
- planning: a build whose inserters pass an item around a ring of chests is planned and no longer overflows the stack; an inserter that only brings items back has no share
- planning: the refusal of an inserter onto a belt that only passes items around a ring says so
- planning: count a target that goes through a chest onto an export belt once, not again as an export of the belt
- simulation: mining drills that feed a chest or a belt act after the inserters and the machines, as those that feed a machine do
- simulation: of several mining drills at one full chest the one that has waited longest drops first, and at the start the last one in the config
- simulation: a full productivity bar gives a by-product of a fixed amount, and craft and bar ask room for that amount; before, its bonus was spread over the crafts
- simulation: a recycler stops, and takes no more items, when its next results might not fit, and holds the craft it has begun; before, it stopped with a whole stack of a result
- simulation: an inserter that waits at a container is in sleep, and a take or a drop there wakes it for the next tick
- simulation: at a car and a tank each take and each drop wakes every inserter that waits there, for items or for room
- simulation: an inserter that took a part of a hand from a container for a machine is also woken by that machine
- simulation: an inserter with an empty hand on its way back from a full car, tank, wagon or rocket silo shows its own work and then waits for source items; before, it showed waiting for space
- simulation: every product of a machine set to its recipe keeps ingredients out at its own output block; before, only the main product
- simulation: a craft starts whatever the output holds and waits finished, with all its products, until each has room; before, a full by-product kept it from starting
- simulation: a craft that waits for room keeps its bar full, and counts and pays its fluid when its products come out; before, it counted at once
- planning: a by-product inserter's window repeats before the by-product reaches its output block, where that is less than its stack
- planning: a by-product inserter's window repeats before more than one hand of the by-product builds up
- planning: results of a destroyed target that come too slowly for whole hands are refused in words for the user, naming the machine
- build: results placed into an infinity chest, or a buffer chest that cannot take them, are refused in words for the user
- build: an inserter with enable windows of its own is no outside supply of a repeated build, whatever chest it takes from
- planning: an inserter that fills a belt nothing takes from is refused in words for the user, naming the inserter, the item and the belt
- planning: an inserter that does not wait for a full hand may take several results of a machine out of its result target
- simulation: stacks land on occupied belts by the rule recorded in the game, for inserters, drills and feeders
- simulation: a front stack waits for a splitter's full priority output by the rule recorded in the game; side loads and drops cut the lane it counts
- simulation: that cut is at the game's place also on underground entrances, before turns and undergrounds, and with several side loads and drops close together
- simulation: a side load onto an underground entrance that ends a longer line of `output_belt` lands at the entrance; before, at the start of that line
- simulation: a drill that still holds a full drop does not mine
- simulation: an electric drill whose mining bar makes its first item while the belt has no room shows the wait in that tick
- belts: a drop beside or downstream of an underground exit lands 1/256 tile inside its half
- planning: a by-product inserter gets several windows in a period that no divisor fits
- recording: a raw record has room for every stack that drops can put on a lane
- simulation: a machine pays its bonus from 1e-6 seconds of recipe time below a full bar, and the bar keeps what it lacked; before, from 1e-9 of a craft
- simulation: a drill faster than one item a tick mines every whole mining time in its bar, in stepping and in the warm-up replay
- execution: loss trials count the watched exports of a fluid target from their inserters, not from machines
- simulation: a drill's bars move in the game's order of calculation, and a bonus rest of exactly 0.001 is dropped
- simulation: an arm that turns and extends turns 1e-6 turn an update further than its prototype's speed, as in the game
- simulation: a hand over the belt's tile whose stack is gone looks for the next one in the update after, at every place and no longer only at a bend; a hand beside the tile looks at once
- simulation: at a bend the positions of a lane share the quarter turn evenly, and a stack stands on whole 1/256 tiles
- simulation: an arm counts its angle in whole parts of a turn, and is at its drop when less than one update is left on both movements
- simulation: a hand that is not full does not leave while it goes for a stack
- simulation: the energy an inserter uses standing still adds to what its arm can use in an update
- simulation: the calibrated arm of the legendary stack inserter stays with the stack it goes for
- build: every recorded belt pickup runs
- execution: record export-belt filler transfers when `record_histories` is false so `export_shortfalls` matches histories-on runs
- execution: count output transfers for non-orbit repeat stability checks when `record_histories` is false
- planning: inserter controls cover belt-fed fuel, carried by-products, chest-fed self ingredients and products productivity ignores in part
- simulation: the machine pass holds its notices and delivers input notices last-visited machine first, then output notices first-visited machine first, preserving each machine's notice order
- contracts: a partial copy's loss trial is judged at its share of the full copy's output (`part`); groups not judged give `copies_not_judged_reasons`
- build: an empty belt lane holds no item (`Lane.item` is `None`), so it is never looked up in the game data
- planning: the cycle of destroyed items counts the hand of every machine's inserter
- game data: a missing item's error names the item's English name and its quality
- recording: accept exact and mismatched periods and list entities and simultaneous events by copy
- planning: give single-swing fractional machine-to-machine inputs a two-tick enable window
- planning: a by-product's clock keeps a whole number of ticks where rounding of the speed took one
- build: name blacklisted steel chest feeds that deliver no items
- recording: correct the drill waiting state in the game timeline
- recording: retain every stack on open belt lanes
- planning: an inserter from an infinity chest into a container gets its control also when others take from that chest
- planning: an inserter from a container that can run out into another gets its control also when others take from it
- simulation: a caster with an unwired plate arm crafts from the connected fluid stock
- simulation: align craft starts and refills for machines fed directly by drills
- simulation: drill drops into machines use the configured stop margin and default to 64 items
- planning: ratios of hands, export belt demand and output swings stay exact fractions up to the period
- planning: made targets share whole output hands by machine speed and report cycle limits
- planning: a part of the period that is too long with whole swings reaches the duration check for count backoff
- execution: check sampled recovery on complete output counter cycles and report each copy's counts
- planning: an inserter with a drop spot takes its hand and drop time from the lane of the spot
- belts: inserters other than the stack inserter place one item a drop at the belt's ticks
- simulation: a burner lights the next fuel item in the update that empties the last one
- simulation: a burner has no energy tolerance, so what rounding leaves of its fuel finishes a craft
- simulation: an inserter at a bend searches the preferred lane from its first grab on
- planning: a belt lane without an item no longer refuses a fluid setpoint with copies
- planning: the insertion time of a machine ends at the amount of its main product at which the simulated machine stops taking ingredients
- simulation: a hand with part of a load takes only more of its item from an infinity chest, and adding another item to a hand is an assertion
- belts: close stacks on an output belt move apart again on lanes whose split places are recorded
- simulation: the output of a made target counts only that item where an output inserter carries others too
- simulation: an export belt's item is judged by its own count, also where an output inserter puts it there beside the target
- contracts: each of the `exports` of `phase_crossings` gives `filler_ids` and `item`; the stock detail "hands" gives the held items of inserters whose drops are counted by item

### Removed

- contracts: the run options `short_period`, with the short transfer plan it asked for, and `certify_repeat`
- bindings: the Node call `runJobBatch` and its setting `CORE_BATCH_THREADS`
- contracts: a config's `overrides.ignored_lcm_ingredients` is refused; `overrides.lcm` only sets how many equal parts the planner gives the period
- contracts: remove the unsent run options `planning_key_counts`, `growing_control_key` and `read_tick_span`
