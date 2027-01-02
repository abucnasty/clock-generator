# Moves

A pull request that changes a record file (a file in this folder) adds an entry at the top of this file, newest first: its title and the pull
request number, then one line for each moved job (the job key as in the file name) with what moved and why. A job whose clock got worse (the verdict
lower, a lost hold, a lower rate, more wake-ups a minute; CONTRIBUTING.md, "The record of the blast jobs") must be named here, and says why it is accepted. Many jobs that move for one reason may share
a line that names the reason and lists the jobs. A pull request that moves no record needs no entry.

CI checks this file: the "Rec summary" fails when a selected clock got worse than in the base and its job key is not in the lines the pull
request adds to this file.

## fix: check every product by the sum over its output belts

- config-IRON_GEAR_WHEEL_AND_IRON_STICK_DIRECT, config-INSERTER_AND_TRANSPORT_BELT_SIDELOADED: new jobs, the two sample builds with two products. Each has a check that both products leave at their stated rates.
- No existing job moved.

## feature: plan Backward Scheduling with and without output turns (#1797)

Backward Scheduling now plans both with output inserters taking turns and without, offering up to six clocks from each way and each distinct clock once. 26 of the 106 record jobs move: 14 select a clock planned without output turns at the same or fewer wakeups a minute and the same period, verdict and rate, and 12 only list further Backward Scheduling clocks with the same selected clock. No selected clock got worse, and no clock of another strategy moved.

Selected clock, wakeups a minute and period, stable before and after:

- config-ADVANCED_CIRCUIT_230: `backward_scheduling` -> `backward_scheduling_7`, 0 -> 0 wakeups a minute, period 6336 ticks (fewer signals and combinators from planning without output turns)
- config-ADVANCED_CIRCUIT_240, variants-ADVANCED_CIRCUIT_240_BACKED_UP: `backward_scheduling` -> `backward_scheduling_7`, 0 -> 0 wakeups a minute, period 264 ticks (fewer signals and combinators from planning without output turns)
- config-IRON_ORE_VOIDER_400_EXACT_SPEED: `backward_scheduling_4` -> `backward_scheduling_10`, 0 -> 0 wakeups a minute, period 144 ticks (fewer signals and combinators from planning without output turns)
- config-IRON_PLATE_80_CAR_CHEST: `backward_scheduling_2` -> `backward_scheduling_7`, 0 -> 0 wakeups a minute, period 72 ticks (fewer signals and combinators from planning without output turns)
- config-LDS_240: `backward_scheduling` -> `backward_scheduling_7`, 0 -> 0 wakeups a minute, period 384 ticks (fewer signals and combinators from planning without output turns)
- config-LITHIUM_PLATE_80_SILO_CHEST: `backward_scheduling` -> `backward_scheduling_8`, 0 -> 0 wakeups a minute, period 1080 ticks (fewer signals and combinators from planning without output turns)
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT: `backward_scheduling` -> `backward_scheduling_7`, 0 -> 0 wakeups a minute, period 288 ticks (fewer signals and combinators from planning without output turns)
- config-MILITARY_SCIENCE_240: `backward_scheduling` -> `backward_scheduling_7`, 90 -> 90 wakeups a minute, period 160 ticks (fewer signals and combinators from planning without output turns)
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: `backward_scheduling_3` -> `backward_scheduling_7`, 13.636 -> 13.636 wakeups a minute, period 528 ticks (fewer signals and combinators from planning without output turns)
- config-UTILITY_SCIENCE_320_METERED_TAKERS: `backward_scheduling` -> `backward_scheduling_7`, 564.583 -> 400 wakeups a minute, period 5184 ticks (fewer wakeups from planning without output turns)
- variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN: `backward_scheduling_6` -> `backward_scheduling_7`, 0 -> 0 wakeups a minute, period 1936 ticks (fewer signals and combinators from planning without output turns)
- variants-SUPERCAPACITOR_960_11_WITNESS: `backward_scheduling` -> `backward_scheduling_7`, 556.07 -> 535.151 wakeups a minute, period 10648 ticks (fewer wakeups from planning without output turns)
- Only further clocks of Backward Scheduling in the list, the same selected clock: config-ACCUMULATOR_320, config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER, config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, config-GRENADE_240_FILLS_BELT_EXACTLY, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-IRON_BACTERIA_380_CULTIVATION, config-IRON_ORE_VOIDER_400_OVERBEACONED, config-ROCKET_FUEL_60, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP

## perf: pre-shorten clocks and skip composition at zero wakeups (#1721)

Before Coordinated Sources runs, the generator now shortens the enable windows of the best stable clock made so far and defers Coordinated Sources when a checked top-tier clock already has 0 wakeups (still available through `overrides.search_for_fewer_wake_ups` and Search deeper). The displaced-clock step now also runs after the neighbour clocks step so it compares against the final winner on every ranking key. Five record files change against `master`: four select a better clock at 0 wakeups and one omits a non-selected Coordinated Sources clock with more wakeups. No selected clock got worse, and no verdict, proof or rate moved.

- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK and variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP: selected `coordinated_sources` -> `round_robin_polling_swings_6`, 0 -> 0 wakeups a minute, 275 -> 250 signals a minute (one copy), 10 -> 9 combinators, the same period of 72 ticks and the same recovery of 216 ticks (3 window cycles, 6 on copies), proved. Pre-shortening reaches 0 wakeups on `round_robin_polling_swings_6` and defers Coordinated Sources.
- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY and variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP: selected `coordinated_sources` -> `time_study_windows` against `master` (81.818 -> 0 wakeups a minute, 92.05 signals a minute, 9 combinators, proved; `time_study_windows` was already selected on `feature/editable-layout`). Non-selected `coordinated_sources` (81.818 wakeups, 9 combinators) is deferred because pre-shortening already reaches 0 wakeups.
- config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT: `time_study_windows` stays selected at 0 wakeups a minute, 53.57 signals a minute, 7 combinators. Non-selected `coordinated_sources` (32.143 wakeups, 6 combinators) is deferred because `time_study_windows` already reaches 0 wakeups, and comes back with `overrides.search_for_fewer_wake_ups` or Search deeper.

## feature: clock mining drills that fill a machine in Backward Scheduling (#1722)

Mining drills that fill a machine directly now receive evenly spaced enable windows in Backward Scheduling instead of staying always enabled. Five recorded builds move, all four that select Backward Scheduling keep the same selected clock, verdict, rate, wake-ups and recovery, and no clock of another strategy changes.

- config-ELECTRIC_FURNACE_20: `backward_scheduling_2` stays selected (stable, 20/s, 0 wakeups/min, 864 ticks, recovery 864 ticks, signals 150 -> 200/min, deciders 4 -> 6); drills 1, 2 and 3 enabled 12, 18 and 18 ticks a period in 6 enable windows
- config-GRENADE_240_FILLS_BELT_EXACTLY: `backward_scheduling` stays selected (stable, 240/s, 7.67 wakeups/min, 3584 ticks, recovery 3584 ticks, signals 132.9 -> 162.0/min, deciders 4 -> 5); drills 1 to 4 enabled 87 ticks a period in 29 enable windows on one shared decider
- config-PRODUCTION_SCIENCE_120_TWO_BELTS, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP: `backward_scheduling` stays selected (stable, 120/s, 0 wakeups/min, 336 ticks, recovery 1680 ticks, signals 278.6 -> 321.4/min, deciders 4 -> 5); drill 1 enabled 8 ticks a period in 4 enable windows
- config-STONE_BRICK_120_DRILL_DIRECT_INSERT: `takt_batches_observed` stays selected; `backward_scheduling` and `backward_scheduling_2` stay stable (120/s, 0 wakeups/min, 72 ticks, recovery 72 ticks, signals 150 -> 200/min, deciders 1 -> 2) with drill 1 enabled 2 ticks a period in 1 enable window

## feature: list and rank the clocks of Backward Scheduling (#1698)

Every generation of a build that makes an item now also runs Backward Scheduling, as its last step, and lists and ranks its clocks with the others. 58 of the 106 builds select one of them. No verdict and no rate of a selected clock got worse and no clock got more wakeups. No clock of another strategy moved.

Selected clock, wakeups a minute and period, stable before and after:

- blocked-blocked-output-turbo-stack-1: `coordinated_sources` -> `backward_scheduling`, 0 -> 0 wakeups a minute, period 192 ticks
- blocked-blocked-output-turbo-stack-3: `phase_shifted_batch` -> `backward_scheduling`, 2.5 -> 0 wakeups a minute, period 1440 ticks
- config-ACCUMULATOR_320: `coordinated_sources` -> `backward_scheduling`, 44.444 -> 0 wakeups a minute, period 972 -> 486 ticks
- config-ADVANCED_CIRCUIT_230: `pitch_pickups_subtick` -> `backward_scheduling`, 59.993 -> 0 wakeups a minute, period 12672 -> 6336 ticks
- config-ADVANCED_CIRCUIT_240, variants-ADVANCED_CIRCUIT_240_BACKED_UP: `coordinated_sources` -> `backward_scheduling`, 368.182 -> 0 wakeups a minute, period 528 -> 264 ticks
- config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER: `takt_batches_observed` -> `backward_scheduling`, 0 -> 0 wakeups a minute, period 144 ticks
- config-AUTOMATION_SCIENCE_240: `coordinated_sources` -> `backward_scheduling`, 70 -> 0 wakeups a minute, period 72 ticks
- config-ELECTRIC_FURNACE_20: `takt_batches_observed` -> `backward_scheduling_2`, 4.167 -> 0 wakeups a minute, period 864 ticks
- config-ELECTROMAGNETIC_SCIENCE_330: `takt_batches_observed` -> `backward_scheduling_3`, 68.182 -> 9.588 wakeups a minute, period 2112 -> 5632 ticks
- config-ELECTROMAGNETIC_SCIENCE_480: `takt_batches` -> `backward_scheduling`, 1,800 -> 0 wakeups a minute, period 352 ticks
- config-ELECTRONIC_CIRCUIT_2_BELT_CHEST: `takt_batches_observed` -> `backward_scheduling`, 67.5 -> 7.5 wakeups a minute, period 480 ticks
- config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END: `time_study_windows` -> `backward_scheduling`, 60 -> 7.5 wakeups a minute, period 480 ticks
- config-GRENADE_240_FILLS_BELT_EXACTLY: `coordinated_sources` -> `backward_scheduling`, 127.768 -> 7.67 wakeups a minute, period 112 -> 3584 ticks
- config-IRON_BACTERIA_380_CULTIVATION: `time_study_windows_subtick` -> `backward_scheduling_2`, 358.193 -> 0 wakeups a minute, period 1728 ticks
- config-IRON_ORE_VOIDER_400_EXACT_SPEED: `time_division_windows` -> `backward_scheduling_4`, 1,050 -> 0 wakeups a minute, period 144 ticks
- config-IRON_ORE_VOIDER_400_OVERBEACONED: `coordinated_sources` -> `backward_scheduling_4`, 250 -> 0 wakeups a minute, period 144 ticks
- config-IRON_PLATE_80_CAR_CHEST: `coordinated_sources` -> `backward_scheduling_2`, 49.375 -> 0 wakeups a minute, period 144 -> 72 ticks
- config-LDS_240: `coordinated_sources` -> `backward_scheduling`, 75 -> 0 wakeups a minute, period 384 ticks
- config-LITHIUM_PLATE_80_SILO_CHEST: `coordinated_sources` -> `backward_scheduling`, 3.333 -> 0 wakeups a minute, period 1080 ticks
- config-LOGISTIC_SCIENCE_240: `takt_batches_observed` -> `backward_scheduling`, 20.455 -> 0 wakeups a minute, period 176 -> 88 ticks
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT: `coordinated_sources` -> `backward_scheduling`, 12.5 -> 0 wakeups a minute, period 576 -> 288 ticks
- config-METALLURGIC_SCIENCE_45: `time_study_windows_lcm_5_subtick` -> `backward_scheduling`, 484.875 -> 0 wakeups a minute, period 640 -> 1600 ticks
- config-MILITARY_SCIENCE_240: `coordinated_sources` -> `backward_scheduling`, 270 -> 90 wakeups a minute, period 80 -> 160 ticks
- config-PROCESSING_UNIT_15_CHEST_FED: `euclidean_swings` -> `backward_scheduling`, 56.25 -> 0.879 wakeups a minute, period 384 -> 4096 ticks
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: `coordinated_sources` -> `backward_scheduling_3`, 2,276.25 -> 13.636 wakeups a minute, period 24 -> 528 ticks
- config-PRODUCTION_SCIENCE_120_TWO_BELTS, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP: `coordinated_sources` -> `backward_scheduling`, 10.714 -> 0 wakeups a minute, period 336 ticks
- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN: `coordinated_sources` -> `backward_scheduling_3`, 506.25 -> 4.959 wakeups a minute, period 72 -> 26136 ticks
- config-ROCKET_FUEL_60: `takt_batches_observed` -> `backward_scheduling_2`, 453.164 -> 323.789 wakeups a minute, period 128 ticks
- config-STEEL_PLATE_26_WAGON_CHEST, variants-STEEL_HUB_26_CONTAINER_OUTPUT: `takt_batches_observed_swings_1_lcm_24_subtick` -> `backward_scheduling`, 145.058 -> 0 wakeups a minute, period 11520 -> 5760 ticks
- config-STONE_BRICK_HALF_DRILL_BELT: `coordinated_sources` -> `backward_scheduling`, 2.308 -> 0 wakeups a minute, period 2880 -> 960 ticks
- config-UTILITY_SCIENCE_320_METERED_TAKERS: `coordinated_sources` -> `backward_scheduling`, 957.639 -> 564.583 wakeups a minute, period 324 -> 5184 ticks
- containers-container-car-mixed, containers-container-tank-mixed, containers-container-wagon-legendary-mixed: `takt_batches_observed_swings_1_lcm_2` -> `backward_scheduling`, 18.7 -> 1.172 wakeups a minute, period 384 -> 6144 ticks
- front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-backed-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-backed, pickup-electromagnetic-turbo-underground-exit-moving: `takt_batches_swings_1` -> `backward_scheduling`, 81.818 -> 0 wakeups a minute, period 352 ticks
- pickup-same-item-turbo-straight-belt-backed, pickup-same-item-turbo-straight-belt-moving, pickup-same-item-turbo-underground-entrance-backed, pickup-same-item-turbo-underground-entrance-moving, pickup-same-item-turbo-underground-exit-backed, pickup-same-item-turbo-underground-exit-moving: `takt_batches_observed` -> `backward_scheduling`, 22.5 -> 2.109 wakeups a minute, period 160 -> 5120 ticks
- variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN: `euclidean_swings` -> `backward_scheduling_6`, 2,396.901 -> 0 wakeups a minute, period 1936 ticks
- variants-IRON_GEAR_WHEEL_BULK_TWO_PLATE_HANDS: `takt_batches_observed` -> `backward_scheduling`, 22.5 -> 7.5 wakeups a minute, period 480 ticks
- variants-SUPERCAPACITOR_960_11_WITNESS: `takt_batches_observed_witness` -> `backward_scheduling`, 4,769.319 -> 556.07 wakeups a minute, period 10648 ticks
- variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING: `euclidean_swings` (no recovery) -> `backward_scheduling` (stable), 0 -> 0 wakeups a minute, period 72 ticks. The first stable clock of this build
- Only clocks of Backward Scheduling more in the list, the same selected clock: blocked-blocked-output-turbo-stack-2, blocked-blocked-output-turbo-stack-4, config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, config-COPPER_CABLE_FAST, config-ELECTRONIC_CIRCUIT_LONG_HANDED, config-FLYING_ROBOT_FRAME_80, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-IRON_GEAR_WHEEL_BULK, config-STONE_BRICK_120_DRILL_DIRECT_INSERT, config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT, config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN, containers-container-wagon-filtered, containers-container-wagon-legendary, containers-container-wagon-normal, front-front-entrance-turbo-mirrored-backed-different-items, front-front-entrance-turbo-mirrored-backed-same-item, front-front-entrance-turbo-mirrored-moving-different-items, front-front-entrance-turbo-mirrored-moving-same-item, front-front-entrance-turbo-unmirrored-backed-different-items, front-front-entrance-turbo-unmirrored-backed-same-item, front-front-entrance-turbo-unmirrored-moving-different-items, front-front-entrance-turbo-unmirrored-moving-same-item, overhood-over-hood-turbo-mirrored-backed-different-items, overhood-over-hood-turbo-mirrored-backed-same-item, overhood-over-hood-turbo-mirrored-moving-different-items, overhood-over-hood-turbo-mirrored-moving-same-item, overhood-over-hood-turbo-unmirrored-backed-different-items, overhood-over-hood-turbo-unmirrored-backed-same-item, overhood-over-hood-turbo-unmirrored-moving-different-items, overhood-over-hood-turbo-unmirrored-moving-same-item, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-COPPER_CABLE_FAST_PROOF_PHASES, variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP

## feature: shorten the clock that Coordinated Sources displaced

The generator shortened the enable windows of the selected clock only. Where that clock is one of Coordinated Sources, it now also shortens the clock that was best before Coordinated Sources ran, and selects it where it has fewer wakeups. One build, with its variant, selects another clock. No clock got worse, and no verdict and no rate moved.

- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY and variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP: selected `coordinated_sources` -> `time_study_windows`, 81.818 -> 0 wakeups a minute, stable at 43.636 a second, the same period of 352 ticks. Both clocks have 81.818 before the windows are shortened. Those of Coordinated Sources cannot be shortened, those of the other clock can. `coordinated_sources` stays in the list as it was.
- config-MILITARY_SCIENCE_240: only a clock that is not selected: `round_robin_polling` 765 -> 360 wakeups a minute, stable. It was the best clock before Coordinated Sources, and it is shortened now. `coordinated_sources` stays selected with 270.

## feature: plan one of several equal copies and check its clock on the whole build

Where a build is several equal copies written out one by one, the generator now also plans one copy, puts its clocks on every copy and checks each on the whole build. One recorded build is written that way and lists one clock more. No selected clock and no verdict moved.

- config-ELECTROMAGNETIC_SCIENCE_480: only a clock that is not selected: `takt_batches_swings_1_copies` comes (no recovery, 480 a second, 1,309.091 wakeups a minute). `takt_batches` stays selected with the same windows.

## fix: state the underground entrances of the military sample as built

The sample counted the underground entrances of its two shared belts from the inserter that brings the grenades, two tiles before the first inserter that takes from the belt. It now counts them from that first inserter, as its blueprint has them. No clock, verdict, rate or wakeups moved.

- config-MILITARY_SCIENCE_240: `config_sha256` only

## feature: search with Pitch Pickups also when a stable clock is found

Pitch Pickups now runs also where a clock made without a search is stable, unless that clock has no wakeups, or the primary period is one of whole ticks so long that the long run cannot count the wakeups of a clock. One build selects another clock. No verdict and no rate of a selected clock moved, and no clock got more wakeups.

- config-LDS_240: `coordinated_sources` stays selected and gets other windows, 225 -> 75 wakeups a minute, period 96 -> 384 ticks, stable at 240 a second. It now takes windows from the Pitch Pickups clock, which was not made before (stable, 234.375 wakeups a minute).
- Only a `pitch_pickups` clock more in the list, the same selected clock: blocked-blocked-output-turbo-stack-1, config-ADVANCED_CIRCUIT_240, config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, config-ELECTRIC_FURNACE_20, config-ELECTROMAGNETIC_SCIENCE_480, config-ELECTRONIC_CIRCUIT_2_BELT_CHEST, config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END, config-GRENADE_240_FILLS_BELT_EXACTLY, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-LITHIUM_PLATE_80_SILO_CHEST, config-LOGISTIC_SCIENCE_240, config-LOGISTIC_SCIENCE_240_DIRECT_INSERT, config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT, front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-unmirrored-backed-different-items, pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-exit-backed, variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP

## fix: check Euclidean Swings on its planned output swings in every check (#1630)

Euclidean Swings can plan a number of output swings that is not whole. The checks before the selection used the rounded number, so on some periods they ran another period than the clock's. Now they use the planned number. No selected clock and no verdict moved.

- config-ADVANCED_CIRCUIT_230: only a clock that is not selected: `euclidean_swings_subtick`, unstable before and after, 119.779 -> 114.909 a second, and with it its `results_sha256`. It plans 3.4375 output swings, and its rate was measured on 3.

## fix: find a clock for more machines of unequal speed

Where machines of unequal speed make one item and no clock so far is stable, the generator now tries up to three more clocks. One build has such machines. Its selected clock did not move.

- variants-SUPERCAPACITOR_960_11_WITNESS: only a clock that is not selected: `takt_batches_observed_exact_hands` comes (unstable, 75.312 a second). The other clocks are the same.

## fix: give machines of unequal speed output swings that hold

The planner opened the output inserters of all machines of one recipe at the same interval, also where the machines work at different speeds. Now a machine whose share of the output differs, and which cannot hold that share, gets an interval of its own. One build has such machines. Its selected clock did not move.

- variants-SUPERCAPACITOR_960_11_WITNESS: only two clocks that are not selected, both unstable before and after: `takt_batches_observed` 74.801 -> 76.905 a second, `takt_batches_observed_swings_1` 74.831 -> 77.295 a second

## fix: ask each inserter only for the items it brings into a container (#1600)

Where two inserters bring different items into one container, the plan counted the hands of each as if it brought all the items. Now each inserter is asked only for its own items. In five builds this halves the period of the plan, and most of the strategies make their clocks on the shorter period. The generator also offers a clock on twice that period, which is the period from before. The selected clock of each build keeps its windows, period, rate, verdict and wakeups a minute, and gets a new id.

- config-STEEL_PLATE_26_WAGON_CHEST and variants-STEEL_HUB_26_CONTAINER_OUTPUT: selected `takt_batches_observed_swings_1_subtick` -> `takt_batches_observed_swings_1_lcm_24_subtick`, 145.058 wakeups a minute, stable at 26 a second. Its `results_sha256` is new, because an insight now gives 20 hands of iron ore a period, not 10; the simulated run is the same. Not selected: `takt_batches_observed_swings_1_subtick` 145.058 -> 179.093 and `takt_batches_observed_subtick` 1,010.503 -> 1,015.556 wakeups a minute, both stable. `takt_batches_observed_swings_2_subtick` and `takt_batches_observed_swings_6_subtick` stay unstable, 23.417 -> 23.333 and 15.583 -> 17.333 a second. `takt_batches_observed_swings_4_subtick` (unstable) goes. `takt_batches_observed_swings_7_subtick` (unstable) and `time_study_windows_subtick` (stable, 1,470.647) come.
- containers-container-car-mixed, containers-container-tank-mixed and containers-container-wagon-legendary-mixed: selected `takt_batches_observed` -> `takt_batches_observed_swings_1_lcm_2`, 18.70 wakeups a minute, stable at 5 a second. Not selected: `takt_batches_observed` 18.70 -> 18.75 and `time_study_windows` 154.089, 154.089 and 206.25 -> 18.75, all stable. `time_division_windows` stays unstable, 2.5 -> 3 a second. `phase_shifted_batch` (stable, 18.70) goes.

## fix: let the inserter wired last to a decider act first

Of two inserters on one decider that switch on in the same tick, the simulator let the one with the lower number act first. Now the one that is wired last to the decider's output acts first, as in the game. The count of the wakeups follows the same order, also at chests, wagons and other containers. One build selects another clock. No verdict, no rate and no other selected clock moved.

- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT and variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: `coordinated_sources` stays selected and gets other windows, 2,261.25 -> 2,276.25 wakeups a minute, stable at 80 a second. In the new order one trial of the search holds that did not hold before, and the search goes on from there. Before the windows are shortened the new clock has fewer wakeups (3,298 against 3,518), after that 0.7 % more. It is accepted because the old clock was found with an order that the game does not have. In the game the new clock holds 80 a second and recovers from a plastic cut and a blocked output.
- Only `results_sha256`: config-ACCUMULATOR_320, config-ADVANCED_CIRCUIT_240, config-AGRICULTURAL_SCIENCE_250, config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, config-ELECTROMAGNETIC_SCIENCE_330, config-GRENADE_240_FILLS_BELT_EXACTLY, config-IRON_BACTERIA_380_CULTIVATION, config-IRON_ORE_VOIDER_400_EXACT_SPEED, config-IRON_ORE_VOIDER_400_OVERBEACONED, config-IRON_PLATE_80_CAR_CHEST, config-LDS_240, config-LITHIUM_PLATE_80_SILO_CHEST, config-LOGISTIC_SCIENCE_240_DIRECT_INSERT, config-MILITARY_SCIENCE_240, config-ROCKET_FUEL_60, config-UTILITY_SCIENCE_320_METERED_TAKERS, config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN, variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP, variants-SUPERCAPACITOR_960_11_WITNESS. The hash covers what each inserter takes and its place in the wiring order. In the jobs that were looked at, inserters that share a decider swap their parts. The other jobs were not looked at one by one.

## fix: use the item's hand size, count drill signals, replace blacklists

The signals a minute of a clock left out the drills that feed a machine or a belt. Now they count each time a window of these drills opens. The assessment of a clock holds this figure, so the clocks of five builds with such drills have a new `results_sha256`. No selected clock moved, and the clock hash, the windows, the verdict, the rate and the wakeups of every clock are the same. The signals of the selected clock:

- config-ELECTRIC_FURNACE_20: 150 -> 262.5 a minute
- config-GRENADE_240_FILLS_BELT_EXACTLY: 160.714 -> 225 a minute
- config-PRODUCTION_SCIENCE_120_TWO_BELTS: 182.143 -> 246.429 a minute
- config-STONE_BRICK_120_DRILL_DIRECT_INSERT: 25 -> 75 a minute
- variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP: 182.143 -> 246.429 a minute

## fix: count wakeups in the order in which inserters switch on (#1585)

Of two inserters that switch on in the same tick at a machine, the count always took the other one first. Now it takes the order from the simulator, so it no longer misses the wakeups that the later one causes. Every count that moved on an unchanged clock rose. The verdict and the rate of each selected clock are the same, and each of them holds.

- config-ACCUMULATOR_320: selected coordinated_sources with other windows, wakeups 0 -> 44.444 a minute; the old clock really has 88.889, so the step that narrows the windows runs now and halves that. The other clock time_division_windows 888.889 -> 918.519
- blocked-blocked-output-turbo-stack-1: selected takt_batches -> coordinated_sources, wakeups 0 -> 0 a minute; the old clock really has 18.75, so the further searches run now. They add takt_batches_observed and time_study_windows (18.75 each) and coordinated_sources, and takt_batches is no longer listed. The other clock time_division_windows 0 -> 18.75
- variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN: the same selected clock, wakeups 2387.603 -> 2396.901 a minute; the simulator has 2419.215
- variants-SUPERCAPACITOR_960_11_WITNESS: the same selected clock, wakeups 4690.967 -> 4769.319 a minute; the simulator has 4795.563
- Only clocks that are not selected, the same as before with more wakeups: blocked-blocked-output-turbo-stack-2, blocked-blocked-output-turbo-stack-4, config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, config-ELECTROMAGNETIC_SCIENCE_480, config-IRON_BACTERIA_380_CULTIVATION, config-MILITARY_SCIENCE_240, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, config-STEEL_PLATE_26_WAGON_CHEST, config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT, front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-unmirrored-backed-different-items, pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-exit-backed, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-STEEL_HUB_26_CONTAINER_OUTPUT

## chore: keep a change of wording out of the record

The results hashes of a record file no longer cover the texts that users read, so a change of wording alone no longer moves a record file. README.md, "What is a text", names the texts. The files have a new format number for it. No selected clock moved, and the clock hash, the windows, the verdict, the rate and the wakeups of all 524 clocks are the same.

- All 106 jobs: only `format` and the `results_sha256` of each clock, by the new way to make the hash.
- fluid-iron-sweep-110-standard-plate-arm and variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING: also `job_results_sha256`, since it no longer covers the words that say why the build is not stable.

## fix: use the words of the glossary in the last old texts (#1571)

The description of a clock says "Made for input lanes with a dead end." where it said "Made for a backed-up belt." The results hash of a clock covers its description. So 319 clocks in 57 jobs have a new `results_sha256`, and no selected clock moved. The clock hash, the windows, the verdict, the rate and the wakeups of every clock are the same.

- Only `results_sha256`, by the new words: config-ADVANCED_CIRCUIT_230, config-ADVANCED_CIRCUIT_240, config-AGRICULTURAL_SCIENCE_250, config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER, config-AUTOMATION_SCIENCE_240, config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, config-COPPER_CABLE_FAST, config-ELECTRIC_FURNACE_20, config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED, config-ELECTROMAGNETIC_SCIENCE_330, config-ELECTROMAGNETIC_SCIENCE_480, config-ELECTRONIC_CIRCUIT_2_BELT_CHEST, config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END, config-ELECTRONIC_CIRCUIT_LONG_HANDED, config-FLYING_ROBOT_FRAME_80, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-IRON_GEAR_WHEEL_BULK, config-LDS_240, config-LOGISTIC_SCIENCE_240, config-LOGISTIC_SCIENCE_240_DIRECT_INSERT, config-METALLURGIC_SCIENCE_45, config-MILITARY_SCIENCE_240, config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, config-PRODUCTION_SCIENCE_120_TWO_BELTS, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, config-STONE_BRICK_HALF_DRILL_BELT, config-UTILITY_SCIENCE_120, config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT, config-UTILITY_SCIENCE_320_METERED_TAKERS, config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN, front-front-entrance-turbo-mirrored-backed-different-items, front-front-entrance-turbo-mirrored-backed-same-item, front-front-entrance-turbo-unmirrored-backed-different-items, front-front-entrance-turbo-unmirrored-backed-same-item, front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-unmirrored-backed-different-items, overhood-over-hood-turbo-mirrored-backed-different-items, overhood-over-hood-turbo-mirrored-backed-same-item, overhood-over-hood-turbo-unmirrored-backed-different-items, overhood-over-hood-turbo-unmirrored-backed-same-item, pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-exit-backed, pickup-same-item-turbo-straight-belt-backed, pickup-same-item-turbo-underground-entrance-backed, pickup-same-item-turbo-underground-exit-backed, variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN, variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-COPPER_CABLE_FAST_PROOF_PHASES, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-IRON_GEAR_WHEEL_BULK_TWO_PLATE_HANDS, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP, variants-SUPERCAPACITOR_960_11_WITNESS.

## feature: name the period of a clock and its output swings in a row (#1557)

The names, the descriptions and the other texts of the clocks have new words. The results hash of a clock covers its texts. So all 106 jobs have a new `results_sha256` for each of their 524 clocks, and no selected clock moved. The clock hash, the windows, the verdict, the rate and the wakeups of every clock are the same.

- All 106 jobs: only `results_sha256`, by the new words.
- fluid-iron-sweep-110-standard-plate-arm and variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING: also `job_results_sha256`, since it covers the text that says why the build is not stable, and that text has the new words.

## fix: count the wakeups by results before those by craft starts

Of the inserters that machines wake in one tick, the simulator updates those that a result woke before those that a craft start or a fuel item woke. The count of the wakeups took them as woken together, so it counted some wakeups that are none. 23 of the 524 listed clocks now have fewer wakeups a minute, and none has more. One job selects another clock; every other clock keeps its windows, and every list keeps its order.

- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: `coordinated_sources` stays selected and gets other windows at inserters 6, 7 and 11, 1,470.375 -> 1,442.25 wakeups a minute, stable at the same rate. With the new count the clock from before has 1,454.625, so the new clock has 0.85 % fewer. In the game the new clock holds 240 a second and recovers from an accumulator cut, an output block and a superconductor cut, on all five copies. For ten of the twelve inserters of each copy, one minute in the game has 1,173.3 wakeups on average over the five copies, and the clock from before has 1,207.3. The two inserters at the recycler are not compared, because the recording does not hold them. It is an assumption, not traced, that the search ends at another clock because it compares its steps by these counts. `round_robin_polling_shorter_window_cycle`, not selected, keeps its windows, 2,130.75 -> 2,077.875.
- config-ADVANCED_CIRCUIT_240 and variants-ADVANCED_CIRCUIT_240_BACKED_UP: the same selected clock, 381.818 -> 368.182 wakeups a minute; a clock not selected 1,200 -> 1,172.727.
- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN: the same selected clock, 508.75 -> 506.25 wakeups a minute; two clocks not selected also have fewer.
- config-AGRICULTURAL_SCIENCE_250: the same selected clock, 2,361.15 -> 2,359.8 wakeups a minute; four clocks not selected also have fewer.
- variants-SUPERCAPACITOR_960_11_WITNESS: the same selected clock, 4,697.559 -> 4,690.967 wakeups a minute.
- config-UTILITY_SCIENCE_320_METERED_TAKERS: `round_robin_polling_metered_takers`, not selected, 3,895.833 -> 3,251.389 wakeups a minute. Seven inserters at its belts were counted as woken again by a take that comes before their own update.
- config-ACCUMULATOR_320, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-METALLURGIC_SCIENCE_45, config-MILITARY_SCIENCE_240, variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP: clocks not selected have up to 1.7 % fewer wakeups a minute.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP, config-IRON_BACTERIA_380_CULTIVATION: `results_sha256` of one clock only, in the first two the selected one.

## fix: choose the clock by its wakeups after the windows are shortened

After it shortens the enable windows of the selected clock, the generator also shortens a few similar clocks of Coordinated Sources and takes the one with the fewest wakeups that passes the same checks. Seven jobs select another clock. Each has fewer wakeups a minute, is stable and keeps its rate. In each, one source got another setting. No other clock moved.

- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT and variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: `coordinated_sources` stays selected and gets other windows, 3,000 -> 2,261.25 wakeups a minute.
- config-MILITARY_SCIENCE_240: `coordinated_sources` stays selected and gets other windows, 360 -> 270 wakeups a minute.
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT: `coordinated_sources` stays selected and gets other windows, 37.5 -> 12.5 wakeups a minute.
- config-IRON_ORE_VOIDER_400_OVERBEACONED: selected `time_division_windows` -> `coordinated_sources`, 700 -> 250 wakeups a minute. The clock from before stays listed.
- variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP: selected `euclidean_swings` -> `coordinated_sources`, 499.922 -> 334.688 wakeups a minute. The clock from before stays listed.
- config-LITHIUM_PLATE_80_SILO_CHEST: selected `euclidean_swings` -> `coordinated_sources`, 6.667 -> 3.333 wakeups a minute. The clock from before stays listed.

## fix: find a steady loss on a shared belt lane of a long clock (#1548)

The three readings of the shared-lane check now count from the same period, so a loss that comes in bursts shows as a loss that grows. No selected clock moved. One listed clock has other windows, and of another only the results hash moved.

- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: `round_robin_polling_shorter_window_cycle`, not selected, has other windows, 1,958.625 -> 2,130.75 wakeups a minute. The clock from before was called stable, but its five copies fall 45 to 79 hands behind in about 7,600 periods and go on falling. The new clock is stable, and no copy is behind.
- variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING: only the results hash of `time_study_windows`, not selected. One of its losses now names copy 2 as the one behind, previously copy 3. Its windows, rate, wakeups and verdict are the same.

## fix: correct the insertion time and the bonus craft of a machine

A machine takes ingredients until its output is full. The planner now uses that time to choose the window of an input; it was too short for a recipe that makes several items a craft and for most recyclers and furnaces. No selected clock moved. One listed clock has other windows, and of another only the results hash moved.

- config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN: `takt_batches_observed_swings_6` has other windows and makes 225 -> 180 items a second. It was unstable before and stays unstable.
- config-UTILITY_SCIENCE_320_METERED_TAKERS: only the results hash of `round_robin_polling_metered_takers`, not selected. Its windows, rate, wakeups and verdict are the same.

## feature: check each step when windows are shortened again

- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN: `coordinated_sources` stays selected and gets other windows, 790 -> 508.75 wakeups a minute. The first shortening of its windows is still refused. The generator now shortens them once more, with the longer check at each step. The new clock holds in the simulator from all 144 starts.

## feature: count the wakeups by a belt

The first step of a belt that stood still now counts as a wakeup for each inserter that sleeps there and waits for items. An inserter at a running belt does not sleep, so a craft of its machine is no wakeup for it. A clock can therefore get a higher or a lower figure with the same windows. Four jobs select another clock. No selected clock lost its verdict or its rate.

Worse by the new count:

- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT and variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: `coordinated_sources` stays selected and gets other windows, 1,777.5 -> 3,000 wakeups a minute. The clock from before has 2,280 by the new count, so the new clock wakes the inserters 32% more often. It is stable at 80 a second, like the one before, and in the game it holds that rate and recovers from both losses. The clock has more than one steady state, each with its own number of wakeups: 3,000 a minute from a cold start in the simulator, which is the record's figure, and 3,107 to 3,127 in the game after the recovery, depending on which periods are counted. Started from that state of the game, the simulator gives the new clock 3,122.6 and the clock from before 2,304.6, each the mean of a long run. The wakeups of the clock from before were not counted in the game. The new clock therefore has about 720 wakeups a minute more from a cold start, and about 818 more from the game's state. The cause is the search: it sets the sources one at a time, and with the new count it ends on a worse clock. Accepted for now, because the old count was wrong. A clock with 2,182.5 wakeups a minute exists, found by hand. No rule that finds it is known yet. Not selected, the same windows: `round_robin_polling` 6,197.812 -> 6,330.938, `round_robin_polling_shared` 8,137.5 -> 8,248.125, `round_robin_polling_swings_1` 5,726.25 -> 5,994.375, `round_robin_polling_swings_1_per_hand` 3,601.875 -> 3,871.875.

Better by the new count:

- config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END: selected `coordinated_sources` -> `time_study_windows`, 60 wakeups a minute before and after. The clock from before has 67.5 by the new count. Not selected: `coordinated_sources`, other windows, 82.5, and `takt_batches_observed`, other windows, 97.5 before and after.
- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: `coordinated_sources` stays selected and gets other windows, 1,478.25 -> 1,470.375 wakeups a minute. The clock from before has 1,605.375 by the new count. In the game the new clock holds 240 a second and recovers from an accumulator cut and from an output block. A superconductor cut lasted one tick only, so it is no strong test. For ten of the twelve inserters of each copy, the game has 1,225.5 wakeups a minute on average over the five copies, and a long run in the simulator has 1,225.2. The two inserters at the recycler are not compared, because the recording does not hold them. Not selected: `round_robin_polling_shorter_window_cycle`, other windows, 2,029.5 -> 1,958.625.

The same selected clock, only its figure moves:

- config-ADVANCED_CIRCUIT_240 and variants-ADVANCED_CIRCUIT_240_BACKED_UP: `coordinated_sources` 368.182 -> 381.818 wakeups a minute. Not selected: `takt_batches_observed_swings_1`, other windows, 1,200 before and after.
- config-AGRICULTURAL_SCIENCE_250: `coordinated_sources` 2,360.25 -> 2,361.15. Not selected: `takt_batches_observed_swings_2`, other windows, unstable -> no recovery, 235.97 -> 250 packs a second; `takt_batches_observed` 2,636.925 -> 2,639.325, `euclidean_swings` 4,637.961 -> 4,639.885, `time_study_windows` 2,691.525 -> 2,695.2.
- config-STONE_BRICK_HALF_DRILL_BELT: `coordinated_sources` 1.154 -> 2.308. Not selected: `takt_batches_observed_swings_6` 2.452 -> 3.606.
- config-UTILITY_SCIENCE_320_METERED_TAKERS: `coordinated_sources` 935.417 -> 957.639. Not selected: `round_robin_polling_metered_takers` 3,651.389 -> 3,895.833.
- config-ROCKET_FUEL_60: `takt_batches_observed` 530.156 -> 453.164. Not selected: `euclidean_swings` 1,616.836 -> 1,456.875, `time_study_windows` 1,442.812 -> 1,258.242, `phase_shifted_batch` 922.5 -> 819.844.
- variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP: `euclidean_swings` 599.766 -> 499.922. Not selected: `takt_batches_observed` 775.547 -> 669.375, `time_study_windows` 1,270.547 -> 1,177.734.

The selected clock and its figure stay. Clocks that are not selected keep their windows and get another figure:

- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK and variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP: `euclidean_swings` and `euclidean_swings_per_hand` 2,295 -> 2,306.25, `round_robin_polling_swings_4` and `round_robin_polling_swings_4_per_hand` 1,890 -> 1,893.75.
- config-IRON_BACTERIA_380_CULTIVATION: `takt_batches_observed_subtick` 1,662.922 -> 647.117, `takt_batches_observed_swings_4_subtick` 1,567.264 -> 294.471.
- config-MILITARY_SCIENCE_240: `takt_batches_observed_swings_4` 348.75 -> 371.25, `round_robin_polling_swings_1` 1,202.727 -> 1,206.818, `round_robin_polling_swings_1_per_hand` 1,165.909 -> 1,170.

Only the results hash, because it covers the changed sentence about wakeups and the figures of each inserter:

- All other jobs except fluid-iron-sweep-110-standard-plate-arm and fluid-iron-sweep-208-calcite, which do not change.

## fix: wake an inserter that sleeps on two lists with the outputs

An inserter that waits with part of a hand between two machines sleeps on the output list of the one and the input list of the other. When both are told in one tick, it now wakes with the outputs, as recorded in the game, and so takes before an inserter that has slept less long. Two jobs select a clock with other windows. Both are called stable at the full rate and wake their inserters less often. The other jobs keep their selected clock and its windows.

- config-AGRICULTURAL_SCIENCE_250: `coordinated_sources` stays selected and gets other windows, 2,373.6 -> 2,360.25 wakeups a minute. The windows of inserters 9 and 10 (pentapod eggs into the science biochamber) begin 8 ticks later, and those of inserters 1 and 2 (bioflux) open five times a period instead of three. In 16 simulated runs of 600 periods the clock lost 0.02% of the packs, because now and then a hand of bioflux for fuel takes the place of one for the packs. The clock from before lost 0.002% in the same runs. Not selected: `euclidean_swings`, other windows, stable -> unstable, 250 -> 248.46 packs a second, 2,843.25 -> 4,637.961 wakeups a minute; `takt_batches_observed`, other windows, 2,689.275 -> 2,636.925; `time_study_windows` 2,693.25 -> 2,691.525; `takt_batches_observed_swings_2`, unstable before and after, 230.53 -> 235.97 packs a second.
- variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN: `euclidean_swings` stays selected and gets other windows, 4,938.843 -> 2,387.603 wakeups a minute. Not selected and unstable: `takt_batches_observed` 202.98 -> 203.02 circuits a second, and `takt_batches_observed_swings_4` is new in the list.
- config-GRENADE_240_FILLS_BELT_EXACTLY: `time_study_windows`, not selected, other windows, 1,912.5 -> 2,309.062 wakeups a minute.
- config-IRON_ORE_VOIDER_400_OVERBEACONED: `takt_batches_observed`, not selected, other windows, 1,575 -> 1,350 wakeups a minute. The results hash of `time_division_windows` moved too.
- config-IRON_BACTERIA_380_CULTIVATION: `euclidean_swings_subtick`, not selected, other windows. The results hash of two more clocks moved.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT and variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP, not selected: `round_robin_polling` 6,062.812 -> 6,197.812 wakeups a minute, `round_robin_polling_shared` 8,140.312 -> 8,137.5, `round_robin_polling_swings_1` 5,718.75 -> 5,726.25. The results hash of two more clocks moved.
- variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP: `takt_batches_observed`, not selected, the same windows, 920.391 -> 775.547 wakeups a minute.
- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: `euclidean_swings`, not selected, 240.99 -> 241.19 packs a second.
- config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN: `time_study_windows`, not selected, 430 -> 440 packs a second. The results hash of `round_robin_polling` moved too.
- Only the results hash of clocks: config-IRON_ORE_VOIDER_400_EXACT_SPEED, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN and variants-SUPERCAPACITOR_960_11_WITNESS.

## fix: explain clocks with their right items, kinds and window cycle

The explanations of a clock name the right items, hands, recipe quality and units. No selection, window, clock hash, verdict, rate, hold or wakeup count moved.

- Only the results hash in these 21 jobs, because it covers the changed sentences: config-AGRICULTURAL_SCIENCE_250, config-COPPER_CABLE_FAST, config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED, config-ELECTRONIC_CIRCUIT_LONG_HANDED, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-IRON_BACTERIA_380_CULTIVATION, config-IRON_GEAR_WHEEL_BULK, config-IRON_ORE_VOIDER_400_EXACT_SPEED, config-IRON_ORE_VOIDER_400_OVERBEACONED, config-LOGISTIC_SCIENCE_240_DIRECT_INSERT, config-MILITARY_SCIENCE_240, config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, config-STONE_BRICK_HALF_DRILL_BELT, config-UTILITY_SCIENCE_120, fluid-iron-sweep-110-standard-plate-arm, variants-COPPER_CABLE_FAST_PROOF_PHASES, variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP.

## fix: every electric inserter takes from belts as in the game

No selected clock, verdict, rate, period, wakeup count or window changed. Only results hashes of listed clocks and one config hash moved. In two jobs the selected clock is one of them.

In front of an underground entrance the arm of the legendary stack inserter now turns and extends as every other inserter's does, and its
recordings there match the game. Its pickups start up to 2 ticks later.

- front-front-entrance-turbo-mirrored-backed-different-items, front-front-entrance-turbo-unmirrored-backed-different-items: the listed clock takt_batches_observed_swings_2; in the mirrored job also takt_batches_observed_swings_1.
- front-front-entrance-turbo-mirrored-moving-different-items, front-front-entrance-turbo-unmirrored-moving-different-items: the selected clock takt_batches_observed, with the same windows, rate and wakeups; in the mirrored job also takt_batches_observed_swings_1.
- front-front-entrance-turbo-mirrored-moving-same-item, front-front-entrance-turbo-unmirrored-moving-same-item: the listed clocks takt_batches_observed_swings_1, takt_batches_observed_swings_2 and takt_batches_observed_swings_4.

The state that a run compares now holds the stack that the calibrated arm of the legendary stack inserter goes for, so some runs are found to repeat
in an earlier period, and their proofs moved.

- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP: the listed clocks round_robin_polling_swings_6, round_robin_polling_swings_6_per_hand and time_study_windows.

The build of this job now names the physical lines of its bend, as at every other bend.

- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: only the config hash.

## feature: count the wakeups at containers

Clocks are now also ranked by the wakeups of inserters that wait at a chest, a car, a tank, a wagon or a rocket silo. Before, only wakeups at machines counted. Three jobs select another clock and two more select a clock with other windows. Every verdict, rate and hold is as before. Where a figure is higher with the same windows, the clock is not worse: its wakeups at containers were not counted before.

- containers-container-wagon-normal and containers-container-wagon-legendary: `takt_batches_observed` is selected instead of `time_division_windows`, with 0 wakeups a minute. The clock from before has 37.5 (0 before), because the wagon wakes its inserters.
- containers-container-wagon-filtered: the same change of the selected clock and the same figures. The windows of `takt_batches_observed` changed too.
- config-LITHIUM_PLATE_80_SILO_CHEST: `euclidean_swings` stays selected and gets other windows, 6.667 wakeups a minute as before. With the windows from before it has 26.667 when the silo counts. `time_division_windows`, not selected, 13.333 -> 80.
- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN: `coordinated_sources` stays selected and gets other windows, 620 -> 790 wakeups a minute. With the windows from before it has 795.625 when the chests count. Not selected: `round_robin_polling_shared`, other windows, 1,966.875 -> 2,203.125; `round_robin_polling` 666.25 -> 841.875; `time_study_windows` 1,183.471 -> 1,504.683.
- config-LDS_240: `coordinated_sources`, selected, 187.5 -> 225 wakeups a minute with the same windows. Not selected: `takt_batches_observed`, other windows, 1,828.125 -> 1,865.625; `time_study_windows` 1,828.125 -> 1,884.375.
- config-STEEL_PLATE_26_WAGON_CHEST and variants-STEEL_HUB_26_CONTAINER_OUTPUT: `takt_batches_observed_swings_1_subtick`, selected, 47.56 -> 145.058 wakeups a minute with the same windows. `takt_batches_observed_subtick`, not selected, 1,000.842 -> 1,009.76.
- containers-container-car-mixed and containers-container-tank-mixed: `time_study_windows`, not selected, 79.438 -> 154.089 wakeups a minute.
- containers-container-wagon-legendary-mixed: `time_study_windows`, not selected, 79.688 -> 206.25 wakeups a minute.
- Only the results hash in these 93 jobs, because it covers the new sentences about wakeups: blocked-blocked-output-turbo-stack-1, blocked-blocked-output-turbo-stack-2, blocked-blocked-output-turbo-stack-3, blocked-blocked-output-turbo-stack-4, config-ACCUMULATOR_320, config-ADVANCED_CIRCUIT_230, config-ADVANCED_CIRCUIT_240, config-AGRICULTURAL_SCIENCE_250, config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER, config-AUTOMATION_SCIENCE_240, config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, config-COPPER_CABLE_FAST, config-ELECTRIC_FURNACE_20, config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED, config-ELECTROMAGNETIC_SCIENCE_330, config-ELECTROMAGNETIC_SCIENCE_480, config-ELECTRONIC_CIRCUIT_2_BELT_CHEST, config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END, config-ELECTRONIC_CIRCUIT_LONG_HANDED, config-FLYING_ROBOT_FRAME_80, config-GRENADE_240_FILLS_BELT_EXACTLY, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-IRON_BACTERIA_380_CULTIVATION, config-IRON_GEAR_WHEEL_BULK, config-IRON_ORE_VOIDER_400_EXACT_SPEED, config-IRON_ORE_VOIDER_400_OVERBEACONED, config-IRON_PLATE_80_CAR_CHEST, config-LOGISTIC_SCIENCE_240, config-LOGISTIC_SCIENCE_240_DIRECT_INSERT, config-METALLURGIC_SCIENCE_45, config-MILITARY_SCIENCE_240, config-PROCESSING_UNIT_15_CHEST_FED, config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, config-PRODUCTION_SCIENCE_120_TWO_BELTS, config-ROCKET_FUEL_60, config-STONE_BRICK_120_DRILL_DIRECT_INSERT, config-STONE_BRICK_HALF_DRILL_BELT, config-UTILITY_SCIENCE_120, config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT, config-UTILITY_SCIENCE_320_METERED_TAKERS, config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN, fluid-copper-fast-ore, fluid-copper-recording, fluid-iron-recording, fluid-iron-sweep-001-plain, fluid-iron-sweep-002-plain, fluid-iron-sweep-066-fast-ore, fluid-iron-sweep-206-calcite, front-front-entrance-turbo-mirrored-backed-different-items, front-front-entrance-turbo-mirrored-backed-same-item, front-front-entrance-turbo-mirrored-moving-different-items, front-front-entrance-turbo-mirrored-moving-same-item, front-front-entrance-turbo-unmirrored-backed-different-items, front-front-entrance-turbo-unmirrored-backed-same-item, front-front-entrance-turbo-unmirrored-moving-different-items, front-front-entrance-turbo-unmirrored-moving-same-item, front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-backed-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, overhood-over-hood-turbo-mirrored-backed-different-items, overhood-over-hood-turbo-mirrored-backed-same-item, overhood-over-hood-turbo-mirrored-moving-different-items, overhood-over-hood-turbo-mirrored-moving-same-item, overhood-over-hood-turbo-unmirrored-backed-different-items, overhood-over-hood-turbo-unmirrored-backed-same-item, overhood-over-hood-turbo-unmirrored-moving-different-items, overhood-over-hood-turbo-unmirrored-moving-same-item, pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-backed, pickup-electromagnetic-turbo-underground-exit-moving, pickup-same-item-turbo-straight-belt-backed, pickup-same-item-turbo-straight-belt-moving, pickup-same-item-turbo-underground-entrance-backed, pickup-same-item-turbo-underground-entrance-moving, pickup-same-item-turbo-underground-exit-backed, pickup-same-item-turbo-underground-exit-moving, variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN, variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-COPPER_CABLE_FAST_PROOF_PHASES, variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-IRON_GEAR_WHEEL_BULK_TWO_PLATE_HANDS, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP and variants-SUPERCAPACITOR_960_11_WITNESS.

## fix: let drills into chests and onto belts act after the inserters

A mining drill that feeds a chest, a car or a wagon acts after the inserters, as recorded in the game. The results hash covers the shown states, and in seven clocks of three jobs a drill's states come a tick earlier. None of the seven is selected. No selection, window, verdict, rate, hold or wakeup count moved.

- config-IRON_PLATE_80_CAR_CHEST: `takt_batches_observed`.
- config-STEEL_PLATE_26_WAGON_CHEST and variants-STEEL_HUB_26_CONTAINER_OUTPUT: `takt_batches_observed_swings_2_subtick`, `takt_batches_observed_swings_4_subtick` and `takt_batches_observed_swings_6_subtick`. In the clocks of two and four swings a few ticks of an inserter moved too, by one to five ticks.

## fix: take by-products before more than one hand builds up

The window of an inserter that clears a by-product comes back before more than one hand of it is made. Before, where the stack had room for more
than a hand, it came back only when that room was used up, and the by-product piled up. No selected clock and no verdict moved.

- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: `euclidean_swings`, not selected and unstable before and after, makes 240.99 packs a second instead of 149.95. The window of inserter 9, which takes the advanced circuits off the recycler (stack of 200, hand of 16), comes back every 55 ticks instead of every 605.

## fix: count a finished craft when its products have room

A finished craft that waits for room now keeps its bar full and counts when its products come out, as recorded in the game. Before, it counted at once and its bar went back to 0. The results hash of 110 clocks in these 29 jobs moved, because it covers the bar of a waiting craft and how often each inserter is woken. The total wakeup count of eight of these clocks moved too. No selection, window, verdict, rate or hold moved, and no selected clock got worse.

- config-AGRICULTURAL_SCIENCE_250: `coordinated_sources`, selected, 2,374.05 -> 2,373.6 wakeups a minute. Not selected: `takt_batches_observed` 2,689.65 -> 2,689.275, `euclidean_swings` 2,843.625 -> 2,843.25, `time_study_windows` 2,693.85 -> 2,693.25, `takt_batches_observed_swings_2` 1,891.65 -> 1,890.6.
- variants-SUPERCAPACITOR_960_11_WITNESS: `takt_batches_observed_witness`, selected, 4,705.166 -> 4,697.559 wakeups a minute.
- config-ACCUMULATOR_320: `time_study_windows`, not selected, 2,898.519 -> 2,899.259 wakeups a minute. Of the selected `coordinated_sources` and three other clocks, only the results hash moved.
- config-GRENADE_240_FILLS_BELT_EXACTLY: `time_study_windows`, not selected, 1,915.312 -> 1,912.5 wakeups a minute. Of the selected `coordinated_sources` and two other clocks, only the results hash moved.
- Only the results hash, the selected clock among them: config-ADVANCED_CIRCUIT_230, config-ADVANCED_CIRCUIT_240, config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER, config-ELECTRIC_FURNACE_20, config-IRON_PLATE_80_CAR_CHEST, config-MILITARY_SCIENCE_240, config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, config-PRODUCTION_SCIENCE_120_TWO_BELTS, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN, variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP and variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP.
- Only the results hash, of clocks that are not selected: config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-IRON_BACTERIA_380_CULTIVATION, config-LDS_240, config-LITHIUM_PLATE_80_SILO_CHEST, config-METALLURGIC_SCIENCE_45, config-STONE_BRICK_120_DRILL_DIRECT_INSERT, overhood-over-hood-turbo-mirrored-backed-same-item, overhood-over-hood-turbo-mirrored-moving-same-item, overhood-over-hood-turbo-unmirrored-backed-same-item, overhood-over-hood-turbo-unmirrored-moving-same-item and variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP.

## fix: show an empty hand returning from a full car, wagon or silo

An inserter on its way back from a full car, tank, wagon or rocket silo is shown working and then waiting for source items, as recorded in the game. Before, it was shown waiting for space. Only the results hash of 34 clocks in these nine jobs moved, because it covers the shown states. The selected clock of each job is among them and stays selected. No selection, window, verdict, rate, hold or wakeup count moved.

- config-LITHIUM_PLATE_80_SILO_CHEST: eight clocks, with `euclidean_swings`, selected.
- config-STEEL_PLATE_26_WAGON_CHEST and variants-STEEL_HUB_26_CONTAINER_OUTPUT: two clocks each, with `takt_batches_observed_swings_1_subtick`, selected.
- containers-container-car-mixed and containers-container-tank-mixed: four clocks each, with `takt_batches_observed`, selected.
- containers-container-wagon-legendary-mixed: five clocks, with `takt_batches_observed`, selected.
- containers-container-wagon-filtered, containers-container-wagon-legendary and containers-container-wagon-normal: three clocks each, with `time_division_windows`, selected.

## fix: stop a supply between hands that belong together

A supply also stops between the hands of an item that a machine needs for one hand of its product, on one copy of the build. The proofs of these
trials are part of the results hash. The text on a clock that does not go back to its rate names the new stop. No clock, selection, verdict, rate,
period, wakeup count or window changed.

- 43 jobs, 132 clocks, 39 of them selected: only the results hash. blocked-blocked-output-turbo-stack-1, blocked-blocked-output-turbo-stack-2, blocked-blocked-output-turbo-stack-3, blocked-blocked-output-turbo-stack-4, config-AUTOMATION_SCIENCE_240, config-ELECTRIC_FURNACE_20, config-ELECTROMAGNETIC_SCIENCE_480, config-ELECTRONIC_CIRCUIT_2_BELT_CHEST, config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END, config-ELECTRONIC_CIRCUIT_LONG_HANDED, config-FLYING_ROBOT_FRAME_80, config-IRON_GEAR_WHEEL_BULK, config-IRON_ORE_VOIDER_400_EXACT_SPEED, config-METALLURGIC_SCIENCE_45, config-MILITARY_SCIENCE_240, config-PROCESSING_UNIT_15_CHEST_FED, config-UTILITY_SCIENCE_120, config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT, front-front-entrance-turbo-mirrored-backed-different-items, front-front-entrance-turbo-mirrored-backed-same-item, front-front-entrance-turbo-mirrored-moving-different-items, front-front-entrance-turbo-mirrored-moving-same-item, front-front-entrance-turbo-unmirrored-backed-different-items, front-front-entrance-turbo-unmirrored-backed-same-item, front-front-entrance-turbo-unmirrored-moving-different-items, front-front-entrance-turbo-unmirrored-moving-same-item, overhood-over-hood-turbo-mirrored-backed-different-items, overhood-over-hood-turbo-mirrored-backed-same-item, overhood-over-hood-turbo-mirrored-moving-different-items, overhood-over-hood-turbo-mirrored-moving-same-item, overhood-over-hood-turbo-unmirrored-backed-different-items, overhood-over-hood-turbo-unmirrored-backed-same-item, overhood-over-hood-turbo-unmirrored-moving-different-items, overhood-over-hood-turbo-unmirrored-moving-same-item, pickup-same-item-turbo-straight-belt-backed, pickup-same-item-turbo-straight-belt-moving, pickup-same-item-turbo-underground-entrance-backed, pickup-same-item-turbo-underground-entrance-moving, pickup-same-item-turbo-underground-exit-backed, pickup-same-item-turbo-underground-exit-moving, variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING, variants-IRON_GEAR_WHEEL_BULK_TWO_PLATE_HANDS, variants-SUPERCAPACITOR_960_11_WITNESS

## perf: stop a loss trial once the build has held its output

A loss trial whose state has not repeated yet now stops once the build has been at its expected output for 48,000 ticks, or 80,000 where its items spoil, in 8 to 40 periods. Before, it ran until its state repeated, or else for at least 40 periods. A build with an export belt keeps the whole trials. Only the results hash of five clocks in these three jobs moved. No selection, window, verdict, rate, hold or wakeup count moved. Each of the 292 shorter trials has the same verdict when it runs to its full length.

- variants-SUPERCAPACITOR_960_11_WITNESS: `takt_batches_observed_witness`, selected, has 235 trials of 8 to 14 periods instead of 40 to 56. Later trials start from another state, so its slowest loss trial on the copies recovers after 6 periods instead of 4, and 5 of its recoveries are proved to repeat instead of 8.
- config-ADVANCED_CIRCUIT_230: 16 trials of `pitch_pickups_subtick`, selected, have 46 periods instead of 69.
- config-STONE_BRICK_HALF_DRILL_BELT: 41 trials of `takt_batches_observed_swings_6`, `takt_batches_observed_swings_12` and `takt_batches_observed_swings_16`, not selected, have 17 or 25 periods instead of 23 to 40.

## fix: check the selected clock over a longer run and from a full build

The clock about to be selected is also checked over 36,001 ticks from its usual start and over 108,000 ticks from 16 places of its period on a full
build. One that falls short there is not selected. Only these three jobs moved. The new clocks make the target from every start tick, from an empty and from a full build.

- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN: worse. `coordinated_sources` stays selected, with its windows from before they were tightened: 308.75 -> 620 wakeups a minute, one decider combinator more. Accepted: the tightened clock loses a hand of 16 modules about every hundred periods (1% over 501 periods), as recorded in the game.
- config-AGRICULTURAL_SCIENCE_250: worse. The selection moved from `takt_batches_observed_swings_2` (960 ticks, 1,891.65 wakeups a minute) to `coordinated_sources` (480 ticks, 2,374.05). Accepted: from a full build with the clock at tick 900 the earlier clock makes 230.5 packs a second of 250. It is still listed, as unstable.
- variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN: worse. `euclidean_swings` stays selected, with its windows from before they were tightened: 2,538.223 -> 4,938.843 wakeups a minute. Accepted: from a full build with the clock at tick 484 the earlier clock makes 232.5 advanced circuits a second of 240.

## fix: stop a recycler when its next result might not fit

A recycler and its inserters stop from the first count at which a result's next full amount could go over its stack, as recorded in the game, and the
craft it has begun waits until every result has room. Before, they stopped at a whole stack. Only this job moved. No verdict, rate, period or hold moved.

- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: worse, selected `coordinated_sources` f8d32766 -> 032c06b9, both stable at 240 a second on 40 ticks, 1,407.375 -> 1,478.25 wakeups a minute, windows inserter:6 38-38 -> 0-2,39-39, inserter:7 19-19 -> 18-21, inserter:11 4-31 -> 34-39,0-21. The recyclers now hold at most 200 of a result instead of 204, and their inserters are let in at other ticks. So the windows of `round_robin_polling` moved (1,924.875 -> 2,029.5 wakeups), and Coordinated Sources takes the windows of these three inserters from it. Accepted: the earlier clock rests on a recycler that takes items where the game's does not. The new clock holds in the game on one copy and on five copies, there also after losses and blocked output. Of `euclidean_swings`, not selected and unstable before and after, only the results hash moved.

## fix: count the missed wakeups at containers that machines fill

An inserter that goes to sleep at a chest or a car is woken when a machine places a result there later in the same tick, and one that took a part of a hand there is woken by the machine it puts into. Neither was counted. The clocks are the same: no selection, window, verdict, rate or hold moved, and only the counts of these two jobs did. The figures are from the single start of the record. The app shows the average over 12 start points, 775 for the selected clock of the overbeaconed build and 1,050 for that of the exact speed build.

- config-IRON_ORE_VOIDER_400_OVERBEACONED: worse by the count, not by the clock. `time_division_windows`, selected, counts 700 wakeups a minute instead of 100. Accepted: it is the same clock, and the game has these wakeups (672.9 a minute on its recording). `takt_batches_observed`, not selected, counts 1,575 instead of 300.
- config-IRON_ORE_VOIDER_400_EXACT_SPEED: worse by the count, not by the clock. `time_division_windows`, selected, counts 1,050 wakeups a minute instead of 0. Accepted for the same reason; this build has no game recording of its own. `takt_batches_observed`, not selected, counts 2,450 instead of 50.

## fix: wake inserters at a container a tick after the change

An inserter that waits at a full or empty chest, car, tank, wagon or rocket silo now acts a tick after the take or drop it waits for, as recorded in the game.
Before, it acted in that same tick when it was built first. While it sleeps it is shown waiting, as in the game, and its wakeups are counted from that state. No verdict of a selected clock, rate of one or hold moved. Only these 16 jobs moved.

- config-LITHIUM_PLATE_80_SILO_CHEST: worse. The selection moved from `coordinated_sources` (2,160 ticks, 3.333 wakeups a minute) to `euclidean_swings` (1,080 ticks, 6.667). Accepted: `euclidean_swings` was on 72 ticks with 620 wakeups and is now the recommended clock, and Coordinated Sources composes on no period longer than the recommended clock's. That limit was 4,320 ticks and is now 1,080, so the earlier clock on 2,160 ticks is no longer composed. That clock still holds in the simulator, with the same wakeups. Six other listed clocks moved.
- config-IRON_ORE_VOIDER_400_OVERBEACONED: worse by the count, not by the clock. The selection moved from `takt_batches_observed` (0 wakeups a minute in this record) to `time_division_windows` (100), both on 144 ticks. Accepted: an inserter that waited at the car with a part of a hand was shown working, so its wakeups were not counted. Counted now, the earlier clock has 300. It is still listed.
- containers-container-wagon-normal, containers-container-wagon-legendary, containers-container-wagon-filtered: the selection moved from `takt_batches_observed` to `time_division_windows`, both with no wakeups on 192 ticks, with one decider combinator fewer.
- config-ELECTRONIC_CIRCUIT_2_BELT_CHEST, config-LDS_240, containers-container-car-mixed, containers-container-tank-mixed, containers-container-wagon-legendary-mixed: windows of the selected clock moved. Its strategy, wakeups, rate and period are the same. Four other clocks of config-LDS_240 have more counted wakeups.
- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED, config-IRON_ORE_VOIDER_400_EXACT_SPEED, config-IRON_PLATE_80_CAR_CHEST, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, config-STEEL_PLATE_26_WAGON_CHEST, variants-STEEL_HUB_26_CONTAINER_OUTPUT: the selected clock and its wakeups are the same. Other listed clocks, their wakeups or results hashes moved.

## fix: land a side load at an underground entrance after a run of belts (#1442)

A side load onto an underground entrance that ends a longer line of the output belt lands at the entrance, as in the game. Before, it landed at
the start of that line. Only the results hash of nine clocks in these two jobs moved. Their recorded verdict, rate, period, wake-ups and
windows are the same, and so are the clocks. The lines below say what changed in the trials on copies.

- config-MILITARY_SCIENCE_240: `coordinated_sources`, selected, recovers after 10 periods in its slowest loss trial on the copies instead of 9. In the four `round_robin_polling` clocks, not selected, some proofs close after another number of periods. `time_study_windows`, not selected and unstable before and after, makes 236.8 packs a second on the copies instead of 230.03, since copy 5 misses 245 of its 3,672 swings instead of 763.
- config-LOGISTIC_SCIENCE_240: in `takt_batches_observed`, selected, and in `time_study_windows` and `takt_batches_swings_2`, not selected, some proofs close after another number of periods.

## fix: judge every clock of a build with its outside supply

A build can state the inserters that fill a shared belt from chests. The first clock of the plan, Coordinated Sources and the clocks of the page were
checked without them; now every clock is checked with them. Two builds state where those inserters drop.

- variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING: worse, selected `coordinated_sources` e531044d (stable, 76.786 wake-ups a minute) -> `euclidean_swings` 226831de (no recovery, 0 wake-ups), windows inserter:1 1-24 -> 1-20; `coordinated_sources` is not offered any more, and the build has no stable clock. Accepted: the lost clock does not recover from every copper plate stop. In the game copy 2 stays short after four of five stops of 130 ticks. The clock selected now holds and gets back from the three recorded losses in the game.
- config-AUTOMATION_SCIENCE_240: only the results hash of `coordinated_sources`, selected, moved: its trials on the copies run with the supply. Clock, verdict and wake-ups are the same.

## fix: give every product of a machine its own output block

Each product of a machine has its own limit in the output, as in the game. Before, 10 jellynut seeds (one stack) in the output kept jellynuts out
of the machine; by the rule of the game 67 seeds do. No selected clock, verdict, rate, period or window changed.

- config-ROCKET_FUEL_60: worse, `takt_batches_observed`, selected, counts 530.156 wakeups a minute instead of 507.656. Accepted: the clock is the same, and the higher count comes from the limit the game has. Not selected: `phase_shifted_batch` counts 922.5 instead of 900.352, `euclidean_swings` 1,616.836 instead of 1,622.461, `time_study_windows` 1,442.812 instead of 1,448.438; of `takt_batches_observed_swings_2` only the results hash moved.
- variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP: only the results hash of `euclidean_swings`, selected, and of `time_study_windows`, not selected, moved.

## fix: let a splitter's stacks wait for its full priority output

A front stack before a splitter with priorities waits by the rule recorded in the game when the output with the priority is full. Before, it went
to the other output at once. Only the results hash of eight listed clocks in these three jobs moved. No selected clock, verdict, rate, period
, wakeup count or window changed.

- config-AUTOMATION_SCIENCE_240: `coordinated_sources`, selected, recovers from a lost supply after 60 periods in its slowest trial instead of 50. Of `pitch_pickups`, not selected, 15 loss trials in place of 14 recover before the first that does not. For `euclidean_swings`, not selected, the text of its loss trial names other periods that fall short.
- variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING: the same three clocks; `coordinated_sources`, selected, recovers after 160 periods instead of 142.
- config-LOGISTIC_SCIENCE_240: in the runs of `time_study_windows` and `takt_batches_swings_2`, not selected, some proofs close one or two periods earlier or later.

## fix: land drops on occupied belts where the game does

A stack lands on an occupied belt by the rule recorded in the game. Only the results hash of one listed clock in each of these four jobs moved.
No selected clock, verdict, rate, period, wakeup count or window changed.

- config-AUTOMATION_SCIENCE_240, variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING: one proof of `euclidean_swings`, not selected, repeats after 864 ticks instead of 1,440.
- config-GRENADE_240_FILLS_BELT_EXACTLY: the text of the selected `coordinated_sources` on the drops of the copies names 5 pairs of hands and a longest wait of 1 tick instead of 7 pairs and 113 ticks.
- config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN: in the clock-only run of `takt_batches_observed_swings_2`, not selected, one hand ends its drop 17 ticks earlier.

## refactor: hash clocks from uncompressed JSON

The record format is clock-record-4: `clock_sha256` hashes the clock's blueprint and schedule as JSON. Before, it hashed the encoded blueprint
string, whose bytes depend on the compression library, so another version of Node could give the same clock another hash. No clock, selection,
verdict, rate, period, wakeup count, `windows_sha256` or `results_sha256` moved. The hashes that the entries below name are of the older
form: no clock of the record has them now.

- all 106 jobs: the format line, and `clock_sha256` of every clock

## fix: light the next fuel item in the tick the last one runs out

A burner that uses up its last fuel item in the tick its energy buffer gets full takes the next item in that same tick, as the game does. No recorded build comes to that. The energy of a tick is now calculated in joules in the game's order, so the last digits of the fuel levels differ. Only the proof data of these two jobs moved: the results hash of their listed alternatives. No selected clock, verdict, rate, period, wake-ups or window changed.

- config-ROCKET_FUEL_60 — results hash of 5 alternatives moved; `takt_batches_observed` stays selected at 60 a second, period 128 ticks, wake-ups 507.656.
- variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP — results hash of 4 alternatives moved; `euclidean_swings` stays selected at 60 a second, period 64 ticks, wake-ups 599.766.

## fix: count a rounded crafting speed as the game's exact one

A crafting speed typed with rounding (such as 86.1655 for the game's 86.16550000000001) counts as the game's exact speed. Only the proof data
of these five jobs moved: the results hash of their listed clocks. No selected clock, verdict, rate, period, wakeup count or window changed.

- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK — results hash of 11 clocks moved (86.1655 counts as 86.16550000000001); `coordinated_sources` stays selected at 240 a second, period 72 ticks.
- variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP — results hash of 11 clocks moved, the same cause; `coordinated_sources` stays selected at 240 a second, period 72 ticks.
- variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS — results hash of 8 clocks moved, the same cause; `coordinated_sources` stays selected at 220 a second, period 48 ticks.
- config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN — results hash of 3 clocks moved (63.007813 counts as 63.00781250000001); `coordinated_sources` stays selected at 480 a second, period 168 ticks.
- variants-SUPERCAPACITOR_960_11_WITNESS — results hash of 1 clock moved (83.9155 and 92.388 count as their game values); `takt_batches_observed_witness` stays selected at 87.2727 a second, period 10648 ticks.

## fix: accept proven start phases in the Takt draft check (#1134)

The Takt draft check accepted only the ordinary 12 start phases, so it refused a clock whose start phases were all proved.

- variants-COPPER_CABLE_FAST_PROOF_PHASES: `takt_batches_observed_swings_2` is listed too (`stable`, holds, 4/s, period 120 ticks, 0 wake-ups a minute), as in config-COPPER_CABLE_FAST. The selected clock and the other listed clock are unchanged.

## feature: stop trying clocks that builds do not select (#1251)

The generator makes no simulator-only short-period clock, no clock that repeats after 2 or 3 times the primary's groups of output swings in a row, and no other clock at 3 or 5 output swings. It also checks a clock with the takers of one machine in the default order alone, which moves no record.

- config-ELECTRONIC_CIRCUIT_2_BELT_CHEST — Accepted: selected `coordinated_sources` -> `takt_batches_observed` (`stable`, holds, 2/s), wake-ups 59.211 -> 67.5 a minute, period 960 -> 480 ticks. The composed clock was made around a longer repeat, and without it no composed clock is listed.
- config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END — `coordinated_sources` stays selected on a period of 480 ticks in place of 960; wake-ups stay 60 a minute. The longer repeat it was composed around is gone.
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT — `coordinated_sources` stays selected on a period of 576 ticks in place of 1152; wake-ups stay 37.5 a minute. The longer repeat it was composed around is gone.
- blocked-blocked-output-turbo-stack-1, blocked-blocked-output-turbo-stack-2, blocked-blocked-output-turbo-stack-3, blocked-blocked-output-turbo-stack-4, config-ACCUMULATOR_320, config-ADVANCED_CIRCUIT_230, config-ADVANCED_CIRCUIT_240, config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER, config-AUTOMATION_SCIENCE_240, config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, config-COPPER_CABLE_FAST, config-ELECTRIC_FURNACE_20, config-ELECTROMAGNETIC_SCIENCE_330, config-ELECTROMAGNETIC_SCIENCE_480, config-ELECTRONIC_CIRCUIT_LONG_HANDED, config-FLYING_ROBOT_FRAME_80, config-GRENADE_240_FILLS_BELT_EXACTLY, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-IRON_BACTERIA_380_CULTIVATION, config-IRON_GEAR_WHEEL_BULK, config-IRON_PLATE_80_CAR_CHEST, config-LDS_240, config-LITHIUM_PLATE_80_SILO_CHEST, config-LOGISTIC_SCIENCE_240, config-METALLURGIC_SCIENCE_45, config-MILITARY_SCIENCE_240, config-PROCESSING_UNIT_15_CHEST_FED, config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, config-PRODUCTION_SCIENCE_120_TWO_BELTS, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, config-ROCKET_FUEL_60, config-STEEL_PLATE_26_WAGON_CHEST, config-STONE_BRICK_120_DRILL_DIRECT_INSERT, config-STONE_BRICK_HALF_DRILL_BELT, config-UTILITY_SCIENCE_120, config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT, config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN, containers-container-car-mixed, containers-container-tank-mixed, containers-container-wagon-filtered, containers-container-wagon-legendary-mixed, containers-container-wagon-legendary, containers-container-wagon-normal, front-front-entrance-turbo-mirrored-backed-different-items, front-front-entrance-turbo-mirrored-backed-same-item, front-front-entrance-turbo-mirrored-moving-different-items, front-front-entrance-turbo-mirrored-moving-same-item, front-front-entrance-turbo-unmirrored-backed-different-items, front-front-entrance-turbo-unmirrored-backed-same-item, front-front-entrance-turbo-unmirrored-moving-different-items, front-front-entrance-turbo-unmirrored-moving-same-item, front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-backed-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, overhood-over-hood-turbo-mirrored-backed-different-items, overhood-over-hood-turbo-mirrored-backed-same-item, overhood-over-hood-turbo-mirrored-moving-different-items, overhood-over-hood-turbo-mirrored-moving-same-item, overhood-over-hood-turbo-unmirrored-backed-different-items, overhood-over-hood-turbo-unmirrored-backed-same-item, overhood-over-hood-turbo-unmirrored-moving-different-items, overhood-over-hood-turbo-unmirrored-moving-same-item, pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-backed, pickup-electromagnetic-turbo-underground-exit-moving, pickup-same-item-turbo-straight-belt-backed, pickup-same-item-turbo-straight-belt-moving, pickup-same-item-turbo-underground-entrance-backed, pickup-same-item-turbo-underground-entrance-moving, pickup-same-item-turbo-underground-exit-backed, pickup-same-item-turbo-underground-exit-moving, variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-COPPER_CABLE_FAST_PROOF_PHASES, variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP, variants-STEEL_HUB_26_CONTAINER_OUTPUT: listing-only moves, the clocks named above leave the list. The selected clock and every other listed clock are unchanged.

## fix: run searches and fallbacks when no clock passes the Find checks (#1232)

- `config-UTILITY_SCIENCE_120` gains moved_output_swing, pitch_pickups, time_study_windows and time_study_windows_lcm_2 because the earlier clocks fail the Find checks and the remaining searches run.
- `variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP` gains moved_output_swing because the holding clocks fail the output lane check. The selected clock stays the same at its new index.
- `config-ROCKET_FUEL_60` loses the cut notice on phase_shifted_batch because unknown taker spacing prevents the search from stopping early.

## feature: try the shortest lower swing counts first on long lists (#1220)

- config-STONE_BRICK_HALF_DRILL_BELT — Listing-only move (Node generation; the site plans its tasks unchanged): builds with more than 8 eligible lower output swing counts now try the 8 shortest predicted periods (plus ties) first and skip the remaining counts once a counted stable clock is on offer. Alternatives drop from 64 to 11; the selected clock (`coordinated_sources`, `4d18b884c3fe…`, 1.154 wake-ups/min) is unchanged.

## fix: update inserters that two machines wake in one tick in the game's order

- config-METALLURGIC_SCIENCE_45 — Accepted: the game's notice order, backed by game captures. `time_study_windows_lcm_5_subtick` remains selected (`stable`, holds, 640-tick period, 45/s); wake-ups rise from 472.5 to 484.875 wake-ups/min (`6475d7261b4c…` → `f64b7e93263c…`), and the moved clock was recorded in Factorio 2.1.24 with seeded wake-ups and bins passing.
- variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN — Accepted: the game's notice order, backed by game captures. `euclidean_swings` remains selected (`stable`, holds, 1936-tick period, 240/s); wake-ups rise from 2387.603 to 2538.223 wake-ups/min (`6f902701aa0e…` → `561004d41830…`).
- config-AGRICULTURAL_SCIENCE_250 — Accepted: the game's notice order, backed by game captures. The selected clock (`takt_batches_observed_swings_2`, `997b3c3c1a04…`) is unchanged, and its measured wake-ups rise from 1890.975 to 1891.65 wake-ups/min (+0.675); unselected `euclidean_swings` also becomes `stable` at 250/s.
- config-ACCUMULATOR_320, config-ADVANCED_CIRCUIT_230, config-ADVANCED_CIRCUIT_240, config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED, config-ELECTROMAGNETIC_SCIENCE_480, config-GRENADE_240_FILLS_BELT_EXACTLY, config-IRON_BACTERIA_380_CULTIVATION, config-LDS_240, config-LOGISTIC_SCIENCE_240, config-MILITARY_SCIENCE_240, config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, config-UTILITY_SCIENCE_320_METERED_TAKERS, config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN, front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-moving, variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP, variants-SUPERCAPACITOR_960_11_WITNESS — Listing-only and results-digest moves from the game's notice order, backed by game captures; selected clocks, verdicts, holds, rates, and selected wake-ups are unchanged.

## feature: try one smaller Time Study clock after the first hold (#1208)

- config-ACCUMULATOR_320, config-IRON_BACTERIA_380_CULTIVATION, config-LDS_240, config-MILITARY_SCIENCE_240 — Listing-only moves: one smaller Time Study clock after the first hold adds an unstable `time_study_smaller` clock before composition; selections and base rows are unchanged.
- config-METALLURGIC_SCIENCE_45 — One smaller Time Study clock after the first hold selects `time_study_windows_lcm_5_subtick` (`time_study_smaller`), lowering wake-ups from 701.719 to 472.5 wake-ups/min on a counter from 64 to 640 ticks; its stable verdict is sampled. Approved by abucnasty.

## fix: judge the recovery of a partial copy (#1202)

- config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN — the sample states the shared-lane takers' positions (config hash moves), and copy 4 (the partial copy) is now judged at its share instead of left unjudged; the results hash moves on the four stable alternatives (`round_robin_polling`, `round_robin_polling_per_hand`, `coordinated_sources`, `short_period`) with the judged partial-copy assessment and proof ledger. Selection, verdicts, windows and clock hashes are unchanged.
- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK — the sample states the shared-lane takers' positions; only `config_sha256` moves.
- variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP — built from the Inserter crafting 240 sample; only `config_sha256` moves.
- variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS — built from the Inserter crafting 240 sample; only `config_sha256` moves.

## feature: retire the LCM Override and Exclude from LCM settings

- config-LDS_240 — The sample's LCM Override of 3 is removed with the setting, so the generator chooses the period. It selects Coordinated Sources at 187.5 wake-ups/min on a 96-tick period, up from 87.5 at 288 ticks. Approved by abucnasty.
- config-METALLURGIC_SCIENCE_45 — The sample's LCM Override of 5 is removed with the setting, so the generator chooses the period. It selects Coordinated Sources at 701.719 wake-ups/min on a 64-tick period, up from 472.5 at 640 ticks. Its stable verdict comes from sampled periods, not a proved repeat as the pinned clock had; the game recording holds. Approved by abucnasty.
- variants-STEEL_PLATE_26_WAGON_CHEST_IRON_ORE_OUT_OF_PERIOD — Retired with Exclude from LCM, the setting it tested; its record file is removed.

## fix: judge Automation 120's feed belt per copy, and label assumed copy spacing (#1196)

- config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER — the sample states belt 1 per copy (each copy has its own foundry feed): its config hash moves, and each listed clock's results hash moves with its insights (the two shared-lane warnings for belt 1 go, the per-copy feed insights come). Selection, verdicts, windows and clock hashes are unchanged.

## feature: list repeated-group clocks sooner (#1193)

- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY — Search deeper now lists the region clock. The default still selects Coordinated Sources.
- config-GRENADE_240_FILLS_BELT_EXACTLY — The default selects tightened Coordinated Sources at 127.768 wake-ups/min. Search deeper still lists the region clocks.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT — Search deeper now lists the region clock. The default still selects Coordinated Sources.
- config-UTILITY_SCIENCE_320_METERED_TAKERS — Default Generate skips the region search to list the other clocks sooner. It selects tightened Coordinated Sources at 935.417 wake-ups/min. Search deeper still selects the region clock at 402.083 wake-ups/min.
- variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP — Search deeper now lists the region clock. The default still selects Coordinated Sources.
- variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP — Search deeper now lists the region clock. The default still selects Coordinated Sources.

## fix: run priced proof only when Search deeper asks for it (#1189)

- config-ADVANCED_CIRCUIT_230 — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-AGRICULTURAL_SCIENCE_250 — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-AUTOMATION_SCIENCE_240 — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-ELECTRIC_FURNACE_20 — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-ELECTRONIC_CIRCUIT_2_BELT_CHEST — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-GRENADE_240_FILLS_BELT_EXACTLY — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-IRON_BACTERIA_380_CULTIVATION — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-IRON_PLATE_80_CAR_CHEST — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-LITHIUM_PLATE_80_SILO_CHEST — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-METALLURGIC_SCIENCE_45 — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-PRODUCTION_SCIENCE_120_TWO_BELTS — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-ROCKET_FUEL_60 — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-STEEL_PLATE_26_WAGON_CHEST — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-STONE_BRICK_120_DRILL_DIRECT_INSERT — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-STONE_BRICK_HALF_DRILL_BELT — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-UTILITY_SCIENCE_320_METERED_TAKERS — the selected clock keeps its ordinary proof ledger without a priced proof.
- config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN — the selected clock keeps its ordinary proof ledger without a priced proof.
- containers-container-car-mixed — the selected clock keeps its ordinary proof ledger without a priced proof.
- containers-container-tank-mixed — the selected clock keeps its ordinary proof ledger without a priced proof.
- containers-container-wagon-filtered — the selected clock keeps its ordinary proof ledger without a priced proof.
- containers-container-wagon-legendary-mixed — the selected clock keeps its ordinary proof ledger without a priced proof.
- containers-container-wagon-legendary — the selected clock keeps its ordinary proof ledger without a priced proof.
- containers-container-wagon-normal — the selected clock keeps its ordinary proof ledger without a priced proof.
- fluid-copper-fast-ore — the selected clock keeps its ordinary proof ledger without a priced proof.
- fluid-copper-recording — the selected clock keeps its ordinary proof ledger without a priced proof.
- fluid-iron-recording — the selected clock keeps its ordinary proof ledger without a priced proof.
- fluid-iron-sweep-001-plain — the selected clock keeps its ordinary proof ledger without a priced proof.
- fluid-iron-sweep-002-plain — the selected clock keeps its ordinary proof ledger without a priced proof.
- fluid-iron-sweep-066-fast-ore — the selected clock keeps its ordinary proof ledger without a priced proof.
- fluid-iron-sweep-206-calcite — the selected clock keeps its ordinary proof ledger without a priced proof.
- fluid-iron-sweep-208-calcite — the selected clock keeps its ordinary proof ledger without a priced proof.
- variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN — the selected clock keeps its ordinary proof ledger without a priced proof.
- variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING — the selected clock keeps its ordinary proof ledger without a priced proof.
- variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS — the selected clock keeps its ordinary proof ledger without a priced proof.
- variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP — the selected clock keeps its ordinary proof ledger without a priced proof.
- variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS — the selected clock keeps its ordinary proof ledger without a priced proof.
- variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP — the selected clock keeps its ordinary proof ledger without a priced proof.
- variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP — the selected clock keeps its ordinary proof ledger without a priced proof.
- variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP — the selected clock keeps its ordinary proof ledger without a priced proof.
- variants-STEEL_HUB_26_CONTAINER_OUTPUT — the selected clock keeps its ordinary proof ledger without a priced proof.
- variants-STEEL_PLATE_26_WAGON_CHEST_IRON_ORE_OUT_OF_PERIOD — the selected clock keeps its ordinary proof ledger without a priced proof.
- variants-SUPERCAPACITOR_960_11_WITNESS — the selected clock keeps its ordinary proof ledger without a priced proof.

## feature: prove repeats for the selected clock (#1184)

The selected results digests include the priced proof outcome. Each move updates the fields listed below.

- config-ADVANCED_CIRCUIT_230 — `priced_proof` and `proof_ledger`.
- config-AGRICULTURAL_SCIENCE_250 — `priced_proof` and `proof_ledger`.
- config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER — `priced_proof` and `proof_ledger`.
- config-AUTOMATION_SCIENCE_240 — `priced_proof` and `proof_ledger`.
- config-ELECTRIC_FURNACE_20 — `priced_proof` and `proof_ledger`.
- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED — `priced_proof` and `proof_ledger`.
- config-ELECTRONIC_CIRCUIT_2_BELT_CHEST — `priced_proof` and `proof_ledger`.
- config-GRENADE_240_FILLS_BELT_EXACTLY — `priced_proof` and `proof_ledger`.
- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK — `priced_proof` and `proof_ledger`.
- config-IRON_BACTERIA_380_CULTIVATION — `priced_proof` and `proof_ledger`.
- config-IRON_PLATE_80_CAR_CHEST — `priced_proof` and `proof_ledger`.
- config-LITHIUM_PLATE_80_SILO_CHEST — `priced_proof` and `proof_ledger`.
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT — `priced_proof` and `proof_ledger`.
- config-METALLURGIC_SCIENCE_45 — `priced_proof` and `proof_ledger`.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT — `priced_proof` and `proof_ledger`.
- config-PRODUCTION_SCIENCE_120_TWO_BELTS — `priced_proof` and `proof_ledger`.
- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN — `priced_proof` and `proof_ledger`.
- config-ROCKET_FUEL_60 — `priced_proof` and `proof_ledger`.
- config-STEEL_PLATE_26_WAGON_CHEST — `priced_proof` and `proof_ledger`.
- config-STONE_BRICK_120_DRILL_DIRECT_INSERT — `priced_proof` and `proof_ledger`.
- config-STONE_BRICK_HALF_DRILL_BELT — `priced_proof` and `proof_ledger`.
- config-UTILITY_SCIENCE_320_METERED_TAKERS — `priced_proof` and `proof_ledger`.
- config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN — `priced_proof` and `proof_ledger`. Records `judgment_failed` on 65 sampled rows.
- containers-container-car-mixed — `priced_proof` and `proof_ledger`.
- containers-container-tank-mixed — `priced_proof` and `proof_ledger`.
- containers-container-wagon-filtered — `priced_proof` and `proof_ledger`.
- containers-container-wagon-legendary — `priced_proof` and `proof_ledger`.
- containers-container-wagon-legendary-mixed — `priced_proof` and `proof_ledger`.
- containers-container-wagon-normal — `priced_proof` and `proof_ledger`.
- fluid-copper-fast-ore — `priced_proof` and `proof_ledger`.
- fluid-copper-recording — `priced_proof` and `proof_ledger`.
- fluid-iron-recording — `priced_proof` and `proof_ledger`.
- fluid-iron-sweep-001-plain — `priced_proof` and `proof_ledger`.
- fluid-iron-sweep-002-plain — `priced_proof` and `proof_ledger`.
- fluid-iron-sweep-066-fast-ore — `priced_proof` and `proof_ledger`.
- fluid-iron-sweep-206-calcite — `priced_proof` and `proof_ledger`.
- fluid-iron-sweep-208-calcite — `priced_proof` and `proof_ledger`.
- variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN — `priced_proof` and `proof_ledger`.
- variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING — `priced_proof` and `proof_ledger`.
- variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS — `priced_proof` and `proof_ledger`.
- variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP — `priced_proof` and `proof_ledger`.
- variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS — `priced_proof` and `proof_ledger`.
- variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP — `priced_proof` and `proof_ledger`.
- variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP — `priced_proof` and `proof_ledger`.
- variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP — `priced_proof` and `proof_ledger`.
- variants-STEEL_HUB_26_CONTAINER_OUTPUT — `priced_proof` and `proof_ledger`.
- variants-STEEL_PLATE_26_WAGON_CHEST_IRON_ORE_OUT_OF_PERIOD — `priced_proof` and `proof_ledger`.
- variants-SUPERCAPACITOR_960_11_WITNESS — `priced_proof` and `proof_ledger`.

## feature: narrow enable windows by late openings and carry backoff

- config-ELECTRIC_FURNACE_20 — The selected clock `takt_batches_observed` adjusts enable windows on `inserter:6`. Wake-ups fall from 37.500 to 4.167 per minute per copy.
- config-ELECTRONIC_CIRCUIT_2_BELT_CHEST — The selected clock `coordinated_sources` adjusts enable windows on `inserter:4`. Wake-ups fall from 74.457 to 59.211 per minute per copy.
- config-LDS_240 — The selected clock `takt_batches_observed_swings_6` adjusts enable windows on `inserter:1`, `inserter:10`, `inserter:2`, `inserter:9`. Wake-ups fall from 125.000 to 87.500 per minute per copy.
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT — The selected clock `coordinated_sources` adjusts enable windows on `inserter:1`, `inserter:7`. Wake-ups fall from 75.000 to 37.500 per minute per copy.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT — The selected clock `coordinated_sources` adjusts enable windows on `inserter:11`, `inserter:12`, `inserter:2`, `inserter:21`, `inserter:22`, `inserter:9`. Wake-ups fall from 2422.500 to 1777.500 per minute per copy.
- config-ROCKET_FUEL_60 — The selected clock `takt_batches_observed` adjusts enable windows on `inserter:2`, `inserter:3`, `inserter:4`. Wake-ups fall from 730.195 to 507.656 per minute per copy.
- variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP — The selected clock `coordinated_sources` adjusts enable windows on `inserter:11`, `inserter:12`, `inserter:2`, `inserter:21`, `inserter:22`, `inserter:9`. Wake-ups fall from 2422.500 to 1777.500 per minute per copy.

## feature: distinguish proved and sampled clock results

- All 106 jobs: each listed clock's results digest includes the proof ledger. The original digest components, clocks, windows, verdicts, rates, wake-ups and selections match the base.

## feature: merge close clock windows onto one decider
- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: the shorter-period Round-Robin Polling clock shares a decider (9 → 8, 2,065.5 → 1,924.875 wake-ups/min).
- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK: selected Coordinated Sources shares a decider (7 → 6, 0 wake-ups/min); two Round-Robin Polling clocks also share deciders (7 → 5 and 7 → 6, both 450 wake-ups/min).
- config-LITHIUM_PLATE_80_SILO_CHEST: Takt Batches shares a decider at both settings (5 → 4 at 26.667 wake-ups/min, and 6 → 5 at 103.333 → 96.667 wake-ups/min).
- variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP: selected Coordinated Sources shares a decider (7 → 6, 0 wake-ups/min); two Round-Robin Polling clocks also share deciders (7 → 5 and 7 → 6, both 450 wake-ups/min).
- variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS: Time-Study Windows shares two deciders (6 → 4, 912.5 → 900 wake-ups/min).

## feature: store machine recipes as { name, quality } in format 2
- All 105 jobs: machine recipes store { name, quality }; only config_sha256 moved, every clock, window, rate, verdict and results digest matches the base.

## fix: group repeated clock insights (#1157)
- config-ELECTROMAGNETIC_SCIENCE_480: results_sha256 only for euclidean_swings, takt_batches_observed_swings_3, takt_batches_observed_swings_4 and time_study_windows; the output-belt join insight changed

## feature: store items as { name, quality } in config format 2

- All 105 jobs: config format 2 moves `config_sha256` and `results_sha256` with the item shape. All clocks, windows, rates and verdicts match the base.

## feature: every belt has two lanes, and an unpicked lane is empty

- Every job built from a converted config (26 jobs, listed in the pull request body): only `config_sha256` moved; every value is equal.

## feature: tighten enable windows in a second pass

- config-ACCUMULATOR_320 — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:10`, `inserter:5`, `inserter:7`, `inserter:9`. Wake-ups fall from 29.630 to 0.000 per minute per copy.
- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:6`, `inserter:7`. Wake-ups fall from 1705.500 to 1407.375 per minute per copy.
- config-ELECTROMAGNETIC_SCIENCE_330 — The selected clock `takt_batches_observed` uses narrower enable windows on `inserter:1`, `inserter:2`, `inserter:3`. Wake-ups fall from 146.591 to 68.182 per minute per copy.
- config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:4`. Wake-ups fall from 63.750 to 60.000 per minute per copy.
- config-IRON_PLATE_80_CAR_CHEST — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:1`, `inserter:2`. Wake-ups fall from 59.375 to 49.375 per minute per copy.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:11`, `inserter:12`, `inserter:21`, `inserter:22`. Wake-ups fall from 2730.000 to 2422.500 per minute per copy.
- variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:11`, `inserter:12`, `inserter:21`, `inserter:22`. Wake-ups fall from 2730.000 to 2422.500 per minute per copy.

## perf: defer swing counts whose wake-ups the long run cannot count

- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED — The selected clock `coordinated_sources` is unchanged at 1705.500 wake-ups per minute per copy. The list drops `takt_batches_observed_swings_2`, `takt_batches_observed_swings_3`: their periods (48,400 and 72,600 ticks) are too long for the long run to count wake-ups, so they rank below the stable clock with counted wake-ups and are no longer made.
- config-STONE_BRICK_HALF_DRILL_BELT — The selected clock `coordinated_sources` is unchanged at 1.154 wake-ups per minute per copy. The list drops `takt_batches_observed_swings_99`, `takt_batches_observed_swings_98`, `takt_batches_observed_swings_97`, `takt_batches_observed_swings_95`, `takt_batches_observed_swings_94`, `takt_batches_observed_swings_93`, `takt_batches_observed_swings_91`, `takt_batches_observed_swings_90`, `takt_batches_observed_swings_89`, `takt_batches_observed_swings_87`, `takt_batches_observed_swings_86`, `takt_batches_observed_swings_85`, `takt_batches_observed_swings_83`, `takt_batches_observed_swings_82`, `takt_batches_observed_swings_81`, `takt_batches_observed_swings_79`, `takt_batches_observed_swings_78`, `takt_batches_observed_swings_77`, `takt_batches_observed_swings_75`, `takt_batches_observed_swings_73`, `takt_batches_observed_swings_71`, `takt_batches_observed_swings_69`, `takt_batches_observed_swings_67`, `takt_batches_observed_swings_65`, `takt_batches_observed_swings_63`, `takt_batches_observed_swings_61`, `takt_batches_observed_swings_59`, `takt_batches_observed_swings_57`, `takt_batches_observed_swings_55`, `takt_batches_observed_swings_53`, `takt_batches_observed_swings_51`, `takt_batches_observed_swings_49`, `takt_batches_observed_swings_47`, `takt_batches_observed_swings_45`, `takt_batches_observed_swings_43`, `takt_batches_observed_swings_41`, `takt_batches_observed_swings_39` (periods of 37,440 to 95,040 ticks): the long run cannot count their wake-ups, so they rank below the stable clock with counted wake-ups and are no longer made.

## feature: tighten more verified enable windows

- blocked-blocked-output-turbo-stack-3 — The selected clock `phase_shifted_batch` uses narrower enable windows on `inserter:1`. Wake-ups stay at 2.500 per minute per copy.
- config-ACCUMULATOR_320 — The selected clock `coordinated_sources` adjusts enable windows on `inserter:3`, `inserter:4`. Wake-ups stay at 29.630 per minute per copy.
- config-ELECTRIC_FURNACE_20 — The selected clock `takt_batches_observed` adjusts enable windows on `inserter:2`. Wake-ups stay at 37.500 per minute per copy.
- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:3`, `inserter:4`, `inserter:6`, `inserter:7`. Wake-ups fall from 2004.750 to 1705.500 per minute per copy.
- config-ELECTROMAGNETIC_SCIENCE_330 — The selected clock `takt_batches_observed` uses narrower enable windows on `inserter:1`, `inserter:2`, `inserter:3`. Wake-ups fall from 177.273 to 146.591 per minute per copy.
- config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:4`. Wake-ups stay at 63.750 per minute per copy.
- config-IRON_PLATE_80_CAR_CHEST — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:1`, `inserter:2`. Wake-ups fall from 137.500 to 59.375 per minute per copy.
- config-LDS_240 — The selected clock `takt_batches_observed_swings_6` uses narrower enable windows on `inserter:1`, `inserter:10`, `inserter:11`, `inserter:2`, `inserter:5`, `inserter:9`. Wake-ups fall from 178.125 to 125.000 per minute per copy.
- config-MILITARY_SCIENCE_240 — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:1`, `inserter:2`, `inserter:3`, `inserter:4`, `inserter:5`, `inserter:6`, `inserter:7`, `inserter:8`. Wake-ups fall from 450.000 to 360.000 per minute per copy.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:11`, `inserter:12`, `inserter:2`, `inserter:21`, `inserter:22`, `inserter:9`. Wake-ups fall from 3067.500 to 2730.000 per minute per copy.
- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:11`, `inserter:5`, `inserter:6`, `inserter:7`, `inserter:9`. Wake-ups fall from 487.500 to 308.750 per minute per copy.
- config-ROCKET_FUEL_60 — The selected clock `takt_batches_observed` uses narrower enable windows on `inserter:3`. Wake-ups fall from 786.445 to 730.195 per minute per copy.
- config-UTILITY_SCIENCE_120 — The selected clock `takt_batches_observed` uses narrower enable windows on `inserter:2`. Wake-ups fall from 21.429 to 5.357 per minute per copy.
- config-UTILITY_SCIENCE_320_METERED_TAKERS — The selected clock `coordinated_sources_region` uses narrower enable windows on `inserter:12`, `inserter:2`, `inserter:7`. Wake-ups fall from 500.000 to 402.083 per minute per copy.
- front-front-exit-turbo-mirrored-backed-different-items — The selected clock `takt_batches_swings_1` uses narrower enable windows on `inserter:1`. Wake-ups fall from 112.500 to 81.818 per minute per copy.
- front-front-exit-turbo-mirrored-moving-config-different-items — The selected clock `takt_batches_swings_1` uses narrower enable windows on `inserter:1`. Wake-ups fall from 112.500 to 81.818 per minute per copy.
- front-front-exit-turbo-unmirrored-backed-different-items — The selected clock `takt_batches_swings_1` uses narrower enable windows on `inserter:1`. Wake-ups fall from 112.500 to 81.818 per minute per copy.
- front-front-exit-turbo-unmirrored-moving-config-different-items — The selected clock `takt_batches_swings_1` uses narrower enable windows on `inserter:1`. Wake-ups fall from 112.500 to 81.818 per minute per copy.
- pickup-electromagnetic-turbo-straight-belt-backed — The selected clock `takt_batches_swings_1` uses narrower enable windows on `inserter:1`. Wake-ups fall from 112.500 to 81.818 per minute per copy.
- pickup-electromagnetic-turbo-straight-belt-moving — The selected clock `takt_batches_swings_1` uses narrower enable windows on `inserter:1`. Wake-ups fall from 112.500 to 81.818 per minute per copy.
- pickup-electromagnetic-turbo-underground-entrance-backed — The selected clock `takt_batches_swings_1` uses narrower enable windows on `inserter:1`. Wake-ups fall from 112.500 to 81.818 per minute per copy.
- pickup-electromagnetic-turbo-underground-entrance-moving — The selected clock `takt_batches_swings_1` uses narrower enable windows on `inserter:1`. Wake-ups fall from 112.500 to 81.818 per minute per copy.
- pickup-electromagnetic-turbo-underground-exit-backed — The selected clock `takt_batches_swings_1` uses narrower enable windows on `inserter:1`. Wake-ups fall from 112.500 to 81.818 per minute per copy.
- pickup-electromagnetic-turbo-underground-exit-moving — The selected clock `takt_batches_swings_1` uses narrower enable windows on `inserter:1`. Wake-ups fall from 112.500 to 81.818 per minute per copy.
- variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:11`, `inserter:12`, `inserter:2`, `inserter:21`, `inserter:22`, `inserter:9`. Wake-ups fall from 3067.500 to 2730.000 per minute per copy.
- variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP — The selected clock `euclidean_swings` uses narrower enable windows on `inserter:2`, `inserter:4`. Wake-ups fall from 769.219 to 599.766 per minute per copy.

## feature: tighten enable windows on the selected clock

- blocked-blocked-output-turbo-stack-3 — The selected clock `phase_shifted_batch` uses narrower enable windows on `inserter:1`, `inserter:2`. Wake-ups fall from 25.000 to 2.500 per minute per copy.
- config-ACCUMULATOR_320 — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:3`, `inserter:4`, `inserter:6`, `inserter:8`. Wake-ups fall from 696.296 to 29.630 per minute per copy.
- config-ELECTRIC_FURNACE_20 — The selected clock `takt_batches_observed` uses narrower enable windows on `inserter:2`. Wake-ups fall from 62.500 to 37.500 per minute per copy.
- config-ELECTROMAGNETIC_SCIENCE_330 — The selected clock `takt_batches_observed` uses narrower enable windows on `inserter:1`, `inserter:2`. Wake-ups fall from 196.023 to 177.273 per minute per copy.
- config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:4`. Wake-ups fall from 71.250 to 63.750 per minute per copy.
- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:1`, `inserter:2`, `inserter:3`, `inserter:4`, `inserter:8`. Wake-ups fall from 300.000 to 0.000 per minute per copy.
- config-LDS_240 — The selected clock `takt_batches_observed_swings_6` uses narrower enable windows on `inserter:11`, `inserter:5`. Wake-ups fall from 190.625 to 178.125 per minute per copy.
- config-MILITARY_SCIENCE_240 — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:1`, `inserter:2`, `inserter:3`, `inserter:4`, `inserter:5`, `inserter:6`, `inserter:7`, `inserter:8`. Wake-ups fall from 630.000 to 450.000 per minute per copy.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:11`, `inserter:12`, `inserter:21`, `inserter:22`. Wake-ups fall from 3195.000 to 3067.500 per minute per copy.
- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:6`, `inserter:9`. Wake-ups fall from 620.000 to 487.500 per minute per copy.
- config-UTILITY_SCIENCE_120 — The selected clock `takt_batches_observed` uses narrower enable windows on `inserter:1`. Wake-ups fall from 42.857 to 21.429 per minute per copy.
- config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT — The selected clock `time_study_windows` uses narrower enable windows on `inserter:2`. Wake-ups fall from 21.429 to 0.000 per minute per copy.
- config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:22`, `inserter:23`, `inserter:25`, `inserter:26`, `inserter:5`, `inserter:6`, `inserter:7`, `inserter:8`. Wake-ups fall from 450.000 to 278.571 per minute per copy.
- variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:1`, `inserter:2`, `inserter:3`, `inserter:4`, `inserter:8`. Wake-ups fall from 300.000 to 0.000 per minute per copy.
- variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP — The selected clock `coordinated_sources` uses narrower enable windows on `inserter:11`, `inserter:12`, `inserter:21`, `inserter:22`. Wake-ups fall from 3195.000 to 3067.500 per minute per copy.

## feature: count hand room inside time-study windows

- config-FLYING_ROBOT_FRAME_80 — Moved Output Swing opens the input windows for fewer ticks and still holds at 80/s over 288 ticks. Wake-ups fall from 75 to 25 per minute per copy.
- config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END — Shorter Time-Study Windows give Coordinated Sources a lower-cost clock. It replaces the longer Takt Batches repeat at the same rate and lowers wake-ups from 75 to 71.25 per minute.
- config-PRODUCTION_SCIENCE_120_TWO_BELTS, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP — Time-Study Windows holds with shorter inputs around evenly spaced output swings. Coordinated Sources uses those parts and replaces Euclidean Swings, lowering wake-ups from 53.57 to 10.71 per minute.
- config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT — Shorter Time-Study Windows replaces Coordinated Sources and lowers wake-ups from 32.14 to 21.43 per minute.
- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP — Shorter Time-Study Windows lowers wake-ups from 654.55 to 81.82 per minute and adds a region-lifted clock. The full-room composition keeps the selected Coordinated Sources clock.
- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN — Shorter Time-Study Windows lowers wake-ups from 2,243.94 to 1,181.68 per minute. Coordinated Sources stays selected.
- variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP — Shorter Time-Study Windows lowers wake-ups from 2,115.70 to 1,270.55 per minute. Euclidean Swings stays selected.

## fix: widen single-swing fractional input windows (#1077)

Two jobs select Coordinated Sources as single-swing direct feeds supply the 528-tick Euclidean Swings plan.

- config-ADVANCED_CIRCUIT_240, variants-ADVANCED_CIRCUIT_240_BACKED_UP — Coordinated Sources replaces Takt Batches at a stable 240/s. Simulator wakeups fall from 422.73 to 368.18 per minute. The region lift fails its stability check and leaves the list.

Three jobs offer higher rates from Euclidean Swings.

- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP — Direct feeds bring Euclidean Swings from an unstable 103.53/s to a stable 240/s. The regular and per-hand clocks replace two Round-Robin Polling clocks with identical enable windows.
- config-UTILITY_SCIENCE_320_METERED_TAKERS — More direct feeds pick up, raising the unstable Euclidean Swings rate from 53.33/s to 64/s.

Five jobs move only in their result digests.

- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP — Direct feeds raise Euclidean Swings planning output from 0 to 128 items per period.
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS — Direct feeds raise Euclidean Swings planning output from 0 to 64 items per period.
- config-LDS_240 — Wider single-swing enable windows change the planning history in Euclidean Swings, its per-hand clock, and Coordinated Sources.

## fix: try longer clock repeats (#1071)

Three jobs select a longer clock. All three keep their verdict, hold flag and production rate.

- config-ELECTRONIC_CIRCUIT_2_BELT_CHEST — Coordinated Sources uses the 960-tick Takt Batches repeat. The copper cable inserter opens seven times in 960 ticks, down from eight, and the second output window closes earlier. Simulator wakeups fall from 82.50 to 74.46 per minute and signals fall from 52.50 to 48.26 per minute. Simulator recovery rises from 480 to 960 ticks. In Factorio 2.1.24 the clock holds at 2/s. Recovery from cutting copper cable rises from 784 to 4,192 ticks, recovery from cutting iron plates rises from 4,488 to 4,528 ticks, and recovery from blocking output stays at 4,008 ticks.
- config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END — The Takt Batches repeat has 11 openings in 960 ticks, down from 12 under Coordinated Sources over the same span. Simulator wakeups stay at 75 per minute, signals fall from 45 to 41.25 per minute, and simulator recovery stays at 0 ticks.
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT — The 1,152-tick Coordinated Sources clock uses the longer Takt Batches repeat. Inserters 3 and 5 each open once over 1,152 ticks, down from eight openings each over the same span. Simulator wakeups stay at 75 per minute, signals fall from 118.75 to 96.875 per minute, and simulator recovery rises from 576 to 1,152 ticks. In Factorio 2.1.24 the recorded copy holds at 40/s and both losses still recover in 3,776 ticks.

Seventeen jobs offer more alternatives from the longer Takt Batches search and keep their selected clocks.

- config-ADVANCED_CIRCUIT_240, variants-ADVANCED_CIRCUIT_240_BACKED_UP — Add the LCM 22 and 33 clocks.
- config-AUTOMATION_SCIENCE_240 — Adds the LCM 4 and 6 clocks.
- config-ELECTRIC_FURNACE_20 — Adds the LCM 18 clock.
- config-GRENADE_240_FILLS_BELT_EXACTLY, front-front-entrance-turbo-mirrored-moving-different-items, front-front-entrance-turbo-unmirrored-moving-different-items, overhood-over-hood-turbo-mirrored-moving-different-items, overhood-over-hood-turbo-unmirrored-moving-different-items — Add the LCM 2 and 3 clocks.
- config-PRODUCTION_SCIENCE_120_TWO_BELTS, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP — Add the LCM 12 and 18 clocks.
- config-ROCKET_FUEL_60 — Adds the LCM 8 and 12 clocks.
- front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-moving — Add the LCM 22 clock.
- variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP — Adds the LCM 4 and 6 clocks.

## fix: keep recorded clocks within the Takt output allowance (#1068)

23 jobs have changes to the alternatives they offer or how those alternatives were made. The selected clocks keep their windows, verdicts, hold flags, rates and recorded wake-ups.

- blocked-blocked-output-turbo-stack-3 — Time-Study Windows offers the same 1,440-tick clock after the Takt continuation drops 135 items against 120.
- config-ADVANCED_CIRCUIT_240, variants-ADVANCED_CIRCUIT_240_BACKED_UP — The 24-tick regional clock uses a different planning reference after the source parts change.
- config-AGRICULTURAL_SCIENCE_250 — A stable one-swing Takt clock takes the place of the five-swing primary. It supplies a new 480-tick Coordinated Sources clock. The separate one-, three-, four-, six- and seven-swing Takt entries leave the list.
- config-COPPER_CABLE_FAST, config-ELECTRONIC_CIRCUIT_LONG_HANDED — The one-swing Takt plans exceed the allowed output in 120 ticks, at 12 items against 8 and 6 against 4, respectively.
- config-LDS_240 — Four- and five-swing Takt exceed their allowances at 208 against 192 and 256 against 240. Three Round-Robin Polling clocks leave after their branch plan drops 64 against 48. The 96-tick Coordinated Sources clock uses different parts.
- config-LITHIUM_PLATE_80_SILO_CHEST — Five-swing Takt drops 256 against 240 in the 1,080-tick plan.
- config-STONE_BRICK_120_DRILL_DIRECT_INSERT — Seven- and eight-swing Takt drop 352 against 336 and 400 against 384 in planning.
- config-STONE_BRICK_HALF_DRILL_BELT — Twenty-swing Takt drops 42 against 40 in its 4,800-tick replay.
- config-UTILITY_SCIENCE_320_METERED_TAKERS — Both the one- and two-swing Takt plans drop 1,552 against 1,536 over 5,184 ticks.
- config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN — One-swing Takt drops 400 against 384 in the 1,344-tick plan. Checked grouped parts supply the 168-tick composition.
- front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-unmirrored-backed-different-items, pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-exit-backed — Two-swing Takt drops 368 against 352 in the 704-tick plan.
- front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-moving — Four-swing Takt accumulates two extra items every period in the continuation replay.
- variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING — The primary Takt replay drops 48 against 32 in 72 ticks.

## fix: count full clock cycles and prefer shorter ties (#1069)

The simulator measures wakeups and signals over every update of a complete steady repeat. Ranking compares recovery in elapsed ticks and then prefers the shorter period when the preceding keys tie. The 101-job comparison has ten selection moves and no verdict, hold or production-rate changes.

- config-ELECTRONIC_CIRCUIT_2_BELT_CHEST — The full-repeat count gives Coordinated Sources and Takt Batches 82.5 wakes/min over 480 ticks. They tie on every ranking key, so the maker omits the composed clock and selects Takt Batches. The replacement holds at 2/s in Factorio 2.1.24.
- front-front-entrance-turbo-mirrored-backed-same-item, front-front-entrance-turbo-mirrored-moving-same-item, front-front-entrance-turbo-unmirrored-backed-same-item, front-front-entrance-turbo-unmirrored-moving-same-item — Takt Batches now closes inserter 2 at tick 194, formerly 198. Over the same 960 updates the incumbent wakes once and the replacement wakes zero times (3.75 → 0 wakes/min). All four replacements hold at 6/s in Factorio 2.1.24.
- overhood-over-hood-turbo-mirrored-backed-same-item, overhood-over-hood-turbo-mirrored-moving-same-item, overhood-over-hood-turbo-unmirrored-backed-same-item, overhood-over-hood-turbo-unmirrored-moving-same-item — The same earlier closure removes one wake per 960 updates (3.75 → 0 wakes/min). All four replacements hold at 6/s in Factorio 2.1.24.
- variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS — With full-repeat signals, Takt Batches first wins on signals. Its composition wins on wakeups and replaces Euclidean Swings with Coordinated Sources (250 → 100 wakes/min on the same basis, period 96 → 288 ticks). Both recover in 288 elapsed ticks. Enable windows rise from eight to 24 with the longer period. The regular build still offers the pinned Euclidean Swings clock.
- config-UTILITY_SCIENCE_320_METERED_TAKERS — The same clock reports 500 wakes/min, up from 498.707. On the common span of 5,184 updates, the old 718 counted events give 498.611 wakes/min. With the boundary included, the full-repeat replay counts 720 wakes and 528 signals, compared with 527 old signals (365.972 → 366.667 signals/min on that span). The selection and its output stay the same.

The remaining records have the same selections. Their result digests reflect the full-repeat counters, elapsed recovery and changes in the order of the clocks.

- blocked-blocked-output-turbo-stack-1, blocked-blocked-output-turbo-stack-2, blocked-blocked-output-turbo-stack-3, blocked-blocked-output-turbo-stack-4
- config-ACCUMULATOR_320, config-ADVANCED_CIRCUIT_230, config-ADVANCED_CIRCUIT_240, config-AGRICULTURAL_SCIENCE_250, config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER, config-AUTOMATION_SCIENCE_240, config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, config-COPPER_CABLE_FAST, config-ELECTRIC_FURNACE_20, config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED, config-ELECTROMAGNETIC_SCIENCE_330, config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END, config-ELECTRONIC_CIRCUIT_LONG_HANDED, config-FLYING_ROBOT_FRAME_80, config-GRENADE_240_FILLS_BELT_EXACTLY, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-IRON_BACTERIA_380_CULTIVATION, config-IRON_GEAR_WHEEL_BULK, config-IRON_ORE_VOIDER_400_EXACT_SPEED, config-IRON_ORE_VOIDER_400_OVERBEACONED, config-IRON_PLATE_80_CAR_CHEST, config-LDS_240, config-LITHIUM_PLATE_80_SILO_CHEST, config-LOGISTIC_SCIENCE_240, config-LOGISTIC_SCIENCE_240_DIRECT_INSERT, config-METALLURGIC_SCIENCE_45, config-MILITARY_SCIENCE_240, config-PROCESSING_UNIT_15_CHEST_FED, config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, config-PRODUCTION_SCIENCE_120_TWO_BELTS, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, config-ROCKET_FUEL_60, config-STEEL_PLATE_26_WAGON_CHEST, config-STONE_BRICK_120_DRILL_DIRECT_INSERT, config-STONE_BRICK_HALF_DRILL_BELT, config-UTILITY_SCIENCE_120, config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT, config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN
- containers-container-car-mixed, containers-container-tank-mixed, containers-container-wagon-filtered, containers-container-wagon-legendary, containers-container-wagon-legendary-mixed, containers-container-wagon-normal
- fluid-copper-fast-ore, fluid-copper-recording, fluid-iron-recording, fluid-iron-sweep-001-plain, fluid-iron-sweep-002-plain, fluid-iron-sweep-066-fast-ore, fluid-iron-sweep-206-calcite, fluid-iron-sweep-208-calcite
- front-front-entrance-turbo-mirrored-backed-different-items, front-front-entrance-turbo-mirrored-moving-different-items, front-front-entrance-turbo-unmirrored-backed-different-items, front-front-entrance-turbo-unmirrored-moving-different-items, front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-backed-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items
- overhood-over-hood-turbo-mirrored-backed-different-items, overhood-over-hood-turbo-mirrored-moving-different-items, overhood-over-hood-turbo-unmirrored-backed-different-items, overhood-over-hood-turbo-unmirrored-moving-different-items
- pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-backed, pickup-electromagnetic-turbo-underground-exit-moving, pickup-same-item-turbo-straight-belt-backed, pickup-same-item-turbo-straight-belt-moving, pickup-same-item-turbo-underground-entrance-backed, pickup-same-item-turbo-underground-entrance-moving, pickup-same-item-turbo-underground-exit-backed, pickup-same-item-turbo-underground-exit-moving
- variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP, variants-STEEL_HUB_26_CONTAINER_OUTPUT, variants-STEEL_PLATE_26_WAGON_CHEST_IRON_ORE_OUT_OF_PERIOD

## feature: hold an arm while its producer's fluid output is full (#1066)

- fluid-iron-sweep-110-standard-plate-arm: Live stock for the paced caster changes the `takt_batches_observed` result digest. Its clock-only run starts 136 crafts and draws 2,720 fluid, down from 137 crafts and 2,740 fluid. The selected clock and verdict stay the same.

## fix: leave the decider of an unwired arm out of the paste

The clock hashes changed when the fluid blueprints dropped the unwired plate arm's decider and any modulo combinator that served only that arm.

- fluid-copper-fast-ore, fluid-copper-recording, fluid-iron-recording
- fluid-iron-sweep-001-plain, fluid-iron-sweep-002-plain, fluid-iron-sweep-066-fast-ore, fluid-iron-sweep-110-standard-plate-arm, fluid-iron-sweep-206-calcite, fluid-iron-sweep-208-calcite

## Put modelled fluid builds in the blast

Nine new jobs pin generation and the native and as-built fluid verdicts. The recording builds use the saved run-2 inputs. The other builds are simulator cases. The records use the free-running plate arm simulation from #1056. The standard plate inserter in case 110 gives an unstable selection.

- fluid-iron-recording, fluid-copper-recording
- fluid-iron-sweep-001-plain, fluid-iron-sweep-002-plain, fluid-iron-sweep-066-fast-ore, fluid-iron-sweep-110-standard-plate-arm, fluid-iron-sweep-206-calcite, fluid-iron-sweep-208-calcite
- fluid-copper-fast-ore

## fix: drills show waiting for space on the ticks the game does (#1057)

Nine jobs have new `results_sha256` values for 52 alternatives, including all nine selections. The game timeline shows the first wait before the first drop and uses the drop outcome for blocked updates.

- config-ELECTRIC_FURNACE_20, config-GRENADE_240_FILLS_BELT_EXACTLY, config-PRODUCTION_SCIENCE_120_TWO_BELTS, config-STONE_BRICK_120_DRILL_DIRECT_INSERT, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP: the reported drill states change in runs that feed machines.
- config-IRON_PLATE_80_CAR_CHEST, config-STEEL_PLATE_26_WAGON_CHEST, variants-STEEL_HUB_26_CONTAINER_OUTPUT, variants-STEEL_PLATE_26_WAGON_CHEST_IRON_ORE_OUT_OF_PERIOD: the reported drill states change in runs that feed a car or wagon.

## Fix craft timing for machines fed directly by mining drills (#1054)

- config-STONE_BRICK_120_DRILL_DIRECT_INSERT: the selected drill's first burst ends at tick 2 instead of 3. The furnace crafts before the drill refills, changing the selected clock and its histories.
- config-ELECTRIC_FURNACE_20: some bursts on all three drills close one tick earlier because the furnaces craft before the drills refill. The selected clock and its histories change.
- config-GRENADE_240_FILLS_BELT_EXACTLY: the selected clock's run digest changes with the craft timing. Time Study and Round-Robin Polling wake fewer times, and Coordinated Sources gains a stable clock.

## The site cuts its searches' confirmations as Node does (#976)
2 jobs moved, no selected clock. A search's confirmation is cut against the stable clock on offer when the stage of searches starts, never against a clock a search of the same stage made. In these two jobs no clock was stable when the searches started; a later search had been cut against an earlier one's clock. Its check now runs the hundred and twelve start phases, and the clock no longer carries the cut or its sentence. Only `results_sha256` moves, on 1 clock each; every clock's id, verdict, `holds`, rate, period, wake-ups, windows and clock hash, `job_results_sha256` and the selected clock do not move. No selected clock got worse.
- config-FLYING_ROBOT_FRAME_80: `results_sha256` of phase_shifted_batch (stable, not selected)
- config-METALLURGIC_SCIENCE_45: `results_sha256` of moved_output_swing_subtick (stable, not selected)

## Cut the confirmation of clocks that rank below a stable one (#975)
27 jobs moved, no selected clock. A search's check of the hundred and twelve start phases on a clock that counts more wake-ups a minute than a stable clock already made now checks the dozen; the check carries the cut and the clock's description says so. Only `results_sha256` moves, on 31 clocks (the cut in the check and the description's sentence); every clock's id, verdict, `holds`, rate, period, wake-ups, windows and clock hash, `job_results_sha256` and the selected clock do not move. No selected clock got worse.
- config-ACCUMULATOR_320, config-ELECTRONIC_CIRCUIT_2_BELT_CHEST, config-GRENADE_240_FILLS_BELT_EXACTLY, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-IRON_PLATE_80_CAR_CHEST, config-LDS_240, config-LOGISTIC_SCIENCE_240, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, containers-container-car-mixed, containers-container-tank-mixed, containers-container-wagon-legendary-mixed, pickup-same-item-turbo-straight-belt-backed, pickup-same-item-turbo-straight-belt-moving, pickup-same-item-turbo-underground-entrance-backed, pickup-same-item-turbo-underground-entrance-moving, pickup-same-item-turbo-underground-exit-backed, pickup-same-item-turbo-underground-exit-moving, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP: `results_sha256` of time_study_windows (stable, not selected)
- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, config-PROCESSING_UNIT_15_CHEST_FED, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS: `results_sha256` of time_study_windows and phase_shifted_batch (stable, not selected)
- config-FLYING_ROBOT_FRAME_80, config-ROCKET_FUEL_60: `results_sha256` of phase_shifted_batch (stable, not selected)
- config-METALLURGIC_SCIENCE_45: `results_sha256` of moved_output_swing_subtick (stable, not selected)
- variants-STEEL_PLATE_26_WAGON_CHEST_IRON_ORE_OUT_OF_PERIOD: `results_sha256` of time_study_windows_subtick (stable, not selected)

## A clock's cached run ends at the window's last whole tick (#953)
3 jobs moved, no selected clock. A planner clock whose window ends between ticks was open one tick past the window when the window had been asked before, where its decider is closed; the planning runs of euclidean_swings now see that tick closed. No selected clock got worse.
- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP: euclidean_swings (unstable before and after, not selected) moves to a new clock, 8e3f95549493 -> fd0e1b4061fa: rate 169.41 -> 103.53, the windows of every inserter move, period 1,224 does not; the selected coordinated_sources does not move
- config-AGRICULTURAL_SCIENCE_250: `results_sha256` of euclidean_swings (unstable, not selected; its description and the two histories of its run); its clock, rate and wake-ups do not move

## No other output swing count more than 3 above the main clock's (#942)
25 jobs moved, no selected clock. Where the plan backs off to a lower count, the other output swing counts above the main clock's were offered up to 3 above the planned count; now none more than 3 above the main clock's count is offered. 133 clocks are no longer listed, 132 unstable and 1 stable. In each moved job only those clocks leave `alternatives` and `job_results_sha256` moves (the ids and the selected index); every other clock, and the selected clock's verdict, `holds`, rate, period, wake-ups, windows and hash, do not move. No selected clock got worse.
- config-STEEL_PLATE_26_WAGON_CHEST, variants-STEEL_HUB_26_CONTAINER_OUTPUT (main clock at 3 output swings, planned at 38): takt_batches_observed_swings_7_subtick to takt_batches_observed_swings_40_subtick, 34 unstable clocks, are no longer listed
- variants-STEEL_PLATE_26_WAGON_CHEST_IRON_ORE_OUT_OF_PERIOD (main clock at 4, planned at 38): takt_batches_observed_swings_8_subtick to takt_batches_observed_swings_40_subtick, 33 unstable clocks
- config-IRON_BACTERIA_380_CULTIVATION (main clock at 2, planned at 3): takt_batches_observed_swings_6_subtick, stable at 794.2 wake-ups a minute and not selected (the selected time_study_windows_subtick has 358.2); the one stable clock lost
- front-front-entrance-turbo-mirrored-moving-different-items, overhood-over-hood-turbo-mirrored-moving-different-items (main clock at 2, planned at 7): takt_batches_observed_swings_6 to takt_batches_observed_swings_9, 4 unstable clocks each
- front-front-entrance-turbo-unmirrored-moving-different-items, overhood-over-hood-turbo-unmirrored-moving-different-items (main clock at 2, planned at 6): takt_batches_observed_swings_6 to takt_batches_observed_swings_8, 3 unstable clocks each
- config-ADVANCED_CIRCUIT_240, variants-ADVANCED_CIRCUIT_240_BACKED_UP, config-MILITARY_SCIENCE_240, config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP (main clock at 2, planned at 3 or 4): takt_batches_observed_swings_6, unstable
- config-IRON_PLATE_80_CAR_CHEST (main clock at 4, planned at 6): takt_batches_observed_swings_8, unstable
- config-ELECTROMAGNETIC_SCIENCE_330, front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-backed-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-backed, pickup-electromagnetic-turbo-underground-exit-moving (main clock at 3, planned at 5): takt_batches_observed_swings_7, unstable

## Regions for groups that drop onto the same output lanes (#934)
3 jobs moved. Where the region finder found no repeated groups, it now leaves out the output lanes that two or more groups drop onto and nothing in the group takes from, and labels a drop onto one by its item. A build whose groups share such a lane gets regions: the region step lists a lifted clock, and Coordinated Sources plans with the regions. No selected clock got worse.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP (the fix: the two groups drop onto belt 2 lane 1): the selected coordinated_sources moves to a new clock, 5259f325f605 -> 2194b5337264, wake-ups 3,311.25 -> 3,195 a minute (better); verdict stable, `holds`, rate 80 and period 24 do not move; the windows of inserters 10, 18, 19, 20 and 22 move. Recorded again in the game (Factorio 2.1.24, from the backpressure start): 4,800 of 4,800 in the baseline, both losses recovered. Added round_robin_polling_swings_1_region (stable, 80, 24 ticks, 6,279.375 a minute, not selected). `results_sha256` of 7 other clocks (insights)
- config-LDS_240 (the fix: the groups drop onto belt 1 lane 1): the selected takt_batches_observed_swings_6 does not move (190.791 a minute). Added round_robin_polling_swings_1_region (stable, 240, 48 ticks, 309.375 a minute, not selected). `results_sha256` of 10 other clocks (insights)

## The drop check judges drops where they really meet (#901)
12 jobs moved. The drop check reads the output inserters' drops from a stated output belt: a copy that side-loads joins no line, and each stated drop is one hand of its copy on the line of its stretch and lane; a partial copy drops the hands of the inserters the shared-lane model gives it, and where the model gives none its lines are named as not checked. The closing sentences of a stated line say that each stretch and lane is judged on its own and that items from upstream stretches are not counted, and the result says the simulator does not count a wait only where its run does not put the hands on one lane. The note now names the belt of each line (not every belt of the spacing), says "on the other side of the belt" only for a line on the same belt as the first, says "the hands of all the copies" only where there is more than one copy, and says that moving one inserter by a tile puts hands on top of each other only where the check finds every such move does. The automation, chemical and military examples state the direction of their output inserters, and the chemical example is one copy at 480/11 a second where it was 5.5 copies at 240 a second.
- config-LOGISTIC_SCIENCE_240 (the fix): `results_sha256` of all 7 clocks (the drop-spacing insight): the drops the output belt states are checked on their five stretches, not as 11 copies on one straight lane; the selected takt_batches_observed, time_study_windows, takt_batches_observed_swings_5 and takt_batches_observed_swings_6 go from "land on each other" (44, 44, 66 and 22 pairs) to "fit between each other"; takt_batches_observed_swings_3, takt_batches_swings_2 and takt_batches_observed_swings_1 keep "land on each other" with 2 and 2, 1 and 1, and 4, 2, 4 and 2 pairs on the stretches (was 99, 22 and 22 on one lane); every clock's closing sentences say that each stretch and lane is judged alone and that items from upstream stretches are not counted
- config-GRENADE_240_FILLS_BELT_EXACTLY (the fix, and the note's sentences): `results_sha256` of 2 clocks. takt_batches_observed_swings_2 (the one clock whose drops land on each other): its explanation now says the simulator does not count the waits between copies, where it said it does not count the wait at all; pairs, waits and every other text are unchanged. takt_batches_observed_swings_3 (the note's sentences): "Moving one inserter by a tile, or starting one group of inserters at another tick, puts hands on top of each other." -> "Starting one group of inserters at another tick can put hands on top of each other." (on this clock a move of an inserter by a tile does not put hands on top of each other in the check; the 4 other clocks whose drops fit keep the old sentence; takt_batches_observed_swings_2, whose drops land on each other, never had it)
- config-AUTOMATION_SCIENCE_240, variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING (the example states its directions): `config_sha256`; `results_sha256` of every clock (10 and 5): a new drop-spacing insight, "fit between each other", with a line for each of copies 5 and 9 of the output inserter and none for the side-loaded copies, which it names as not checked
- config-MILITARY_SCIENCE_240 (the example states its directions): `config_sha256` only; its copies side-load, so no drop-spacing insight
- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP (the example states its directions, and is one copy at 480/11 a second; the two jobs move alike): `config_sha256`
  - the selected clock, coordinated_sources: clock hash f1a4c258c9f8 -> 1fa2ce236e0b, wake-ups 122.844 -> 81.896 a minute, rate 240 -> 43.636; the period stays 352 ticks, the verdict stays stable and `holds` stays true; `windows_sha256` 39277cddd132 -> 2fff0f953049, the selected windows of 18 inserters (2, 4-20) move, for example inserters 5-8 from 14-45,190-221 to 13-22,201-229 and inserters 13-16 from 228-252 to 26-46; `results_sha256` e8bea3833859 -> 9b3e8d157e94
  - takt_batches_observed: verdict unstable -> stable, rate 240 -> 43.636; its clock hash, `holds` and period do not move
  - the 6 other clocks (euclidean_swings, phase_shifted_batch, takt_batches_observed_swings_1, takt_batches_observed_swings_3, takt_batches_observed_swings_4, time_study_windows): rate and `results_sha256` only; verdict, `holds`, period and clock do not move. The rates read 240 -> 43.636 (the target is for the whole build and the build is one copy; the rate of one copy is the same, 480/11); takt_batches_observed_swings_3 160 -> 29.091 and takt_batches_observed_swings_4 60 -> 10.909
  - accepted as worse by `rate` (the never-worse rule): the selected rate reads 240 -> 43.636 because the target is for the whole build and the build is one copy now; the rate of one copy is the same, 480/11, and the wake-ups fall
  - `results_sha256` of every clock (8 in each job)
  - the drop note: at the base the chemical clocks had no drop note; now every clock has one and it reads "fit between each other": at one copy each hand lands on a stretch of belt of its own, so none waits (the selected clock: 8 hands on the 44 tiles the belt moves in a period). Each line names its own belt (inserters 1 and 2 onto belt 5, inserters 3 and 4 "do the same onto" belt 6), the why-sentence says "the hands" and not "the hands of all the copies", and the closing sentence says "Starting one group of inserters at another tick can put hands on top of each other." (no move of an inserter by a tile is claimed: the check finds none that puts hands on top of each other)
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP (the note's sentences only): `results_sha256` of 7 clocks in each job (round_robin_polling, time_study_windows, takt_batches_observed_swings_3, takt_batches_observed_swings_6, round_robin_polling_swings_1, round_robin_polling_swings_1_per_hand, coordinated_sources). The 7 say "so the hands have to land in the gaps the others leave" where they said "the hands of all the copies" (the build is one copy); time_study_windows, round_robin_polling_swings_1, round_robin_polling_swings_1_per_hand and coordinated_sources also say "Starting one group of inserters at another tick can put hands on top of each other." where they said "Moving one inserter by a tile, or starting one group of inserters at another tick, puts hands on top of each other."
- config-PRODUCTION_SCIENCE_120_TWO_BELTS, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP (the note's sentences only): `results_sha256` of 5 clocks in each job (takt_batches_observed, euclidean_swings, time_study_windows, takt_batches_observed_swings_2, takt_batches_observed_swings_3); the note says "Starting one group of inserters at another tick can put hands on top of each other." where it said "Moving one inserter by a tile, or starting one group of inserters at another tick, puts hands on top of each other." (the variant moves the same 5 clocks, and its note says the same new sentence on each)
- config-UTILITY_SCIENCE_120 (the note's sentences only): `results_sha256` of all 7 clocks, the same sentence change as production science
- Every other named job: no move (ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED and the sentinel's 7 jobs).

## A configuration that states the old belt switch is refused (#926)
37 jobs moved, no clock, verdict or results digest; 1 job removed.
- front-front-entrance-turbo-mirrored-backed-different-items, front-front-entrance-turbo-mirrored-backed-same-item, front-front-entrance-turbo-mirrored-moving-different-items, front-front-entrance-turbo-mirrored-moving-same-item, front-front-entrance-turbo-unmirrored-backed-different-items, front-front-entrance-turbo-unmirrored-backed-same-item, front-front-entrance-turbo-unmirrored-moving-different-items, front-front-entrance-turbo-unmirrored-moving-same-item, front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-backed-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, overhood-over-hood-turbo-mirrored-backed-different-items, overhood-over-hood-turbo-mirrored-backed-same-item, overhood-over-hood-turbo-mirrored-moving-different-items, overhood-over-hood-turbo-mirrored-moving-same-item, overhood-over-hood-turbo-unmirrored-backed-different-items, overhood-over-hood-turbo-unmirrored-backed-same-item, overhood-over-hood-turbo-unmirrored-moving-different-items, overhood-over-hood-turbo-unmirrored-moving-same-item, pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-backed, pickup-electromagnetic-turbo-underground-exit-moving, pickup-same-item-turbo-straight-belt-backed, pickup-same-item-turbo-straight-belt-moving, pickup-same-item-turbo-underground-entrance-backed, pickup-same-item-turbo-underground-entrance-moving, pickup-same-item-turbo-underground-exit-backed, pickup-same-item-turbo-underground-exit-moving, variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP: `config_sha256` only: each lane states the lane end the removed switch gave it
- variants-AGRICULTURAL_SCIENCE_250_BACKED_UP: removed: with no switch its config is its sample's; config-AGRICULTURAL_SCIENCE_250 holds the same clock

## Old configurations and Sidecar exports are refused (#921)
7 jobs moved, no clock, verdict or results digest.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED, config-LOGISTIC_SCIENCE_240, config-UTILITY_SCIENCE_320_METERED_TAKERS, config-LITHIUM_PLATE_80_SILO_CHEST, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: `config_sha256` only: the Sidecar's version stamp leaves the configuration

## The example builds state the places of their entities (#902)
12 jobs moved, no selected clock, window, rate or wakeup, and no other clock's windows, holds, rate or wakeups. Eight of the nine example builds (all but logistic science 240) now state the position of each machine, drill, chest and inserter and the direction of each inserter, except the output inserters that drop on a belt in automation 240, chemical 240 and military 240, which state no direction. Military science 240 also names its machines' prototypes, and metallurgic science 45 states which way its belt 1 flows. The engine reads the places: a lane's takers stand where the build puts them and not a tile apart in the config's order, and an output inserter with a place and a direction joins a line of drops. Accepted by abucnasty: the two verdicts below.
- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP: phase_shifted_batch unstable -> stable, better: the takers of the shared lanes now stand apart as they do in the build, so the lane run no longer misses their pickups; the selected coordinated_sources stays stable on the same clock and windows, and its label now says 2 output swings in a row where it said 1; `results_sha256` of takt_batches_observed, takt_batches_observed_swings_1 and phase_shifted_batch (the lane check's assessment and description), `config_sha256`
- config-AGRICULTURAL_SCIENCE_250, variants-AGRICULTURAL_SCIENCE_250_BACKED_UP: takt_batches_observed_swings_1 unstable -> stable, better: takers 1 and 2 of belt 1 now stand 6 tiles apart, not 1; `results_sha256` of that clock, `config_sha256`; the selected takt_batches_observed_swings_2 is unchanged
- config-UTILITY_SCIENCE_120, config-PRODUCTION_SCIENCE_120_TWO_BELTS, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP, config-MILITARY_SCIENCE_240: `config_sha256`, and `results_sha256` of the clocks that carry the new drop-spacing insight (utility 7 clocks, production 5 clocks in each job; military 10 clocks, whose texts now name the machines' prototype, so `text_sha256` too)
- config-METALLURGIC_SCIENCE_45: `config_sha256`; `results_sha256` of moved_output_swing_subtick and time_study_windows_subtick (the lane check now runs the takers together)
- config-AUTOMATION_SCIENCE_240, variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING, config-ELECTROMAGNETIC_SCIENCE_330: `config_sha256` only

## One group's clock on every repeated group of machines (#900)
2 jobs moved their recommended clock, and 5 jobs moved their results only. The generator finds the repeated groups of machines of a build before it plans. It makes the clocks of one group alone and uses each on every group: shift 0, each arm taking its partner's windows, or the whole build's offset where the groups take from one machine at once. A lifted clock that holds is listed beside the build's own clocks under an id ending `_region`, and the unchanged ranking picks among them. The moves are kept only because every clock holds every check with fewer or the same wakeups (simulator only; the gain in the game is not yet measured).
- config-UTILITY_SCIENCE_320_METERED_TAKERS: the config now states the speeds as built: the first foundry at 199.75 (was 185), the cryogenic plant at 143.375 (was 148.7405), and recipe quality normal (was uncommon). The recommended clock moves from coordinated_sources 111e179d to coordinated_sources_region f507fc80 (Coordinated Sources made for the half before the cryogenic plant and used on both halves, each arm of the second half with its partner's windows). It stays stable at 320/s on 324 ticks, with 498.707 wakeups a minute, 11 deciders, and recovery after 16 periods on one copy and 19 on three copies. The whole build's own coordinated_sources at the new speeds is listed at 965.46. `config_sha256`, `region_copies` and the lifted-clock field (`region_layer`) move, and `results_sha256` moves for every clock. The six drops stay unstated.
- config-GRENADE_240_FILLS_BELT_EXACTLY: the recommended clock moves from round_robin_polling a0b0cff9 to takt_batches_observed_region 37816598. It stays stable with 4 deciders, and wakeups go from 138.214 to 128.571 a minute, which is better. The second group's windows are moved -56 ticks, because both groups take plates from the one foundry. time_study_windows_region (257.143) is added to the list. Every drop item is kept: the drop-spacing rows 1 and 2, 7 and 8 stay at 0 and 0, and the lanes stay exactly full. The recommended clock's combinators no longer stand in two turn groups: a clock used on every group has no turns. round_robin_polling keeps that layout.
- config-GRENADE_240_FILLS_BELT_EXACTLY, recovery: one copy now recovers after 2 periods, against 1 before. That is one period slower, and the "worse" of this file does not read recovery. It is the cost of the ruled phase shift around the shared foundry. Accepted: the ranking reads wakeups before recovery, and the shift around a machine both groups take from follows abucnasty's ruling of 2026-11-24.
- config-ADVANCED_CIRCUIT_240, variants-ADVANCED_CIRCUIT_240_BACKED_UP: takt_batches_observed stays recommended and unchanged (422.887). A dearer lifted clock, coordinated_sources_region (1909.091, stable), is added to the list. `job_results_sha256` moves.
- config-LDS_240, config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: no clock moves. Every clock gains the notice that names the belt that keeps the repeated groups of machines from sharing one clock. `results_sha256` moves.

## Repeated groups of machines in a build share one clock
1 job moved, its selected clock, by a new strategy step. The build's two halves around the cryogenic plant are one group of machines repeated: Coordinated Sources moves the second half's windows 18 ticks earlier, onto the first half's turns, and gives each arm of the first half the window of its partner in the second, so that each pair shares one enable decider. It is kept only because the clock holds every check with fewer wake-ups and fewer deciders, and recovers no slower by the worse of its two readings. The gain is in the simulator only: the simulator may count arms that are enabled most of the period low, so the gain in the game is not yet measured.
- config-UTILITY_SCIENCE_320_METERED_TAKERS: selected coordinated_sources stays stable at 320/s on 324 ticks; wake-ups 565.387 -> 498.707 a minute, better; deciders 20 -> 11; recovery after a loss 19 -> 16 periods on one copy and 18 -> 19 on three copies; windows inserter:2 14-41,122-149,230-257 -> 23-40,131-148,239-256, inserter:3 50-77,158-185,266-293 -> 59-76,167-184,275-292, inserter:10 0-5,86-113,194-221,302-323 -> 0-4,95-112,203-220,311-323, inserter:11 0-24,108-132,216-240 -> 0-6,90-114,198-222,306-323, inserter:12 41-58,149-166,257-274 -> 23-40,131-148,239-256, inserter:14 18-19,126-127,234-235 -> 0-1,108-109,216-217, inserter:16 54-55,162-163,270-271 -> 36-37,144-145,252-253, inserter:17 90-91,198-199,306-307 -> 72-73,180-181,288-289, inserter:18 36-60,144-168,252-276 -> 18-42,126-150,234-258, inserter:19 72-96,180-204,288-312 -> 54-78,162-186,270-294, inserter:20 77-94,185-202,293-310 -> 59-76,167-184,275-292, inserter:21 5-22,113-130,221-238 -> 0-4,95-112,203-220,311-323; `clock_sha256`, `windows_sha256`, `results_sha256` of coordinated_sources

## A belt-fed window that inputs share moves to each assembler's turn, and their outputs get windows (#888)
1 job moved, its selected clock, by a new strategy step. Coordinated Sources moves the window that the three inputs taking processing units and flying robot frames from one belt shared to each assembler's own turn, and gives those assemblers' outputs one window each 108-tick service interval, as the other three science outputs have. It is kept only because the clock holds every check with fewer wake-ups. The gain is in the simulator only: those outputs were enabled most of the period before, and the simulator may count such arms low, so the gain in the game is not yet measured.
- config-UTILITY_SCIENCE_320_METERED_TAKERS: selected coordinated_sources stays stable at 320/s on 324 ticks; wake-ups 964.769 -> 565.387 a minute, better; windows inserter:1 0-1,7-107,108-109,115-215,216-217,223-323 -> 0-6,90-114,198-222,306-323, inserter:3 14-41,122-149,230-257 -> 50-77,158-185,266-293, inserter:4 0-17,23-107,108-125,131-215,216-233,239-323 -> 18-42,126-150,234-258, inserter:10 14-41,122-149,230-257 -> 0-5,86-113,194-221,302-323, inserter:13 0-13,19-107,108-121,127-215,216-229,235-323 -> 54-78,162-186,270-294; `clock_sha256`, `windows_sha256`, `results_sha256` of coordinated_sources

## The belt-fed inputs of metered science assemblers get enable windows (#883)
1 job moved, its selected clock. Coordinated Sources gives the three inputs that take processing units and flying robot frames from the belt one window each 108-tick service interval, kept only because the clock holds every check with fewer wake-ups (simulator only; the gain in the game is not yet measured).
- config-UTILITY_SCIENCE_320_METERED_TAKERS: selected coordinated_sources stays stable at 320/s on 324 ticks; wake-ups 1620.451 -> 964.769 a minute, better; windows inserter:12 0-323 -> 41-58,149-166,257-274, inserter:20 0-323 -> 77-94,185-202,293-310, inserter:21 0-323 -> 5-22,113-130,221-238; `clock_sha256`, `windows_sha256`, `results_sha256` of coordinated_sources

## An item waits a tick at an underground entrance on the lanes that state their entrances (#848)
2 jobs moved, one selected clock each. A lane that states its underground entrances (`underground_entrances`) runs as one line from entrance to entrance, so the item waits a tick across an entrance as the game does (Factorio 2.1.24: the model equals the recorded game on every tick from 2,379 to 13,998). Accepted by abucnasty. Other config hashes of the four samples that state entrances changed with the field.
- config-AUTOMATION_SCIENCE_240: selected coordinated_sources 75bf8985 (period 216 ticks) -> 0bc638ab (72 ticks), wake-ups 70.065 -> 70.195 a minute, more wake-ups; time_study_windows: stable -> unstable (the old pin was wrong: the game holds the new clock 32 of 32 on every copy); `results_sha256` of the other clocks, `config_sha256`
- variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING: selected euclidean_swings 64237bf3 (no recovery) -> coordinated_sources 37805909 (stable, 76.824 wake-ups a minute); better, the clock holds; `results_sha256` of the other clocks, `config_sha256`
- config-ELECTROMAGNETIC_SCIENCE_330, config-LOGISTIC_SCIENCE_240, config-MILITARY_SCIENCE_240: `config_sha256` only

## The feeders put their stacks onto the supply lane as the game does (#847)
2 jobs moved, one selected clock. The four feeders of the automation science 240 scaffold put their hands down on the lane the copies share a stack a tick, each where the game lands it (Factorio 2.1.24, k104c and k104b: the model equals the recorded lane, hands and takers in every tick of 7,473). The copper plate stop of the trials now ends as the game's two-stop sequence does. Accepted by abucnasty.
- config-AUTOMATION_SCIENCE_240 (coordinated_sources stays selected): euclidean_swings: unstable -> no recovery, no loss in its steady run now; `results_sha256` also of pitch_pickups, takt_batches_swings_1 and time_study_windows, and `config_sha256`
- variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING: recommended pitch_pickups (50.17 wake-ups a minute) -> euclidean_swings (0), windows inserter:1 1-24 -> 1-20 and inserter:2 0-3,36-39 -> 1-12,37-48,73-73; euclidean_swings: unstable -> no recovery; `results_sha256` of pitch_pickups and time_study_windows, `config_sha256`; better, the Recommended clock has no wake-ups

## An output block's release acts in the game's tick (#846)
1 job moved, no selected clock, verdict, hold, rate or wakeups. After an output block, the output belt the config states drains again from the tick after the release, as the game's loader takes its first stack in the tick after the release (Factorio 2.1.24, the iron plate car build: its seeded replay now equals the game's plates in every tick on both recorded series). The cut keeps its timing. Accepted by abucnasty.
- config-LOGISTIC_SCIENCE_240: takt_batches_observed (selected, stable, clock unchanged): `results_sha256` only; its trial on the copies recovers after 8 periods, was 7 (the output-block trial cut at 44 with a 137-tick loss falls back to 656 of 704 packs in its seventh period after 688 in its sixth); worse by one period, the simulator mechanic named above, not recorded in the game

## The lane the copies share starts at its supply (#845)
2 jobs moved, no selected clock and no verdict. Automation science 240 states the belt before copy 1 on both lanes of its input belt (`supply_tiles` 11: the scaffold's feeders stand at x 387.5 and 388.5, copy 1's pickup at 398.5), so the run of the copies starts each lane there, full, and a supply stop stops the items there. In Factorio 2.1.24, from the game's state at a copper stop on the nine-copy scaffold, the run now follows every copy for 166 ticks, where from a lane that started 1 tile before copy 1 it parted after 38.
- config-AUTOMATION_SCIENCE_240 (coordinated_sources stays selected and unchanged) and variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING (pitch_pickups stays selected): pitch_pickups stays no recovery, clock unchanged; the loss its text names moves from the copper plate stop to the iron gear wheel stop. Copper: better, 14 -> 16 of 16 trials recovered on the copies (cause: the supply length, a simulator mechanic fix; in Factorio 2.1.24 four copper stops on the scaffold recovered, among them one at place 0 as the trial that failed, and one stop, at place 54 for 1,466 ticks, leaves copy 2 short for good). Iron gear wheel: it broke before as well, behind the copper stop that ended the trials (13 of 16 with the lanes as before); now 12 of 16, copy 2 short 16 in two periods after a stop of 1,944 ticks from place 36; worse by one trial, the same cause, no gear stop recorded in the game. The output blockage, also behind them, breaks it as before (15 of 16). `results_sha256` and `config_sha256`. The field accepted by abucnasty

## An output block backs up a one-copy build's stated output belt (#844)
2 jobs moved, no selected clock, verdict, hold, rate or wakeups. The iron plate car sample states its output belt, and in a run of one copy an output blockage stops the output belt the config states from draining, so its lanes back up as in the game (Factorio 2.1.24: the car's block holds furnace 1's hand on the left lane and never furnace 2's).
- config-IRON_PLATE_80_CAR_CHEST: `config_sha256`, and `results_sha256` of every clock (their insights; the config now states the belt line its output inserters share)
- config-LITHIUM_PLATE_80_SILO_CHEST: takt_batches_observed_swings_4: `results_sha256` only (its output trials run on the output belt)

## Drops onto underground ends land where the game puts them; a one-copy build runs its output belt (#837)
1 job moved, no selected clock. An output inserter in line with the belt that drops onto an underground entrance or exit (`drop_tile`) puts its stacks where the game does, and a config whose output belt is of one copy runs that belt in every run of a clock. On LITHIUM_PLATE_80_SILO_CHEST the side belt of furnace 7 now stands full as in the game (Factorio 2.1.24, every stack on the stubs recorded): the run seeded from the game's audit minute of 660fda31 equals it hand for hand, and a clock that does not hold in the game no longer holds in the simulator. Accepted by abucnasty.
- config-LITHIUM_PLATE_80_SILO_CHEST: coordinated_sources stays selected and unchanged (stable, 80 a second, 3.335 wakeups a minute, clock 2b115eb8). takt_batches_observed_swings_7: holds -> does not hold, 80 -> 76.444 a second, clock 61effe33 -> 343b7a92; better: in the game 61effe33 reaches no steady state in 36,000 ticks. takt_batches_observed_swings_5: holds -> does not hold, 24.452 -> 86.707 wakeups a minute; worse, the same mechanic, not recorded in the game. takt_batches_observed_swings_8: 74.889 -> 70.444 a second, unstable both; worse, the same, not recorded in the game. takt_batches_observed: clock and windows change, verdict and rate the same. swings_1, swings_4: `results_sha256` only

## Clocks judged from the backpressure start by default (#822)
17 jobs moved, 2 selected clocks. Every clock is now judged from the backpressure start: the part of the build that no clock holds is run until it repeats, then the clock starts (`overrides.judged_start`, default `"backpressure"`; `"cold"` gives the record before this entry, which the blast with it reproduces job for job). The windows are still made on cold runs.
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT and variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: worse. coordinated_sources stays selected and stable at 80 a second, period 24, but its clock moves from a9b0c7f0 to 5259f325, 3,140.625 -> 3,311.25 wakeups a minute. Cause: the search's path. Its three casting foundries, which no inserter feeds, start full, so the long runs read other wakeups. Coordinated Sources then takes another first step and ends on another clock. Not a simulator regression: from the filled start the simulator reads both clocks as the game does (3,183.75 and 3,311.25 against the game's 3,183.75 and 3,309.375). Accepted by abucnasty. In Factorio 2.1.24, from the filled start (the lock set off once the unclocked part was steady, the foundries holding 200, 200 and 100), under the build's protocol, both clocks hold: a9b0c7f0 149 and 5259f325 150 whole periods of the baseline, none short; each recovers from the plastic cut and the output block. round_robin_polling stable -> no recovery: it is now planned on two groups of output swings in a row (24 -> 48 ticks, 5,628.75 -> 6,072.188 wakeups a minute). The per-hand and shared clocks of that plan are not made; the same per-hand windows (7de289c7) come from the one-swing maker (round_robin_polling_swings_1_per_hand, 3,601.875), and round_robin_polling's old clock 46ff6c90 comes from round_robin_polling_swings_1 (5,493.75). takt_batches_observed_swings_2 (unstable) is no longer listed
- config-ACCUMULATOR_320, config-MILITARY_SCIENCE_240, config-GRENADE_240_FILLS_BELT_EXACTLY, config-PRODUCTION_SCIENCE_120_TWO_BELTS, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP, config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER: no selected clock or verdict moves. Their casting foundries, which no inserter feeds, start full. Wakeups of clocks not selected: ACCUMULATOR_320 time_study_windows 2,916.896 -> 2,898.374, MILITARY_SCIENCE_240 round_robin_polling_swings_1 1,206.818 -> 1,202.727, GRENADE_240 time_study_windows 2,158.795 -> 2,181.295, PRODUCTION_SCIENCE_120 takt_batches_observed (unstable) none -> 182.143; results digests of the others
- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP: `results_sha256` of clocks not selected only. Those clocks leave some inserters with no window, and these fill their machines before the clock starts
- config-AGRICULTURAL_SCIENCE_250, variants-AGRICULTURAL_SCIENCE_250_BACKED_UP, config-AUTOMATION_SCIENCE_240, config-FLYING_ROBOT_FRAME_80, config-LITHIUM_PLATE_80_SILO_CHEST, config-LOGISTIC_SCIENCE_240: `results_sha256` of clocks not selected only (assessment and description). The check of the lanes the copies share also counts the fill's period (62 periods, not 61), and the agricultural biochambers start with no nutrients and 84 eggs

## Windows on the four egg inserters of agricultural science, and on the loop of iron bacteria (#818)
3 jobs moved, each to a better selected clock (fewer wakeups a minute, stable, holding, the same rate); no other job moved. This is a new capability: a clock of a build with a loop of machines can now give the inserters of the loop (the egg inserters 5, 8, 9 and 10 of agricultural science, both the two out of the loop and the two in it) enable windows, where they were always on; a window a hand, placed where the loop's stock holds across the longest gap between two feeder windows. In Factorio 2.1.24, on the five-copy scaffold, the selected clock of agricultural science made 800 a copy in every period of 960 ticks from the second or third period on, in four starts of 73 periods each, and held through nutrient cuts and output blocks; the selected clock of iron bacteria made 10,944 of 10,944 in each of the 40 periods of 1,728 ticks after the first.
- config-AGRICULTURAL_SCIENCE_250 and variants-AGRICULTURAL_SCIENCE_250_BACKED_UP: selected time_study_windows -> takt_batches_observed_swings_2 (clock 8de16d68 -> 997b3c3c, stable, 250 a second, period 480 -> 960), wakeups 5,268.15 -> 1,890.975 a minute. Better. takt_batches_observed_swings_2 was unstable (4,569.128) and is stable now, with windows on the four egg inserters; time_study_windows (not selected now) goes from 5,268.15 to 2,692.125 wakeups a minute with the same windows; takt_batches_observed_swings_1 goes from no recovery to unstable (5,045.475 -> 2,774.85); moved_output_swing and pitch_pickups are no longer made, as a clock made without a search is now stable
- config-IRON_BACTERIA_380_CULTIVATION: selected takt_batches_observed_swings_6_subtick -> time_study_windows_subtick (clock e1c6fc90 -> 3f820d74, stable, 380 a second, period 1,728), wakeups 794.203 -> 358.193 a minute. Better. time_study_windows_subtick was not selected at 2,941.946 and now has windows on the loop's inserters; the other clocks of the job did not move

## A notice where output hands share a belt line the config does not state (#808)
18 jobs moved, all in the insights of their clocks. No clock, verdict, hold, rate, wakeups, window or clock hash moved, and no selection. A build notice now says that the clock was judged as if each output inserter dropped onto a belt of its own, where output inserters share a belt line that the configuration does not state.
- config-ACCUMULATOR_320, config-ADVANCED_CIRCUIT_230, config-ADVANCED_CIRCUIT_240, config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER, config-ELECTRIC_FURNACE_20, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-IRON_PLATE_80_CAR_CHEST, config-LDS_240, config-LOGISTIC_SCIENCE_240_DIRECT_INSERT, config-PRODUCTION_SCIENCE_120_TWO_BELTS, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, config-ROCKET_FUEL_60, config-STONE_BRICK_120_DRILL_DIRECT_INSERT, config-UTILITY_SCIENCE_120, variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP: `results_sha256` only, on 140 clocks (the insight text carries the notice); the selected clock of each job is unchanged

## Craft progress as the game keeps it, and Coordinated Sources on a second window cycle (#760)
21 jobs moved. No selected clock changed its hash, verdict, hold or rate. The simulator now keeps a machine's craft progress as the game does, so machines finish a craft and start the next in the game's tick, and some wakeups a minute move by a fraction. Coordinated Sources now also composes on the period of the next stable clock, no longer than the recommended clock's; it did so on one period only before.
- config-LITHIUM_PLATE_80_SILO_CHEST: coordinated_sources stays selected and unchanged (stable, 80 a second, period 2,160, 3.335 wakeups a minute, clock hash 2b115eb8). Coordinated Sources composes on the period of the next stable clock too, so the recommended clock moving to 4,320 ticks does not take it from 2,160. takt_batches_observed_swings_4 (period 4,320) goes from 15.003 to 11.669 wakeups a minute, so its clock hash moved; the results digests of euclidean_swings, takt_batches_observed_swings_1, takt_batches_observed_swings_2 and takt_batches_observed_swings_7 moved. In Factorio 2.1.24, the selected clock held at four starts
- config-ADVANCED_CIRCUIT_240 and variants-ADVANCED_CIRCUIT_240_BACKED_UP: takt_batches_observed stays selected and stable at 240 a second, period 528, clock hash as before, but 422.727 -> 422.887 wakeups a minute: its windows now meet the machines' crafts as the game keeps them. Accepted by abucnasty. euclidean_swings 2,355 -> 2,345.455 and takt_batches_observed_swings_1 1,200 -> 1,200.91 move as well. Coordinated Sources is a new, stable clock of these jobs (240 a second, period 264, 900.682 wakeups a minute, listed and not selected)
- config-LDS_240: coordinated_sources is a new, stable clock of this job (240 a second, period 96, 263.185 wakeups a minute, listed and not selected); takt_batches_observed_swings_6 stays selected and unchanged
- config-METALLURGIC_SCIENCE_45: time_study_windows_subtick stays selected and stable at 45 a second, period 640, clock hash as before, but 472.491 -> 472.5 wakeups a minute (the same cause as above). moved_output_swing_subtick 3,664.174 -> 3,664.688; the rates of three unstable clocks move in the last digits (28.105 -> 28.125, 22.52 -> 22.5, 25.026 -> 25)
- config-PROCESSING_UNIT_15_CHEST_FED: euclidean_swings stays selected and stable at 15 a second, period 384, clock hash as before, but 56.25 -> 56.397 wakeups a minute (the same cause as above); takt_batches_observed and phase_shifted_batch 56.25 -> 56.693, time_study_windows 112.5 -> 113.386
- variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP and config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK: time_study_windows (not selected) 7,405 -> 7,406.25 wakeups a minute; its results digest moved
- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN: coordinated_sources stays selected and unchanged (620 wakeups a minute); time_study_windows (not selected) 2,230.062 -> 2,243.612 wakeups a minute; the results digests of round_robin_polling and round_robin_polling_shared moved
- containers-container-car-mixed and containers-container-tank-mixed: time_study_windows (not selected) 79.737 -> 79.438 wakeups a minute; the results digests of the listed clocks moved
- config-ACCUMULATOR_320, config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED, config-IRON_BACTERIA_380_CULTIVATION, config-PRODUCTION_SCIENCE_120_TWO_BELTS, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP, containers-container-wagon-legendary-mixed, front-front-entrance-turbo-mirrored-backed-different-items, front-front-entrance-turbo-mirrored-moving-different-items, front-front-entrance-turbo-unmirrored-backed-different-items, front-front-entrance-turbo-unmirrored-moving-different-items: `results_sha256` of some clocks only; no verdict, hold, rate, wakeups, window or clock hash moved

## Military science 240 states its output lines (#796)
Only the job of one sample moved; no other job, and no selected clock, verdict, hold, rate or wakeups got worse. The military science sample now says which lines its scaffold has for the output (two lines, ten side belts), so the simulator judges its clocks with them.
- config-MILITARY_SCIENCE_240: coordinated_sources stays selected and unchanged (stable, 240 a second, period 80, 633.962 wakeups a minute, clock hash 4c0ccc46); its results digest and that of round_robin_polling_shared moved. time_study_windows (period 480) goes from stable to unstable, rate, wakeups and clock hash as before: on the stated lines the side belt of copy 5 is full at its join and it falls short. In Factorio 2.1.24, on the sample's scaffold of 5 copies, the selected clock made 64 of 64 on every copy in each of 134 periods, and time_study_windows made 352 or 368 of 384 on copy 5 and found no steady state in 36,000 ticks

## Logistic science 240 states its output lines (#797)
Only the job of one sample moved; no other job, and no selected clock, verdict, hold, rate or wakeups got worse. The logistic science sample now says which lines its scaffold has for the output (eight stretches in one group, with a splitter that has one input), so the simulator judges its clocks with them.
- config-LOGISTIC_SCIENCE_240: takt_batches_observed stays selected and unchanged (stable, 240 a second, period 176, 20.571 wakeups a minute, clock hash 05fd4bbd); its results digest and that of takt_batches_observed_swings_3 moved. takt_batches_observed_swings_1 (period 88) goes from stable to unstable, rate, wakeups and clock hash as before: on the stated lines it falls short. In Factorio 2.1.24, on the sample's scaffold of 22 copies, the selected clock made 64 of 64 on every copy in each of 61 periods, and swings_1 made 512 of 704 a period and found no steady state in 36,000 ticks

## Flying robot frame 80 states its output lines (#798)
Only the job of one sample moved, and only its config hash; no clock, verdict, hold, rate, wakeups, window or result digest moved in any job. The flying robot frame sample now says which lines its scaffold has for the output (two lines, six output hands on each), so the simulator runs them.
- config-FLYING_ROBOT_FRAME_80: moved_output_swing stays selected and unchanged (stable, 80 a second, period 288, 75.261 wakeups a minute, clock hash 6bab541d); only `config_sha256` moved. In Factorio 2.1.24, on the sample's scaffold of 12 copies, each copy made 32 of 32 in every one of 37 periods

## Lithium plate 80 states its output lines (#794)
Only the job of one sample moved; no other job, and no selected clock, verdict, hold, rate or wakeups got worse. The lithium plate sample now says which belt its scaffold has for the output (two lines, three output hands on each), so the simulator judges its clocks with it.
- config-LITHIUM_PLATE_80_SILO_CHEST: coordinated_sources stays selected and unchanged (stable, 80 a second, period 2,160, 3.335 wakeups a minute, clock hash 2b115eb8). takt_batches_observed_swings_5 (period 1,080) and takt_batches_observed_swings_7 (period 7,560) go from stable to unstable, rate, wakeups and clock hash as before: on the stated belt they fall short. In Factorio 2.1.24, swings_5 made 1,344 to 1,408 of 1,440 in 9 periods and found no steady state in 36,000 ticks; the selected clock made 2,880 of 2,880 in 4 of 4 periods

## Three samples state their output belt (#773)
Only the four jobs of three samples moved; no other job, and no verdict, hold, rate or wakeups of a selected clock got worse. The chemical science, utility science and grenade samples now say which belt their scaffold has for the output, so the simulator judges their clocks with it.
- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY and variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP: coordinated_sources stays selected (stable, 240 a second, period 352, 122.844 wakeups a minute); its windows on inserters 2 and 4 are now 1-13, 89-101, 177-189 and 265-277 (four windows, were two: 0-24 and 176-200), so its clock hash moved. The clock pin of the scaffold recording "chemical science with a shared foundry" names the new clock
- config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT: selected takt_batches_observed_swings_2 -> coordinated_sources, stable and 120 a second as before, period 336 and 32.239 wakeups a minute as before. With the output belt stated, takt_batches_observed_swings_2 is unstable and euclidean_swings has no recovery; Coordinated Sources is a new clock of this job. The clock pin of the scaffold recording "utility science with processing units and low density structures on one belt" names the new clock
- config-GRENADE_240_FILLS_BELT_EXACTLY: round_robin_polling stays selected and unchanged (stable, 240 a second, 138.214 wakeups a minute); `results_sha256` of four clocks only, as their insight text names the grenade lane of the belt. The per-job check of the "lanes exactly full" insight reads the new wording

## Coordinated Sources checks its clock with every copy (#766)
- config-AUTOMATION_SCIENCE_240: selected time_study_windows -> coordinated_sources, wake-ups 300.696 -> 70.065 a minute (stable, 240 a second, period 216 as before); Coordinated Sources is now made for this build: its choice on one copy ended on a composition of 0 wakeups whose copies lose swings on the shared lanes, and it now judges each composition with the nine copies and takes the first that holds with them. In Factorio 2.1.24, on the sample's scaffold of nine copies, each copy moved 96 of 96 packs in every period of four recordings (99, 49, 49 and 49 periods). The clock pin of the scaffold recording "automation science" names the new clock.

## Strategies that made nothing on a subtick clock work on one (#762)
Only jobs with a subtick clock moved; no whole-tick job and no recommended clock moved. On a p/q-tick period the room for one more hand was never added, because the lengthening it needs did nothing there. There it is now added only where the windows do not hold without it, by the room trial, also for a maker that asks for it always, and for Pitch Pickups on its own windows (decided by abucnasty).
- config-ADVANCED_CIRCUIT_230: pitch_pickups_subtick stays recommended and unchanged (59.993 wakeups a minute): its windows hold without the room. Six unstable clocks get it, as they do not hold without it: takt_batches_observed_swings_2_subtick 207.273 -> 208.182 a second, takt_batches_observed_swings_4_subtick 115.909 -> 125.682, the others the same rate
- config-IRON_BACTERIA_380_CULTIVATION: takt_batches_observed_swings_6_subtick stays recommended and unchanged (794.203 wakeups a minute), and takt_batches_observed_subtick too: their windows hold without the room. Four unstable clocks get it, as they do not hold without it
- config-METALLURGIC_SCIENCE_45: time_study_windows_subtick stays recommended and unchanged; moved_output_swing_subtick is now made (stable, 45 a second, 3,664.174 wakeups a minute), where it had no position to try before
- variants-STEEL_PLATE_26_WAGON_CHEST_IRON_ORE_OUT_OF_PERIOD: takt_batches_observed_swings_1_subtick stays recommended and unchanged; time_study_windows_subtick 1,056.601 -> 1,020.345 wakeups a minute (stable), fewer: its windows observed off whole ticks still hold nothing, so it exported the planned windows before; the second try, in the clock's positions, holds with the output windows evenly spaced (inserter 3 from 2, 75.85, 149.69 and 223.54)

## Loss trials of a fractional window cycle are judged on whole bins (#761)
No recommended clock, verdict, hold, rate, wakeups, window or clock hash moved.
- config-ADVANCED_CIRCUIT_230 (pitch_pickups_subtick), config-IRON_BACTERIA_380_CULTIVATION (takt_batches_observed_subtick, takt_batches_observed_swings_4_subtick, takt_batches_observed_swings_6_subtick, time_study_windows_subtick), config-METALLURGIC_SCIENCE_45 (time_study_windows_subtick), config-STEEL_PLATE_26_WAGON_CHEST and variants-STEEL_HUB_26_CONTAINER_OUTPUT (takt_batches_observed_subtick, takt_batches_observed_swings_1_subtick), variants-STEEL_PLATE_26_WAGON_CHEST_IRON_ORE_OUT_OF_PERIOD (takt_batches_observed_subtick, takt_batches_observed_swings_1_subtick, takt_batches_observed_swings_2_subtick, takt_batches_observed_swings_3_subtick, time_study_windows_subtick): `results_sha256` only, on every subtick clock that holds (15 clocks) and on no other. Their spare-time insight is now told per period, not per run of the subtick clock, with the periods the trials give. Their loss trials stop a period after the build stops and count at least three bins, so the trial numbers in the assessment can move too (not told apart: no blast of the base was cached)

## The loss trials run from the cold start only (#754)
No recommended clock, verdict, rate, wakeups or clock hash moved.
- all 86 jobs: `results_sha256` of every clock that holds, because the verdict no longer carries the always-empty `broken_at_other_lane_phases` (338 clocks)
- front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-moving (takt_batches_observed, takt_batches_observed_swings_2): back in 3 periods after a loss, was 5. The 5 came from a start at another lane phase; the loss trials no longer run from one

## The record holds no hash of a clock's text (#749)
The record format is clock-record-3: a clock no longer has `text_sha256`, so a change of a description, such as the "Made by" line or the engine's version, moves no record file. `clock_sha256` hashes what the combinators do. No selection, rate, window, wakeup, `clock_sha256`, `windows_sha256` or `results_sha256` moved.
- all 86 jobs: the format line, and `text_sha256` of every clock, removed

## A loss that breaks a clock gives the count of its trials that recover (#748)
- config-AGRICULTURAL_SCIENCE_250, variants-AGRICULTURAL_SCIENCE_250_BACKED_UP (moved_output_swing, takt_batches_observed_swings_1), config-AUTOMATION_SCIENCE_240 (pitch_pickups, takt_batches_swings_1), variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING (pitch_pickups, time_study_windows), config-UTILITY_SCIENCE_120 (takt_batches_observed, takt_batches_observed_swings_1), config-IRON_ORE_VOIDER_400_EXACT_SPEED (takt_batches_observed): `results_sha256` only, on clocks that a disturbance trial leaves short. Their assessment now carries the trials planned, run and recovered for each loss that breaks them. No recommended clock, verdict, rate, wakeups or clock hash moved.

## Clocks equal on wakeups rank by fewer signals a minute (#748)
- config-PROCESSING_UNIT_15_CHEST_FED: recommends euclidean_swings, stable, 56.25 wakeups a minute, 159.33 signals a minute, back in 1 period after a loss, 17 enable windows, period 384 (was takt_batches_observed, stable, 56.25, 168.75 signals a minute, 1 period, 6 enable windows, period 128). The two are equal on wakeups, so the one with fewer signals a minute ranks first. Accepted by abucnasty

## The record on the current engine (#748)
Every job generated on this head and set against master's record (a744c3ea). Master judged a clock on one copy; the engine now also runs the copies on the lanes they share, and the samples state their lanes. abucnasty accepted the moves as corrections. A commit named after "bisected" was found by running the job at each commit; "inferred" means the same sample and the same end value as a bisected job, not run; "cause not bisected" means no commit was found for it.
- config-AUTOMATION_SCIENCE_240: recommends time_study_windows, 300.696 wakeups a minute, period 216 (was takt_batches_observed_swings_2, 50.174, period 72). Master's clock loses swings once the copies run on their shared lanes: copy 2 misses 9 of its 65 copper plate swings. Bisected: 6fcf557f (the shared-lane check on every copy), then 96b303ce and b02c0017. A stable clock at about 253.6 wakeups a minute is not tried (#741)
- variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING: recommends pitch_pickups, no recovery, 50.174 wakeups a minute (was coordinated_sources, stable, 0). Master's clock loses swings once the copies run on their shared lanes: copy 2 misses 11 of its 65 iron gear wheel swings. Bisected: 6fcf557f, 96b303ce, b02c0017. pitch_pickups has recovery on one copy and none on the copies that share a lane
- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY: coordinated_sources stays recommended, 81.896 -> 122.844 wakeups a minute, period 352. Master's clock loses swings once the copies run on their shared lanes: inserter 5 of copy 2 misses 57 of its 168 advanced circuit swings. Bisected: 6fcf557f, 96b303ce. variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP: the same move, following its config job (inferred, not measured apart)
- config-ELECTROMAGNETIC_SCIENCE_330: recommends takt_batches_observed, 196.116 wakeups a minute, period 2,112 (was takt_batches_swings_2, 92.176, period 704). Master's clock loses swings once the copies run on their shared lanes: copy 2 misses 38 of its 224 accumulator swings. Cause not bisected; cde04a66 states the sample's copy spacing and lanes
- config-UTILITY_SCIENCE_120: the same clock (takt_batches_observed, 42.921 wakeups a minute, period 672), stable -> no recovery: its copies do not recover after low density structure stops arriving; takt_batches_observed_swings_1 the same. Bisected: b02c0017 (the disturbance trials on the copies that share a lane)
- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK: coordinated_sources stays recommended, 150 -> 300 wakeups a minute, period 72: the sample's machine speeds (987e5832); master's windows count 300 with today's speeds and 150 with master's. variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP: its recommended clock stays at 300; other clocks moved, following its config job (not measured apart)
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT: coordinated_sources stays recommended, 3,050.625 -> 3,140.625 wakeups a minute, period 24: the sample's second plastic belt (28febaf4, bisected). variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: 3,030 -> 3,140.625; the step to 3,050.625 bisected to 96b303ce (room for one more hand at a dead-end pickup), the rest inferred from 28febaf4
- config-ADVANCED_CIRCUIT_240: recommends takt_batches_observed, 422.727 wakeups a minute, period 528 (was coordinated_sources, 334.091). Master's 334.091 clock still passes every disturbance trial with all the copies and is no longer made (#741). Bisected: 6fcf557f, then 96b303ce. variants-ADVANCED_CIRCUIT_240_BACKED_UP: recommends the same clock, 872.727 -> 422.727, period 264 -> 528; cause not bisected
- config-AGRICULTURAL_SCIENCE_250, variants-AGRICULTURAL_SCIENCE_250_BACKED_UP: the entry of the agricultural science sample above
- config-ACCUMULATOR_640 -> config-ACCUMULATOR_320: the entry of the accumulator sample above. config-FLYING_ROBOT_FRAME_160 -> config-FLYING_ROBOT_FRAME_80: one row of 12 copies at 80 a second (ac0e7c27), recommends moved_output_swing, 75.261 wakeups a minute, period 288 (was time_study_windows, 62.718 at 160 a second). config-MILITARY_SCIENCE_120 -> config-MILITARY_SCIENCE_240: five mirrored pairs at 240 a second (b8ea4fde), recommends coordinated_sources, 633.962, period 80 (was round_robin_polling, 181.132 at 120 a second). Another setpoint, so not compared as worse
- config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN: recommends coordinated_sources, 450.335 wakeups a minute (was round_robin_polling, 528.071), period 168; the sample commits 4ba0136e, 1a881922 and 0ae2fcc9 (from their messages, not bisected)
- config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT: recommends takt_batches_observed_swings_2 at the same 32.239 wakeups a minute (was coordinated_sources), period 336; c5b5f415 (the two-copy scaffold) says coordinated_sources is no longer made, not bisected
- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: coordinated_sources stays recommended, 2,086.875 -> 2,004.75 wakeups a minute; config-LOGISTIC_SCIENCE_240_DIRECT_INSERT: coordinated_sources, 100.035 -> 75.026. Fewer wakeups, cause not bisected
- pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-exit-backed, front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-unmirrored-backed-different-items: recommends takt_batches_swings_1, 112.821 wakeups a minute, period 352 (was takt_batches_observed, 167.204, period 1,056): 96b303ce, bisected on the straight belt, the others inferred
- front-front-entrance-turbo-mirrored-backed-different-items, overhood-over-hood-turbo-mirrored-backed-different-items: recommends takt_batches_observed_swings_6, 0 wakeups a minute, period 960 (was takt_batches_observed, period 1,120): 96b303ce, bisected on the front one, the over-the-hood one inferred
- pickup-same-item-turbo-straight-belt-moving, pickup-same-item-turbo-underground-entrance-moving, pickup-same-item-turbo-underground-exit-moving: takt_batches -> takt_batches_observed, the same period 160 and 22.642 wakeups a minute, another clock hash: ce0a6b74, bisected on the straight belt
- front-front-entrance-turbo-mirrored-backed-same-item, front-front-entrance-turbo-unmirrored-backed-same-item, overhood-over-hood-turbo-mirrored-backed-same-item, overhood-over-hood-turbo-unmirrored-backed-same-item: takt_batches_observed stays recommended, 0 wakeups a minute, period 960, another clock hash; the wakeups of other clocks moved. Cause not bisected
- front-front-entrance-turbo-unmirrored-backed-different-items, overhood-over-hood-turbo-unmirrored-backed-different-items: the recommended clock is the same; the verdict, holds, rate and wakeups of other clocks moved. Cause not bisected
- config-METALLURGIC_SCIENCE_45, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP: the recommended clock keeps its id, verdict, rate and wakeups; `supply` and the hashes, rates or wakeups of other clocks moved (on the rocket fuel variant also the recommended clock's hash). Cause not bisected
- config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER, config-ELECTRIC_FURNACE_20, config-IRON_BACTERIA_380_CULTIVATION, config-LDS_240, config-LOGISTIC_SCIENCE_240, config-PRODUCTION_SCIENCE_120_TWO_BELTS, config-ROCKET_FUEL_60, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP: `supply` of the clocks and `results_sha256` only; the configs state the belts' flow direction and lane ends. Cause not bisected
- front-front-entrance-turbo-mirrored-moving-different-items, front-front-entrance-turbo-unmirrored-moving-different-items, front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, overhood-over-hood-turbo-mirrored-moving-different-items, overhood-over-hood-turbo-unmirrored-moving-different-items, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-moving: `supply` of the clocks and `results_sha256` only. Cause not bisected
- config-ADVANCED_CIRCUIT_230: the config hash and `results_sha256` only. Cause not bisected
- blocked-blocked-output-turbo-stack-1, blocked-blocked-output-turbo-stack-2, blocked-blocked-output-turbo-stack-3, blocked-blocked-output-turbo-stack-4, config-GRENADE_240_FILLS_BELT_EXACTLY, config-IRON_ORE_VOIDER_400_EXACT_SPEED, config-IRON_ORE_VOIDER_400_OVERBEACONED, config-IRON_PLATE_80_CAR_CHEST, config-LITHIUM_PLATE_80_SILO_CHEST, config-PROCESSING_UNIT_15_CHEST_FED, config-STEEL_PLATE_26_WAGON_CHEST, config-STONE_BRICK_120_DRILL_DIRECT_INSERT, containers-container-car-mixed, containers-container-tank-mixed, containers-container-wagon-filtered, containers-container-wagon-legendary, containers-container-wagon-legendary-mixed, containers-container-wagon-normal, front-front-entrance-turbo-mirrored-moving-same-item, front-front-entrance-turbo-unmirrored-moving-same-item, overhood-over-hood-turbo-mirrored-moving-same-item, overhood-over-hood-turbo-unmirrored-moving-same-item, pickup-same-item-turbo-straight-belt-backed, pickup-same-item-turbo-underground-entrance-backed, pickup-same-item-turbo-underground-exit-backed, variants-STEEL_HUB_26_CONTAINER_OUTPUT, variants-STEEL_PLATE_26_WAGON_CHEST_IRON_ORE_OUT_OF_PERIOD: `results_sha256` only (the texts, insights and histories of the clocks). Cause not bisected

## The agricultural science sample states its lanes as its build of five copies has them (#748)
- config-AGRICULTURAL_SCIENCE_250, variants-AGRICULTURAL_SCIENCE_250_BACKED_UP: the config states abucnasty's build of five copies (10 tiles apart, both input belts flowing east past them, their four lanes dead ends, the bioflux shared by the copies) and the science biochamber's pickup with the nutrients on its near lane, as copies 2 and 4 of the build have it. Every clock moved. Both jobs select Time-Study Windows (clock 8de16d68, 5,268.15 wake-ups a minute) where they selected Coordinated Sources (3f3fc285, 2,603.94); the record held Phase-Shifted Batch and Takt Batches, older than that. More wake-ups, accepted: the clock with fewer leaves copies 2 and 4 short in the game, and 8de16d68 held each of the five copies at 400 in 200 periods of 200 in the game

## The accumulator sample is abucnasty's nine-copy build, named for its 320 a second (#748)
- config-ACCUMULATOR_640 -> config-ACCUMULATOR_320: the target is the nine-copy build's, 320 a second over 9 copies (35.56 a copy, as before), so the rate of every clock halves with it; the selected clock (coordinated_sources, clock b43dfd7b1bc7), its windows and wake-ups are the same

## Release 0.28.1 (fix/ios-startup-hang)
Every clock blueprint carries the engine's version, so the `text_sha256` of each clock moves with the bump from 0.28.0 to 0.28.1. No selection, rate, window or wakeup moved.
- all 86 jobs: `text_sha256` of every clock, for the version in the blueprint text

## Record and harness name the window cycle (#710)
The record format is clock-record-2: the `period` key of each clock is now `window_cycle_ticks`. No selection, rate, window, wakeup or `clock_sha256` moved.
- all 86 jobs: the format and the key

## Release 0.28.0 (release/0-28-0)
Every clock blueprint carries the engine's version, so the `text_sha256` of each clock moves with the bump from 0.27.2 to 0.28.0. No selection, rate, window or wakeup moved.
- all 86 jobs: `text_sha256` of every clock, for the version in the blueprint text

## Clock ids follow the strategy catalog (refactor/strategy-catalog)
A clock's id is derived from the strategy and the settings of its clock; the slot that made the clock is its `maker`, the id it had before. The lines below name the old ids and stay as history. Old id -> new id:
`even-hands` -> `time_division_windows`; `fractional` -> `euclidean_swings`; `derived` -> `time_study_windows`; `uneven-output` -> `moved_output_swing`; `shifted-swings` -> `phase_shifted_batch`; `full-hand` -> `pitch_pickups`; `results-in-turn` -> `exhaust`; `per-branch` -> `coordinated_sources`; `primitive-grouped` -> `round_robin_polling_shorter_window_cycle`;
`planned-belt-slack` -> `takt_batches`, `takt_batches_observed` or `round_robin_polling`, by the strategy and tuning method the build's clock has; `swings-N` -> the same, with `_swings_N`. A suffix says what sets a clock apart: `_shared` (was `-shared`), `_per_hand` (was `-per-hand`), `_subtick` (was `-subtick`).
Strategy ids: `per-branch` is no strategy (it is the router `coordinated_sources`), `signal-offset` -> `phase_shifted_batch`, `time-division-slots` -> `time_division_windows`; the other families keep their words in snake case. No clock moved: `clock_sha256` leaves out the ids.

## Coordinated Sources (#699)
A new router, Coordinated Sources (id `coordinated_sources`; its maker, the id it had before they were derived, is `per-branch`), made after every other clock: the inserters of each source (a machine, belt or chest that inserters take from) use the enable windows of one clock the other makers built, on the recommended clock's period, chosen source by source from the output upstream by simulated wakeups. Listed only where it is stable and another clock; on 16 jobs it is selected, with fewer wakeups, and on the other 70 it is not listed. Game figures: the Coordinated Sources clock on its sample's scaffold, made / expected in every period recorded, and wakeups a minute in the game (simulator, seeded); every run holds the setpoint (minute protocol, turbo). The figure in brackets after a game figure is the simulator's count for that same recording, seeded from the game's first sample (cold where the seed is incomplete or the line says cold); it is not a game figure. Ids are the derived ones; the list of the old ids is in the entry above.
- config-ACCUMULATOR_640: selected time_division_windows -> coordinated_sources, wakeups 889.072 -> 696.44 a minute, period 972 (game: 576 / 576 in 3 of 3 periods, 696.5 (696.3))
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT: selected round_robin_polling_per_hand -> coordinated_sources, 3,502.5 -> 3,050.625, period 24 (game: 32 / 32 in 149 of 149 periods, 3,034.8 (3,047.3 cold); the export belt 2 meets its rate); variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: round_robin_polling_per_hand -> coordinated_sources, 3,444.375 -> 3,030 (game: 32 / 32 in 149 of 149, 3,098.9 (3,330.2))
- config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: selected round_robin_polling_shorter_window_cycle -> coordinated_sources, 2,171.25 -> 2,086.875, period 40 (game: its game test on the two-cell scaffold, 5,760 / 5,760 in the baseline minute, back after each of the seven disturbances, both cold starts at the setpoint)
- config-ADVANCED_CIRCUIT_240: selected takt_batches_observed -> coordinated_sources, 429.545 -> 334.091, period 528 (game: 704 / 704 in 6 of 6, 416.0 (443.2)); variants-ADVANCED_CIRCUIT_240_BACKED_UP: takt_batches_observed_swings_1 -> coordinated_sources, 954.545 -> 872.727, period 264 (game: 352 / 352 in 13 of 13, 1,102.9 (1,187.4)); worse from the game test rig's start (the old takt_batches_observed_swings_1 clock wakes 993.8 a minute in the game, the new one 1,102.9), better from the cold start, the start the count is judged from (954.545 -> 872.727)
- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP: selected takt_batches_observed -> coordinated_sources, 163.791 -> 81.896, period 352 (game: 256 / 256 in 10 of 10, 81.8 (81.8), both belts)
- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK: selected takt_batches_observed_swings_6 -> coordinated_sources, 450 -> 150, period 72 (game: 96 / 96 in 49 of 49, 250.1 (250.0)); variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP: round_robin_polling_swings_6 -> coordinated_sources, 450 -> 300 (game: 96 / 96 in 49 of 49, 450.1 (613.3))
- config-IRON_PLATE_80_CAR_CHEST: selected takt_batches_observed_swings_2 -> coordinated_sources, 158.75 -> 137.5, period 144 (game: 192 / 192 in 24 of 24, 144.0 (129.2 cold))
- config-LITHIUM_PLATE_80_SILO_CHEST: selected time_division_windows -> coordinated_sources, 13.34 -> 3.335, period 2,160 (game: 2,880 / 2,880 in 1 of 1, 136.7 (70.0); the furnace output inserters the warm-up wakes, as the scaffold test's note says); worse from the game test rig's start (the old time_division_windows clock wakes 46.7 a minute in the game over one period, the new one 136.7), better from the cold start, the start the count is judged from (13.34 -> 3.335)
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT: selected takt_batches_observed -> coordinated_sources, 200.069 -> 100.035, period 576 (game: 384 / 384 in 6 of 6, 100.0 (100.0))
- config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN: selected round_robin_polling -> coordinated_sources, 666.25 -> 620, period 72 (game: 16 / 16 in 49 of 49, 623.2 (630.6))
- config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT: selected takt_batches_observed -> coordinated_sources, 42.985 -> 32.239, period 336 (game: 96 / 96 in 10 of 10, 32.2 (32.1))
- variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING: recommended pitch_pickups -> coordinated_sources, 50.174 -> 0, period 72 (game: 32 / 32 in 49 of 49, 0.0 (0.0))

## Loop windows report #516's two-hop bound (#516)
A clock with windows for a loop of machines now carries #516's two-hop bound in its assessment (`loop_stock_bound`), a report that keeps, drops and ranks nothing: only the results digest of those clocks moves, no clock, verdict or wakeup count.
- config-AGRICULTURAL_SCIENCE_250 (planned-belt-slack, shifted-swings, swings-1), variants-AGRICULTURAL_SCIENCE_250_BACKED_UP (planned-belt-slack), config-IRON_BACTERIA_380_CULTIVATION (planned-belt-slack-subtick, swings-4-subtick, swings-6-subtick): results digest only (the assessment)

## Enable windows shaped against ghost wakeups (#641)
Each window of the primary batched-swings clock whose closing edge left its inserter in sleep on a machine's list closes before the inserter went to sleep or took the hand it held, or is dropped where that leaves it nothing; kept where the clock holds, wakes fewer and gets back from every loss the primary gets back from. Game figures: wakeups (ghost wakeups) a period of one copy on its one-copy scaffold, before -> after, output 100% in every period both sides.
- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP: planned-belt-slack stays selected, wake-ups 245.687 -> 163.791 a minute (game: 24 (16) -> 16 (8))
- config-ELECTRIC_FURNACE_20: planned-belt-slack stays selected, wake-ups 100 -> 62.5 a minute (game: 33 (12) -> 15 (6))
- config-ELECTROMAGNETIC_SCIENCE_330: swings-2 stays selected, wake-ups 138.265 -> 92.176 a minute (game: 27 (9) -> 18 (0))
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT: planned-belt-slack stays selected, wake-ups 237.582 -> 200.069 a minute (game: 38 (6) -> 32 (0))
- config-UTILITY_SCIENCE_120: planned-belt-slack stays selected, wake-ups 64.382 -> 42.921 a minute (game: 12 (4) -> 8 (0))
- config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER: planned-belt-slack stays selected, wake-ups 25.035 -> 0 a minute (game: 1 (1) -> 0)
- config-ADVANCED_CIRCUIT_240: planned-belt-slack stays selected, wake-ups 443.182 -> 429.545 a minute (game: 75 (17) -> 75 (17), no change in the game)
- config-PRODUCTION_SCIENCE_120_TWO_BELTS, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP: fractional stays selected, wake-ups 85.714 -> 53.571 a minute (game: 8 (5) -> 5 (3))
- config-IRON_PLATE_80_CAR_CHEST: selected derived -> swings-2, wakeups 200 -> 158.75 a minute, period 288 -> 144 (game: 48 (0) a period of 288 -> 7 (0.33) a period of 144)
- config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT: selected derived -> planned-belt-slack, wake-ups 53.731 -> 42.985 a minute (game: 5 (2) -> 4 (0))
- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK: selected swings-2 -> swings-6, wakeups 526.875 -> 450 a minute, period 72; swings-6 shaped 585 -> 450. Worse from the game test rig's start (game on the one-copy scaffold: swings-2 wakes 250 a minute, swings-6 450), better from a cold start, the start the count is judged from (the simulator counts 450 for inserter 5 on swings-2 from a cold start, and a game run staged from a cold start wakes it 9 times a period; from the game test rig's start it wakes 3); on the three-copy scaffold both make 288 in every period
- variants-ADVANCED_CIRCUIT_240_BACKED_UP: swings-1 stays selected, wake-ups 1,036.364 -> 954.545 a minute; variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP: fractional stays selected, 779.062 -> 769.219
- blocked-blocked-output-turbo-stack-1, blocked-blocked-output-turbo-stack-2, blocked-blocked-output-turbo-stack-4: planned-belt-slack stays selected, wakeups 18.848 -> 0 a minute; the derived clock is no longer made (a clock made without a search is stable)
- containers-container-wagon-filtered, containers-container-wagon-legendary, containers-container-wagon-normal: planned-belt-slack stays selected, wake-ups 18.75 -> 0 a minute
- front-front-entrance-turbo-mirrored-backed-different-items, overhood-over-hood-turbo-mirrored-backed-different-items: planned-belt-slack, 3.217 -> 0; front-front-entrance-turbo-mirrored-moving-different-items: planned-belt-slack, 11.285 -> 0
- front-front-entrance-turbo-unmirrored-backed-different-items, overhood-over-hood-turbo-unmirrored-backed-different-items: selected planned-belt-slack -> fractional, 3.754 -> 0
- front-front-entrance-turbo-unmirrored-moving-different-items, overhood-over-hood-turbo-unmirrored-moving-different-items: selected derived -> planned-belt-slack, tied at 0 (planned-belt-slack no recovery -> stable); overhood-over-hood-turbo-mirrored-moving-different-items: selected derived -> planned-belt-slack, 18 -> 0
- Alternatives only, the selection unchanged: config-AUTOMATION_SCIENCE_240 and variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING fractional no recovery -> stable, 300.16 -> 0 (its job checks keep the old windows inline as a clock that breaks on a loss); config-LITHIUM_PLATE_80_SILO_CHEST planned-belt-slack and swings-1 to swings-7 (swings-5 no recovery -> stable); config-AGRICULTURAL_SCIENCE_250 swings-1, config-LDS_240 planned-belt-slack, config-LOGISTIC_SCIENCE_240 swings-3, config-ROCKET_FUEL_60 fractional, and swings-1 or fractional of the front-exit and electromagnetic pickup fixtures: fewer wake-ups a minute

## Strategy marks for pickups counted from entry and a harmonic window cycle (#683)
- 22 jobs, 44 clocks: results_sha256 only. A clock made with its belt pickups counted from their entry (`pickups_from_entry`) or whose inserters had a hand count rounded up by rule F (`grouped_hands.harmonic_window_cycle`) carries a mark, and the results digest hashes it; no clock hash, selection, verdict, rate or wakeup count moves
- config-ACCUMULATOR_640, config-ADVANCED_CIRCUIT_240, config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-LDS_240, config-LITHIUM_PLATE_80_SILO_CHEST, config-LOGISTIC_SCIENCE_240_DIRECT_INSERT, config-MILITARY_SCIENCE_120, config-PROCESSING_UNIT_80_CIRCUIT_EXPORT, config-PRODUCTIVITY_MODULE_80_CHEST_CHAIN, config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN
- front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-unmirrored-backed-different-items, pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-exit-backed
- variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP

## Strategy ids and signals a minute on each clock (#681)
- All 86 jobs: results_sha256 only. The assessment gained signals_per_minute and the results digest hashes the strategy; no clock hash, selection, verdict, rate or wakeup count moves

## Belt belt slack inside the enable windows (#595)
- config-LOGISTIC_SCIENCE_240: selected swings-2 -> planned-belt-slack, wakeups 41.379 -> 20.571 a minute, period 88 -> 176; its two pickup windows a period (52-71, 76-95) keep the room for one more hand inside them, where the 4 ticks added after them joined them into one (61.714) (game: 100% per row on the 22-copy scaffold, 20.45 a copy a minute)
- config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY: selected shifted-swings -> planned-belt-slack, wakeups 286.635 -> 245.687 a minute, period 352; the slack inside the windows (game: 256 in every period on its scaffold)
- config-ELECTRIC_FURNACE_20: selected fractional -> planned-belt-slack, wakeups 112.5 -> 100 a minute, period 864; the slack inside the windows (game: 100% on its scaffold)
- config-LOGISTIC_SCIENCE_240_DIRECT_INSERT: selected fractional -> planned-belt-slack, wakeups 250 -> 237.582 a minute, period 96 -> 576; the slack inside the windows (game: 100% on its scaffold)
- config-AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER: planned-belt-slack stays selected, wake-ups 50.07 -> 25.035 a minute; the slack inside the windows (game: 100% on its scaffold)
- config-UTILITY_SCIENCE_120: planned-belt-slack stays selected, wake-ups 107.303 -> 64.382 a minute; the slack inside the windows (no scaffold)
- config-LDS_240, config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS: planned-belt-slack, not selected, wake-ups 2,292.615 -> 2,217.55, 118.209 -> 64.478 and 325.226 -> 250.174 a minute; the selection is unchanged
- The 65 jobs with a clock whose inserters pick up from a belt: results_sha256 only; the belt note's new words (belt slack), no clock changes

## A window a swing for the takers the surplus guard gates (#638)
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT: selected planned-belt-slack -> planned-belt-slack-per-hand, wakeups 5,628.75 -> 3,502.5 a minute, stable, period 24; the iron and cable takers into the circuit machines open for a tick at each of their three swings
- variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: selected planned-belt-slack -> planned-belt-slack-per-hand, wake-ups 5,280 -> 3,444.375 a minute, stable; the same windows on backed-up belts
- config-ACCUMULATOR_640, config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, config-LDS_240, config-MILITARY_SCIENCE_120, config-UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP: a new per-hand clock after a grouped hands clock with guarded takers, stable, not selected; the selection is unchanged

## Batched swings' windows by arithmetic and the stock walk (#661)
- config-LOGISTIC_SCIENCE_240: selected planned-belt-slack -> swings-2, wakeups 61.714 -> 41.379 a minute, period 176 -> 88; the windows by arithmetic open the belt pickup for its hands only (game: 100% on the 22-copy scaffold)
- config-ELECTROMAGNETIC_SCIENCE_330: selected fractional -> swings-2, wakeups 158.748 -> 138.265 a minute, period 704; swings-2 by arithmetic 163.869 -> 138.265 (game: 100% on both scaffolds)
- front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-moving: selected planned-belt-slack -> swings-1, wakeups 197.915 (218.389 on the straight belt) -> 112.821 a minute, period 1056 -> 352; swings-1 by arithmetic (game: 100% with recovery; the six cold starts recorded again on the new clock)
- pickup-same-item-turbo-straight-belt-moving, pickup-same-item-turbo-underground-entrance-moving, pickup-same-item-turbo-underground-exit-moving: selected derived -> planned-belt-slack, wakeups 45.283 -> 22.642 a minute, period 160; planned-belt-slack by arithmetic (game: 100% with recovery)
- blocked-blocked-output-turbo-stack-1: selected even-hands -> planned-belt-slack, tied at 18.848 wakeups a minute, period 192; planned-belt-slack by arithmetic 37.696 -> 18.848 (game: 100% with recovery)
- config-AUTOMATION_SCIENCE_240: swings-1, not selected, stays no recovery, wake-ups 277.071 -> 123.448 a minute; the selection is unchanged
- config-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK: unchanged; its copies take 160 ore a second of 240 from each ore belt, and the windows by arithmetic (6 ticks) left the third copy of the 3-copy build at 3,600 of 4,800 in the game, so the planning run's windows stay (#660)

## Fractional swings back off to a count the machine takes (#655)
- config-ELECTROMAGNETIC_SCIENCE_330: selected swings-2 -> fractional, wakeups 163.869 -> 158.748 a minute, period 704; fractional swings were refused at 11/2 (the machine's own swings), 5, 4 and 3 output swings in a row and are now planned at 2 (game: 100% on both scaffolds)
- config-LITHIUM_PLATE_80_SILO_CHEST, config-UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT: a new fractional-swings clock, stable (620 and 118.209 wakeups a minute), not selected; it was refused before
- front-front-exit-turbo-mirrored-backed-different-items, front-front-exit-turbo-mirrored-moving-config-different-items, front-front-exit-turbo-unmirrored-backed-different-items, front-front-exit-turbo-unmirrored-moving-config-different-items, pickup-electromagnetic-turbo-straight-belt-backed, pickup-electromagnetic-turbo-straight-belt-moving, pickup-electromagnetic-turbo-underground-entrance-backed, pickup-electromagnetic-turbo-underground-entrance-moving, pickup-electromagnetic-turbo-underground-exit-backed, pickup-electromagnetic-turbo-underground-exit-moving: a new fractional-swings clock, stable (573.542 to 625.641 wakeups a minute), not selected; it was refused before
- config-AUTOMATION_SCIENCE_240, blocked-blocked-output-turbo-stack-3: a new fractional-swings clock, no recovery and unstable, not selected; it was refused before

## The surplus guard per taker (#654)
- config-PROCESSING_UNIT_80_CIRCUIT_EXPORT: planned-belt-slack stays stable, wake-ups 7,393.125 -> 5,628.75 a minute; the iron and cable takers into the circuit machines get windows of their three hands, and the circuits into the processing unit machines stay enabled
- variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP: planned-belt-slack stays stable, wake-ups 7,331.25 -> 5,280 a minute; the same windows on backed-up belts

## Pinned variants become jobs (#600)
- variants-AGRICULTURAL_SCIENCE_250_BACKED_UP, variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP, variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP, variants-STEEL_PLATE_26_WAGON_CHEST_IRON_ORE_OUT_OF_PERIOD: new jobs, the builds four game recordings are tied to (a sample with dead ends on its belts, or with iron ore left out of the period)
- variants-ADVANCED_CIRCUIT_240_BACKED_UP, variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING, variants-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY_BACKED_UP, variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS, variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP, variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP, variants-STEEL_HUB_26_CONTAINER_OUTPUT: new jobs, the builds generation tests pinned and the record now holds
- No existing job moved.

## Entry format

```
## <title> (#<number>)
- config-NAME: selected even-hands -> cut-hands, wake-ups 889 -> 640 a minute; the new hands cost fewer wake-ups
- pickup-A, pickup-B: period 972 -> 1944; the window now waits for the second hand
```

## The first record (#600)

- All 75 jobs: written for the first time from the blast of master `da6818f0`; no job moved.
