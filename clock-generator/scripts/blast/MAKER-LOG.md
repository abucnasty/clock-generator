# The maker log

An optional log of a blast. It says what each maker made, which clocks the generator listed, and why other clocks were dropped.
It is off by default.

```bash
bash scripts/blast/blast.sh run .. <out> --log            # writes <out>/maker-log/<job>.jsonl, one file a job
bash scripts/blast/blast.sh run .. <out> --repeat-check   # the log, with the repeat check of each listed clock
```

- The switch is `BLAST_LOG=1`, which `--log` sets. Every job then has a log.
- A log has one JSON line for each event. The first key of a line is `job`, the blast's job key.
- The record compares the clocks and results with or without the log. The job file reports the generation's loop work in both modes.
- A file is written whole when its job ends. A job that failed to generate has no log.
- A generation is given a log by `makerLog` in `GenerateClockOptions`. With none, no event is built and nothing is timed.
- The log reads what the generation computed. It asks for no check the generation did not run.
- The repeat check is not like that. It runs each listed clock that holds on one copy again (event `repeat_check`).
  Its switch is `BLAST_REPEAT_CHECK=1`, which `--repeat-check` sets with `BLAST_LOG=1`.
  A generation asks for it with `maker_log_repeat_check`. It is not on in CI or in a record write. It changes no job file.

Words: a **maker** is one of the generator's slots that makes a clock (`ClockAlternative.maker`). A **listed** clock is a clock in the result.
A **part** is a clock, or a way of the grouped hands rule, that Coordinated Sources can take windows from. A **composition** is a clock
Coordinated Sources makes by taking each source's windows from one part. A **reason** is a code with numbers, never a sentence.

## Format `maker-log-23`

`maker-log-23` adds `ranking_model` to the `job` event: the short name and semantic version of the ranking model that ordered the clocks and chose the recommendation. The other events of `maker-log-22` stay as they were.

`maker-log-22` adds the reason code `forced_swing_count` of Backward Scheduling. The other events of `maker-log-21` are as they were.

`maker-log-21` adds one key of `seconds.makers`, `copies-layer`, and one slot of `staged_manifest`, `copies-layer`. The other events of `maker-log-20` are as they were.

`maker-log-20` adds the reason code `no_planning_run` of Backward Scheduling, which was the cause `planning_run` of `no_whole_hand_period`. The other events of `maker-log-19` are as they were.

`maker-log-19` drops the reason code `copies_share_a_lane`: Backward Scheduling now makes clocks for such a build. The other events of `maker-log-18` are as they were.

`maker-log-18` drops the reason code `open_kit`: Backward Scheduling now makes clocks for such a build. The other events of `maker-log-17` are as they were.

`maker-log-17` adds the reason codes of Backward Scheduling: `no_whole_hand_period`, `copies_share_a_lane`, `open_kit`, `no_clock_proven`, `walk_limit` and `proven_not_stable`. An explore generation now gives the `not_made` events of its explored strategies. The other events of `maker-log-16` are as they were.

`maker-log-16` adds the events `neighbour` and `neighbour_outcome` and one key of `seconds.makers`, `neighbour-clocks`. The other events of `maker-log-15` are as they were.

`maker-log-15` adds `belt` to `input` and `output` of a `ledger` row, and counts the wakeups by a belt. The other events of `maker-log-14` are as they were.

`maker-log-14` adds `exhaustive` to `staged_manifest`: the exhaustive coverage's waits and its comparison of picks. The other events of `maker-log-13` are as they were.

`maker-log-13` adds the events of a staged generation (`stage_ticks`, `staged_manifest`, `staged_pool`), which only `blast.sh run --stages` gives. The other events of `maker-log-12` are as they were.

`maker-log-12` added the maker `time_study_smaller` and the reason code `time_study_smaller_refused`.

`maker-log-11` adds `windows` to `find_examined`. The other events of `maker-log-10` are as they were.

`maker-log-10` counted the whole job in `ticks` and `shadow`: the blast's properties and job checks after the generation too (purpose `job_check`), as the job's `loop_ledger` counts them.

`maker-log-9` added omitted ticks and cut reasons to `ticks` and listed clock completion times to `seconds`.

`maker-log-8` added the events `takt_step` and `takt_listed`. The events of `maker-log-7` are as they were.
`maker-log-7` keeps the one-copy timetable, lane loads, fills and claimed stacks. The detailed hand-condition observations were retired.

A field's name and meaning do not change. A new field, a field less or a changed meaning is a new format number.
`maker-log-6` added the event `region_stagger` and one key of `seconds.makers`, `region-layer`. The events of `maker-log-5` are as they were.
`maker-log-5` drops the field `fewer_copies_seconds` of `seconds` and the purpose `fewer_copies`: the generator no longer runs fewer copies on the shared lanes. The other events of `maker-log-4` are as they were.
`maker-log-4` added the event `shadow`. The events of `maker-log-3` are as they were.
`maker-log-3` added the event `ticks` and one key of `seconds.makers`, `primary-planning`. The planning of the primary clock was
made before every maker, so no seconds were counted to it. The events of `maker-log-2` are as they were.
`maker-log-2` added the events of the lanes the copies share (`job_lanes`, `lane_facts` and `missed_swings`), the `timetable` and the
`ledger` of each listed clock, the `repeat_check`, and two fields of `seconds`. The events of `maker-log-1` are as they were.
Field names are those of the record (`id`, `maker`, `verdict`, `holds`, `window_cycle_ticks`, `wake_ups`) where the record has them, so that a log joins the record on `job` and `id`.
`holds` is one copy alone, as in the record.
The lines of a file are in the order of the kinds below. Within a kind they are in the order the events were made.
Only `seconds` changes from one run to the next: without that line, two logs of one job are the same. It is the last line.

### `job`: one a job

The job and its copies. `shared_lanes`: the lanes the check of the shared lanes runs with the takers of the copies together. `unknown_end_lanes`: lanes of unknown end that the check runs as one copy alone.

```json
{"job":"config-FLYING_ROBOT_FRAME_80","group":"config","name":"FLYING_ROBOT_FRAME_80","event":"job","format":"maker-log-23","ranking_model":"axiom-1-0@1.0.0","recipe":"flying-robot-frame","copies":12,"copy_offset":{"x":6,"y":0},"shared_lanes":[{"belt_id":5,"lane":1,"item":"electronic-circuit"}],"unknown_end_lanes":[]}
```

### `job_lanes`: one a job whose copies share a lane

What the config states of its lanes and its copies, from the config alone. `output_belt_stated` and `copy_offset_stated`: whether the config states them.
`lane_loads`: for each take of the config's inserters from a belt (`laneLoads`), the lane load: `copies` times `items_per_second` (what one copy takes at the setpoint), over `supply_per_second` (what the lanes get for every copy).
`against_one` is `below`, `exactly` or `above` 1, compared exactly. `per_copy` is true where each copy has a lane of its own. `lane_loads` is null where the planner cannot plan the config.

```json
{"job":"config-FLYING_ROBOT_FRAME_80","event":"job_lanes","output_belt_stated":false,"copy_offset_stated":true,"lane_loads":[{"belt_id":5,"lanes":[1],"items":["electronic-circuit"],"per_copy":false,"copies":12,"items_per_second":10,"supply_per_second":120,"load":1,"against_one":"exactly"}]}
```

### `clock`: one for each listed clock

| Field | Meaning |
| --- | --- |
| `id`, `maker`, `verdict`, `holds`, `window_cycle_ticks` | as in the record |
| `used_terminal_swing_count` | the number of output swings the clock was made at |
| `listed_index`, `selected` | the place in the result, and whether it is the selected clock |
| `meets_target_rate` | the ranking's goal 1 figure |
| `wake_ups` | the record's wakeups a minute; null where the clock has none |
| `ranked_wake_ups` | the figure the selection ranks by (`ranking.wake_ups_per_minute`) |
| `shared_lane_losses` | one row for each lane where a taker of a copy loses swings: `belt_id`, `lane`, `item`, `copies` (the copies that lose), `takers_losing`, `swings_lost` (the sum of the swings lost, against one copy alone). Empty where none |
| `shared_lanes_not_checked` | true where the check of the shared lanes could not run |
| `loss_trials.one_copy` | null where the trials were not run. Else `survives`, `failed` (the losses it does not recover from) and `not_tried` (the count of losses left out after the first that failed) |
| `loss_trials.copies` | null where the trials on the copies were not made. Else `survives`, `failed`, `copies_short` (the copies not back) and `tried` |
| `loss_trials.one_copy_not_tried` | true where the clock holds and its trials could not be run |

A row of `failed` is a loss: `loss` (`supply`, `output` or `excess`), `items`, `trials_planned`, `trials_run`, `trials_recovered`, `cut_at` and `loss_ticks` of the first trial it does not recover from.

```json
{"job":"config-FLYING_ROBOT_FRAME_80","event":"clock","id":"takt_batches_observed","maker":"planned-belt-slack","listed_index":0,"selected":false,"verdict":"unstable","holds":true,"meets_target_rate":false,"window_cycle_ticks":288,"wake_ups":62.717770034843205,"ranked_wake_ups":62.717770034843205,"shared_lane_losses":[{"belt_id":5,"lane":1,"item":"electronic-circuit","copies":[4,5,6],"takers_losing":3,"swings_lost":186}],"shared_lanes_not_checked":false,"loss_trials":{"one_copy":{"survives":true,"failed":[],"not_tried":0},"copies":null,"one_copy_not_tried":false}}
```

### `windows`: one for each listed clock

The enable windows of each inserter and drill, as `[opening edge, closing edge]` in ticks of the period.
For a Coordinated Sources clock, `source_clocks` gives, for each source, the part its windows were taken from.

```json
{"job":"config-ACCUMULATOR_320","event":"windows","id":"coordinated_sources","window_cycle_ticks":972,"windows":{"inserter:1":[[0,0],[54,54]],"inserter:10":[[0,6],[49,55]]},"source_clocks":{"machine:1":"round_robin_polling","machine:3":"time_division_windows"}}
```

### `lane_facts`: one for each listed clock of a job whose copies share a lane

The facts of the lanes, read from the runs the check of the shared lanes made for the clock. The log asks for no other run.
`window_cycle_ticks` and `windows_hash` (FNV-1a of the `windows` of the clock's `windows` event, as JSON) join it to that event.
`reason` is null, or `not_run_with_copies` with its `cause`: `does_not_hold_one_copy` (the check runs only a clock that holds on one copy), `lanes_not_checked` (the check stopped with an error), `no_lane_run` or `not_noted`. Then `readings` and `runs` are empty.

| Field | Meaning |
| --- | --- |
| `readings` | for each reading of the lanes of unknown end (`reading` 0: a dead end, 1: an infinite end), from the run of one copy alone, for each item of each belt: |
| `readings[].lane_load` | the lane load of the clock: `copies` times `items_per_window_cycle` (what one copy took in a period, over `window_cycles` of the judged span), over `supply_per_window_cycle`, and `against_one` |
| `readings[].fill` | for each window of the takers (`opens`, `gap_ticks` to the next window opening): its `openings` with a take, the `longest_fill_ticks` the supply takes to bring back what every copy took in one, and the `openings_not_filled` before the next. `fills_in_time` is the check's refill arithmetic |
| `errors` | the errors of the parts of the facts that could not be read, which are left out; empty where none. The check's verdict never depends on them |
| `runs` | each run of the copies the check judged by: its `reading`, the `flow` of its first row, its `window_cycles`, its judged span from `first_cycle` up to `end_cycle`, and its `losses` |
| `runs[].claimed_stacks` | Shares of the lane by copy, their spacing, stack-passing time, pickups, earlier claims and travel from copy 1 |

```json
{"job":"config-FLYING_ROBOT_FRAME_80","event":"lane_facts","id":"takt_batches_observed","window_cycle_ticks":288,"windows_hash":"7a202363","reason":null,"readings":[{"reading":0,"lane_load":[{"belt_id":5,"item":"electronic-circuit","lanes":[1],"copies":12,"items_per_window_cycle":48,"supply_per_window_cycle":576,"load":1,"window_cycles":61,"against_one":"exactly"}],"fill":[{"belt_id":5,"item":"electronic-circuit","lanes":[1],"fills_in_time":false,"windows":[{"opens":13,"gap_ticks":144,"openings":61,"longest_fill_ticks":192,"openings_not_filled":61}]}]}],"errors":[],"runs":[{"reading":0,"flow":[1,0],"window_cycles":120,"first_cycle":62,"end_cycle":123,"losses":12,"claimed_stacks":[{"belt_id":5,"lane":1,"item":"electronic-circuit","spacing":"copy_offset","stack_ticks":2,"takers_without_windows":[],"copies":[{"copy":7,"travel_ticks":288,"pickups":12,"claimed":12}]}]}]}
```

The example is shortened: one item, one window, one copy.

### `timetable`: one for each listed clock
One timetable per listed clock. The one-copy long run records each inserter over the ticks used to count its wake-ups. A timetable requires a whole-tick period.

`reason` is null, or `no_run_of_one_copy` with its `cause`: `no_long_run` (the clock-only check made no long run: the clock does not
hold), `not_noted` or `not_read` (`errors` says why). Then `one_copy` is null. `windows_hash` joins it to the `windows` event.

A line has `from_tick` and `to_tick` (ticks of the run), its `rows`, `no_window` (the inserters with no window of the clock) and
`errors`. `one_copy` also has `ticks_before_stock`: the run's ticks before the first tick the record's wakeups are counted from.
Each row is an inserter: the `copies` read (1 is the config's own), its `windows` and `unmapped_open_ticks`.
`unmapped_open_ticks` are open ticks at a position that no window has. They are 0 where the record lines up with the clock. Each window:

| Field | Meaning |
| --- | --- |
| `start`, `ticks` | the window as the clock gives it: its first tick of the period and its length. Ranges that meet are one window. The range at the period's end and the range at its start are one window too |
| `openings`, `open_ticks` | its openings and open ticks in the span, over all the copies read |
| `needed`, `needed_ticks` | the first and the last needed tick, counted from `start` (null where none), and the count. In a needed tick the inserter's phase rule read its enable condition and the read let it go on. After the update its hand is at its pickup |
| `needed_by` | the needed ticks by kind: `start` (a hand starts), `fill` (a hand fills on), `wait` (a part hand waits for its machine) |
| `open_without_pickup` | open ticks that were not needed. An inserter in sleep on a list makes no read, so its ticks in sleep count here |
| `cut_hands`, `cut_empty` | hands the close of the window cut at their pickup, and of them the empty hands |
| `ticks_to_swing`, `not_swung` | the cut hands by their open ticks to the swing: from the next opening to the tick the hand leaves for the sink. `not_swung`: the cut hands that do not leave in the record |
| `needed_from_start` | `one_copy` only: `needed` over the whole run from its first tick, the warm-up included. The repeat check narrows to it |

```json
{"job":"config-AUTOMATION_SCIENCE_240","event":"timetable","id":"pitch_pickups","window_cycle_ticks":72,"windows_hash":"4f29c18f","reason":null,"one_copy":{"from_tick":433,"to_tick":721,"rows":[{"inserter_id":"inserter:1","copies":[1],"windows":[{"start":1,"ticks":24,"openings":4,"open_ticks":96,"needed":[0,23],"needed_ticks":33,"needed_by":{"start":9,"fill":23,"wait":1},"open_without_pickup":63,"cut_hands":0,"cut_empty":0,"ticks_to_swing":{},"not_swung":0,"needed_from_start":[0,23]}],"unmapped_open_ticks":0}],"no_window":[],"errors":[],"ticks_before_stock":433},"errors":[]}
```

The example is shortened: one inserter, one window, one run of the copies.

### `ledger`: one for each listed clock

The wakeups of the run of one copy that the record's wakeups are from. They are counted over the same ticks, as the record counts them.
`reason` is as in `timetable`; then `ledger` is null. `record` is the record's: `wake_ups` (the count), `ticks` and `wake_ups_per_minute`.
`adds_up` is true where the ledger has the same count over the same ticks. The value a minute must be the same too. It is null where one is missing.

`ledger` has `from_tick` and `to_tick` (ticks of the stock the wakeups are counted on), `ticks`, `wake_ups`, `wake_ups_per_minute` and
a row for each inserter:

| Field | Meaning |
| --- | --- |
| `input` | wakeups from the list of the machine it puts into: by the `machine` (a craft start, or a fuel item its burner took), by an `inserter` (a take from the machine's output). `belt` is always 0 |
| `output` | wakeups from the list of the machine or the belt it takes from: by the `machine` (a result), by an `inserter` (fuel put in), by the `belt` (its first step) |
| `ghost` | of those, by list, the ghost wakeups: the clock switched the inserter off while it was in sleep on the list |
| `empty_hand_enabled_ticks` | ticks it was enabled with an empty hand and its arm not away: at its `pickup`, or at `rest` |

```json
{"job":"config-AUTOMATION_SCIENCE_240","event":"ledger","id":"pitch_pickups","reason":null,"record":{"wake_ups":4,"ticks":287,"wake_ups_per_minute":50.174216027874564},"adds_up":true,"ledger":{"from_tick":1,"to_tick":288,"ticks":287,"wake_ups":4,"wake_ups_per_minute":50.174216027874564,"rows":[{"inserter_id":"inserter:1","input":{"machine":4,"inserter":0,"belt":0},"output":{"machine":0,"inserter":0,"belt":0},"ghost":{"input":3,"output":0},"empty_hand_enabled_ticks":{"pickup":0,"rest":7}}]}}
```

The example is shortened: one inserter.

### `repeat_check`: one for each listed clock, only with `--repeat-check`

The clock runs from the cold start as its long run is made, for all the periods of the long run. Each window is narrowed to its
`needed_from_start` in that run, with no margin. A window with no needed tick stays as it is. A window that its needed ticks fill
stays as it is too. The narrowed clock runs again from the same start. Each hand of each inserter is compared tick for tick with the
first run. Where a hand is not the same, each narrowed window opens 1, 2 or more ticks earlier, until the run repeats. A window never
opens before its own opening. Nothing the check makes is listed, ranked or kept.

`reason` is null, or `not_repeat_checked` with its `cause`: `does_not_hold_one_copy`, `window_cycle_not_whole`, `not_noted`, or
`error` (then `error` gives it). Then `check` is null.

| Field | Meaning |
| --- | --- |
| `ticks` | the ticks of the first run compared |
| `windows` | the windows `narrowed`, those `not_needed` (no needed tick), and `all` |
| `same_needed_as_timetable` | true where the first run has the needed ticks of the clock's `timetable` (`needed_from_start`); null where the clock has no timetable |
| `control_repeats` | the clock run again on its own windows repeats the first run. Where it does not, nothing else can be read |
| `earlier_by` | the ticks the narrowed windows open before their first needed tick in the run that repeats; null where none repeats |
| `earlier_by_most` | the most `earlier_by` can be: there every narrowed window opens where it did |
| `runs` | the runs made, the first and the control run included |
| `first_difference`, `last_difference` | the first hand that is not the same, in the run with no earlier opening and in the last run: `tick`, `inserter_id`, and the items `held` in the first run and `held_again` |
| `shared_sources` | `machine_with_takers`: a machine two or more inserters take from. `taken_in_one_tick`: a source of one item that two takers can take from in one tick, by their windows. An inserter with no window is always enabled |

```json
{"job":"config-AUTOMATION_SCIENCE_240","event":"repeat_check","id":"pitch_pickups","reason":null,"check":{"ticks":9576,"windows":{"narrowed":2,"not_needed":0,"all":3},"same_needed_as_timetable":true,"earlier_by_most":0,"shared_sources":{"machine_with_takers":false,"taken_in_one_tick":false},"control_repeats":true,"earlier_by":0,"runs":3,"first_difference":null,"last_difference":null}}
```

### `composition`: the compositions Coordinated Sources judged, made or dropped

| Field | Meaning |
| --- | --- |
| `outcome` | `taken` (the local choice took it), `untried` (it holds, and its loss trial on one copy could not be run), `dropped`, or `listed` |
| `final` | true for the clock the maker made at the end, and for the last composition the margin check refused |
| `parts` | for each source, the part its windows are from; null for a clock the maker made again |
| `window_cycle_ticks`, `wake_ups` | the shared period, and the wakeups a minute on one copy (null where the composition did not hold to the long run) |
| `reason` | null, or the code it was dropped for |
| `verdict`, `holds`, `shared_lane_losses`, `loss_trials`, and so on | on the `final` event only: what the checks found of the clock, as a `clock` event has it. A final composition with the reason `not_stable` is the clock the copies drop |

```json
{"job":"config-ACCUMULATOR_320","event":"composition","outcome":"dropped","final":false,"window_cycle_ticks":972,"wake_ups":674.2128009878576,"parts":{"machine:1":"round_robin_polling","machine:4":"staged"},"reason":{"code":"margin_check","check":"shifted","shift_ticks":-1,"group_size":2}}
```

### `part`: the parts offered, left out or refused

`kind` is `clock` or `way`. `outcome`:

| Outcome | Meaning | Fields |
| --- | --- | --- |
| `recommended` | the clock the windows are composed around | none more |
| `admitted` | the maker takes windows from it | `sources`: the sources it gives windows to alone, empty where it gives all |
| `no_new_windows` | it gives no window that another part does not | `sources` |
| `refused` | the maker takes no window from it, or only those of `sources` | `reasons`, `sources` |
| `excluded` | it was left out before the maker saw it: a listed clock that does not hold on one copy | `reasons` |
| `dropped` | a way of the grouped hands rule that was offered, and its loss trial on one copy failed | `reasons` |

A way that failed its margin check before it was offered is a `refused` part of the kind `way`. A way has no `verdict` or `wake_ups`.

```json
{"job":"config-ACCUMULATOR_320","event":"part","part":"takt_batches_observed_swings_2","kind":"clock","window_cycle_ticks":972,"wake_ups":null,"verdict":"unstable","outcome":"excluded","reasons":[{"code":"not_stable","verdict":"unstable"}]}
```

### `neighbour`, `neighbour_outcome`: the settings next to those where Coordinated Sources stopped

After the check of the selected clock, the generator shortens the enable windows of the clocks next to the settings Coordinated Sources ended on
([Clock candidates](../../docs/clock-candidates.md#coordinated-sources)). `neighbour` is one for each clock it tried, in the order it made them:

| Field | Meaning |
| --- | --- |
| `source`, `part` | the source whose setting is another, and the part that gives it; both null for the clock where the search stopped |
| `count`, `wake_ups` | the wakeups a minute before and after its windows were shortened; `wake_ups` is null where it was dropped before that. Where the shortening could not give fewer wakeups than the selected clock has, it is the number of the clock as it was made |
| `outcome`, `reason` | `made`, or `dropped` with the code of the check that refused it |

`neighbour_outcome` is one for each clock made, in the order the generator tried them, the fewest wakeups first:

| Field | Meaning |
| --- | --- |
| `index` | its place among the clocks made |
| `wake_ups` | its wakeups a minute with its windows shortened |
| `outcome` | `taken`, `not_stable`, `not_fewer`, `falls_short` or `unanswered` (its longer run), or `ranked_after`: it is stable and has fewer wakeups, and only the ranking keeps the selected clock before it |
| `reason` | with `ranked_after`: the key of the ranking that decided |

### `region_stagger`: the stagger proposals of a repeated group of machines, judged on the whole build

Where the build has repeated groups of machines, the generator makes the clocks of one group alone and uses them on every group
(the maker `region-layer`). The stagger step of that generation judges each proposal with the group's windows on every group of the
whole build. There is one event for each proposal, in the order of the belts and then of the proposals. A job with no repeated group has none.

| Field | Meaning |
| --- | --- |
| `region` | the group the clocks were made for (`machine:4/region:1`) |
| `window_cycle_ticks`, `belt` | the period of the composition, and the belt whose takers share the window |
| `reference` | the arm whose turn the shared window is moved from (`inserter:2`); `cluster:<arm>` where the window is that arm's own observed cluster |
| `wake_ups` | the wakeups a minute on one copy of the whole build, to a thousandth, where the proposal holds to the long run; else null |
| `outcome` | `taken`, `retained`, or `not_reached` (a proposal of a higher cost than the one taken, or none was refused before it) |
| `reason` | for `retained`: `joint_check_failed` (with `stage`), `no_fewer_wake_ups` or `recovery_worse`; else null |
| `recovery` | where the recovery gate read it: the worse of the two readings (one copy, copies) of the proposal and of the clock it would change |

```json
{"job":"config-UTILITY_SCIENCE_320_METERED_TAKERS","event":"region_stagger","region":"machine:4/region:1","window_cycle_ticks":324,"belt":"belt:5","reference":"cluster:inserter:2","wake_ups":498.707,"outcome":"taken","reason":null,"recovery":{"proposal":19,"clock":19}}
```

### `not_made`: a strategy that made no clock

```json
{"job":"config-ACCUMULATOR_320","event":"not_made","id":"shifted-swings","reason":{"code":"no_search_pick","search":"phase_shifted_batch"}}
```

### `takt_step`: one per Takt Batches window room attempt

The step runs where the planned clock and its fallbacks do not hold as built. It makes the clock again from the planning run's
first steady period, with room after each output window for the rest of a hand that its machine fills only after the window.
If the weighted clock fails the step's checks, machines of one recipe with different rates can try a feasible equal split.
This event says what the step did. It does not say that its clock was listed: a later remake or fallback can replace it (`takt_listed`).

| Field | Meaning |
| --- | --- |
| `attempt` | the call: `{"call":"primary"}`, or `{"call":"higher_swings"}` or `{"call":"lower_swings"}` with `swings`, the output swings of that call |
| `count` | the output swings in a row that the plan was made at, where the config sets them; else `null` |
| `steady_cycle` | the period the windows are read off; `null` where the step stopped before it found one |
| `transform` | the room added: `hand_rest` |
| `kept` | whether the step's clock replaced the fallback's |
| `output_shares` | `equal` for an attempt with equal shares, absent on the ordinary attempt |
| `reason` | result of an equal-share attempt or output-hand refusal, in words |
| `outcome` | what came of it, as a code: `kept`, `not_applicable` (the plan clocks no output inserter for the setpoint item whose hand exceeds what its machine holds at the output block, or the plan uses a non-whole-tick period, an exact period (`exact_ticks` is present), or fractional swings), `no_planning_inputs`, `other_arms`, `other_windows` and `other_output` (the recording's first period is not the plan's), `no_steady_cycle`, `exports_with_always_enabled` (the build exports and has an inserter always enabled, so no period's export amounts can be measured), `cycle_verdict_refused` (the steady period's verdict cannot be measured), `cycle_verdict_fails`, `empty_windows`, `no_windows`, `always_enabled` and `over_ceiling` (with a field `inserter`: the clock leaves an arm ungated, or an output inserter enabled over half the period), `not_held_as_built`, `final_history_refused` (the core refused a final history of one of the step's runs) |

The equal-share attempt can also return `equal_plan_refused` if the balance cannot fit, or `recovery_failed` if the clock
could not demonstrate recovery.

The step returns `takt_output_hands` for physical drops above the item target in the retained planning period or final
replay, and `takt_output_trace` when the ledger, observation or rollover carry cannot establish the allowance.

```json
{"job":"config-ACCUMULATOR_320","event":"takt_step","attempt":{"call":"higher_swings","swings":2},"count":2,"steady_cycle":null,"transform":"hand_rest","kept":false,"outcome":"not_applicable"}
```

### `takt_listed`: one for each listed Takt Batches clock

The note from the window room step that made the listed clock. Verified tightening carries the note to the replacement
clock. A clock with no note has `note: null` and `cause: "not_noted"`.

| Field | Meaning |
| --- | --- |
| `id` | the listed clock's id (`takt_batches_observed`, `takt_batches_observed_swings_N`, `takt_batches_swings_N`) |
| `note` | `attempt`, `count`, `steady_cycle`, `transform` and optional `output_shares`, as in `takt_step`, or `null` |
| `cause` | `null` with a note; `not_noted` without one |

```json
{"job":"config-ACCUMULATOR_320","event":"takt_listed","id":"takt_batches_observed","note":null,"cause":"not_noted"}
```

### `find_examined`: each listed clock the Find gate judged, only with `CLOCK_FIND_PREVIEW` set to `0` or `1`

`qualifies`: whether the clock passes the Find gate. `failed_clause`: the clause it fails, where it does not. `copies_not_judged`: the
partial copies whose output was not judged. `windows`: the clock's windows and period, as `find_confirmed` names the clock that
passed: the two join on `windows`.

```json
{"job":"config-FLYING_ROBOT_FRAME_80","event":"find_examined","id":"pitch_pickups","qualifies":true,"windows":"[72,[[\"inserter:1\",[[1,24]]]]]"}
```

### `ticks`: one a job

The ticks the job simulated, by `maker`, `purpose` and `stage`: its generation and the blast's properties and job checks after it, as the job's `loop_ledger` counts them with the log off. A row is made only for a loop that was run. There is no line for a tick or for a run.
The ticks of all the rows add up to every tick the job simulated. The rows are in the order of `maker` (null first, then by name), `purpose` and `loop`.

| Field | Meaning |
| --- | --- |
| `maker` | the key of `seconds.makers` of the maker that asked for the run; null where no maker did (the repeat check is one) |
| `purpose` | why the run was made: `planning`, `first_span`, `long_run`, `start_phase`, `quick_trial`, `trial_one_copy`, `trial_copies`, `shared_lane_check`, `repeat_check`, `start_dependence`, `wakeups_from_starts`, `margin_check`, `window_derivation`, `pitch_pickups`, `fuel_view`, `config_check`, `job_check`. `job_check` holds every run of the blast's properties and job checks after the generation, with no maker. `no_purpose` is a fault of the log. The blast has none. A check with more than one kind of run (`quick_trial`, `trial_copies`) has all its runs in its own row |
| `stage` | `prepare`, `warm_up` or `judged`: where in the run the ticks fell |
| `loop` | the tick loop that made them: `prepare_step`, `warmup_step`, `simulate_step`, `loss_trials` or `phase_proof`. The `stage` follows from the `loop`. `judged` also holds `loss_trials` and `phase_proof`. For the ticks of the recorded run alone, take `simulate_step` |
| `runs`, `ticks` | the loops that were run, and their ticks. A warm-up that stops at its repeat counts the ticks it made, not the ticks asked for |

`left_out` counts ticks skipped at a proved repeat. The job file's `loop_ledger` adds up work even
without the maker log. `cut_reasons` counts unkeyed cuts, cuts without a usable repeat, inexact
matches, repeats with a quiet stretch and jumps. `no_repeat` includes exact proofs the cut could not jump on.

`memo_hits`: one row for each `maker` and `purpose`, with `hits`: runs the generation used again. Such a run makes no tick.

```json
{"job":"config-ACCUMULATOR_320","event":"ticks","rows":[{"maker":"derived","purpose":"long_run","stage":"judged","loop":"simulate_step","runs":4,"ticks":22357,"left_out":32076},{"maker":"derived","purpose":"trial_one_copy","stage":"judged","loop":"loss_trials","runs":2,"ticks":153454,"left_out":0},{"maker":"even-hands","purpose":"trial_one_copy","stage":"judged","loop":"loss_trials","runs":2,"ticks":108731,"left_out":0}],"cut_reasons":{"not_keyed":0,"no_repeat":128,"inexact_repeat":0,"refused_quiet":0,"jumped":0},"memo_hits":[]}
```

The example is shortened: five rows.

### `stage_ticks`, `staged_manifest`, `staged_pool`: one each a job of a staged generation

Only a staged generation (`blast.sh run --stages full`, `generateStaged` in `src/crafting/alternatives/staged.ts`) gives these. A generation that is not staged gives none of them.

`stage_ticks` holds the ticks of `ticks` by layer and pass and by maker: a row for each `bucket` and `maker` that simulated, with `runs` and `ticks`.
A `bucket` is `layer<1|2>:<pass>`. A pass is `wait:<ticks>` (an output-wait pass), `unrestricted` (the pass with no wait, and the one pass of a build with
no output swing limit) or `outside` (the work before and after the passes: the shared preflight and
the selected clock's proof). The buckets do not overlap. The ticks of the rows add up to the generation's ticks, both by bucket and by maker: the
ticks of `ticks` less its `job_check` rows (the blast's checks after the generation, which `stage_ticks` does not count).

`staged_manifest` has the `stages`, the `coverage`, the `policy` version and `rows`: one row for each slot of each pass (`slot`, `layer`, `pass`). Its `status`
is `attempted`, `inapplicable` (the slot does not apply to the build), `deferred` (a gate of today's policy did not run it), `excluded` (an explored
strategy) or `duplicate` (it made only clocks that an earlier slot listed). A row that is not `attempted` has its `reason`. An attempted or duplicate
row has `made`: whether the slot gave a run. The `primary` row has `maker`, the definition that made the primary clock (`planned-belt-slack`,
`full-hand`, ...); its planning is timed apart in `seconds` (`primary-planning`). The `priced_proof` row, in the pass `outside`, is the selected clock's
proof, where the generation prices it; it makes no clock.

With the coverage `exhaustive` the rows of layer 2 follow those of layer 1, and `staged_manifest` also has `exhaustive` (`staged-exhaustive.ts`):
`waits` (`layer1`: the waits layer 1 reached; `exposed`: the waits each layer 2 pass's clocks were judged at; `passes`: the layer 2 passes in the order
they ran, the pass with no wait first; `unrun`: on a build with no output swing limit, its waits with the reason `no_swing_limit`, or
`fractional_swings`) and `comparison` (`stated_wait`, the wait of the pass layer 1's selection came from; `layer1_pick` and `union_pick`, both before tightening; `verdict`
`better`, `tie`, `worse` or `no_pick`; `passes`; `tie_value_differs`; and the diagnostics `other_waits` and `per_pass`). A pick has the `layer` and
`pass` of the run it was listed in, `id`, `key`, `result_key`, `wake_ups_per_minute` and `qualifies` at its wait. In layer 2 the tightening row is
`excluded` (tightening belongs to Optimize) and layer 2 gives no result events: those of the log are layer 1's.

`staged_pool` has `entries`: every clock the makers made, captured before any alias filter dropped it, one entry for each value. `key` is the sha256 of
the whole clock as made (of the raw output, for an alias returned before it was assessed: `assessed` false, never `selectable`). `result_key` is the
sha256 of its generation result. `signature` and `windows` are sha256 of its run signature and its windows. `id`, `verdict`, `judged_output_wait`,
`ranking` (the raw rank inputs) and `proof` are as the clock has them. `provenance` lists each time it was made, the first credited: `kind` (`made`,
`alias`, `window_merge` or `tightened`), `slot`, `maker` (the definition that made it), `layer`, `pass`, and `aliases` (the sha256 of the signature of the
clock it is the same as) or `replaces` (the `result_key` of the clock a window merge or a tightening replaces: a listing can rename that clock, a
region clock as `<id>_region` and a clock of one copy as `<id>_copies`, and the pool holds it as it was made).

### `shadow`: one a job

Each run warms up before the period that is judged. The shadow reads that warm-up against the judged period: the first period of the recorded run.
For each period of the warm-up, and for the judged period, it counts the items that each output inserter dropped in it. The two are equal when every output gave the same count.
The warm-up is not changed, and no period of it is skipped. The shadow gives the period in which the warm-up first gave the judged period's output.
The runs are those of the whole job, as in `ticks`. A run whose histories are read after it was asked is asked again whole, and steps its warm-up again: that is a second run in both. A row is a count of warm-up runs, not a line for a run. The rows are in the order of `maker` (null first, then by name), `purpose`, `outcome` and `cycle`.
The runs of the rows of one `maker` and `purpose` add up to the `runs` of its `warmup_step` rows in `ticks`.

| Field | Meaning |
| --- | --- |
| `maker`, `purpose` | as in `ticks` |
| `outcome` | `found`: a period of the warm-up gave the judged period's output. `none`: no period the warm-up ran did. `no_warm_up`: the warm-up was asked for no whole period. `not_judged`: the run gave no judged period (it was shorter than a period, or an error ended it). `not_whole`: the period is not a whole number of ticks. `no_output`: the build has no output inserter |
| `cycle` | the first period of the warm-up that gave the judged period's output, counted from 1; null unless `outcome` is `found` |
| `stays` | true when every later period that the warm-up ran gave that output too; false unless `outcome` is `found` |
| `ran` | the whole periods the warm-up ran. A warm-up that stops at its repeat runs fewer than it was asked for |
| `asked` | the whole periods the warm-up was asked for |
| `runs` | the warm-up runs with these values |

```json
{"job":"config-ACCUMULATOR_320","event":"shadow","rows":[{"maker":"derived","purpose":"planning","outcome":"found","cycle":3,"stays":false,"ran":10,"asked":10,"runs":1},{"maker":"derived","purpose":"first_span","outcome":"found","cycle":5,"stays":false,"ran":7,"asked":10,"runs":1},{"maker":"fractional","purpose":"planning","outcome":"none","cycle":null,"stays":false,"ran":10,"asked":10,"runs":2}]}
```

The example is shortened: three rows.

### `seconds`: the seconds of the job

`clocks` lists the final clocks in listing order, with their ID, whether each holds and the seconds
from the start of generation to completion of the run that made it. A holding clock has a holding
assessment and a stable or no-recovery verdict. Discarded swing passes contribute no clock timing.
When both sides of a comparison were made with `--log`, `blast.sh compare` reports each job's earliest holding clock and its completion time.

`makers`: the seconds each maker took (the key is `maker`). `primary-planning`: the planning of the primary clock and its checks, which is made before every maker. It is no clock's `maker`. The key of the primary clock holds its own run, as before. `region-layer`: the clocks of one repeated group of machines, the generation of that group alone included; the makers of that generation have no key of their own. `copies-layer`: the same for one of the equal copies of a build. The other fields are the seconds of the checks: with the copies (`shared_lane_check_seconds`, `copies_trial_seconds`) and the loss trials on one copy (`loss_trials_one_copy_seconds`). The seconds of a check a maker asked for are also in the maker's seconds.
`timetable_seconds`: the reading of the timetable and the ledger of each run of one copy, after the run. The record of a run is made while it runs. Its seconds are in the seconds of the check that runs it. `repeat_check_seconds`: the repeat checks, 0 without the switch.
A check that makers share is counted where it was first made. The figures are wall-clock seconds. The example shows three clock rows.

```json
{"job":"config-ACCUMULATOR_320","event":"seconds","clocks":[{"id":"round_robin_polling","holds":true,"seconds":0.696},{"id":"round_robin_polling_per_hand","holds":true,"seconds":0.842},{"id":"time_division_windows","holds":true,"seconds":2.047}],"makers":{"primary-planning":0.658,"planned-belt-slack":0.472,"fractional":0.521,"even-hands":0.364,"swings-2":0.094,"swings-4":0.065,"derived":0.678,"shifted-swings":0.27,"per-branch":4.568,"tighten-selected":11.318},"shared_lane_check_seconds":0.001,"copies_trial_seconds":0,"loss_trials_one_copy_seconds":0.296,"timetable_seconds":0.833,"repeat_check_seconds":1.077}
```

The example is of a run with the repeat check.

## Reasons

A reason is `{"code": ..., <numbers>}`. The fields of a code are the same every time.
The list is `MAKER_REASON_CODES` in `src/crafting/run-log/maker-log.ts`. A test checks that a log has no code that the list does not have.

| Code | Fields | Where it is given |
| --- | --- | --- |
| `takes_from_belt` | `inserter`, `source_kind` | `not_made`: Time-Division Windows need every inserter to take from a machine or a chest |
| `has_drills` | none | `not_made`: Time-Division Windows are not made for a build with drills |
| `no_search_pick` | `search` | `not_made`: the search for a moved output swing (`moved_output_swing`) or a shifted round of swings (`phase_shifted_batch`) found none that passes the clock-only check |
| `fractional_swings_over_limit` | `sub_cycle` (null where the swings divide evenly), `swings_required`, `swings_max`, `total_swings`, `cycle_multiplier` | `not_made`: the insertion limits do not allow the fractional swings |
| `output_share_limit` | `hands_required` (exact text), `window_cycle_ticks` | `not_made`: the named machines or their output paths cannot fit the required whole hands in a balanced repeat |
| `primitive_grouped_hand_limit` | `inserter` (inserter ID), `machine` (destination machine ID), `hands_required` (required consecutive hands), `hands_fit` (maximum consecutive hands under the machine's input limit) | `not_made`: every separate-window construction for Round-Robin Polling with a shorter period hit the same consecutive hand limit |
| `observed_window_cycle_limit` | `window_cycle_ticks` (the primary clock's period), `limit_ticks` (the largest primary period admitted) | `not_made`: Time-Study Windows and Moved Output Swing are left out when the primary period exceeds the limit |
| `time_study_missing_window` | `inserter`, `lcm`, `window_cycle_ticks` | `not_made`: Time Study observed no window for an inserter that needs one |
| `time_study_smaller_refused` | `terminal_swing_count`, `lcm`, `cause` | `not_made`: the smaller Time Study trial could not be made, verified, or listed |
| `takt_output_hands` | `stage`, `cycle`, `terminal_swing_count`, `window_cycle_ticks`, `inserter`, `item`, `allowed_hands`, `allowed_items`, `started`, `picked`, `dropped`, `first_excess_tick` | `not_made`: Takt physical output exceeded the item target. The tick and inserter identify the drop that crossed the target. The remaining counts describe that arm and its planner allocation for diagnosis. Also used for Pitch Pickups reusing that schedule and for grouped Takt |
| `takt_output_trace` | `stage`, `cycle`, `terminal_swing_count`, `window_cycle_ticks`, `cause` | The same events when the reference ledger exceeds the setpoint or the observation is incomplete or disagrees with the simulator |
| `window_cycle_not_whole`, `recommended_not_a_part`, `plans_on_other_window_cycle`, `no_source_has_choice`, `keeps_recommended_clock` | `window_cycle_ticks`; none; `planned_ticks`, `recommended_ticks`; none; none | `not_made`: Coordinated Sources had nothing to compose |
| `no_metered_takers` | `target_machines` (the machines that make the target) | `not_made`: Round-Robin Polling with metered takers needs a machine that hands an ingredient to two or more of the machines that make the target |
| `metered_window_unproved` | `inserter`, `cause` (control, hand, shared_route, rotation, return, cycle_edge or overlap) | `not_made`: the metered enable window cannot be bounded for this route or turn placement |
| `metered_plan_override` | `terminal_swing_count` (null for AUTO), `lcm` | `not_made`: an explicit planning setting lies outside the metered maker’s supported count or LCM |
| `no_count_holds` | `swings_max` (the most output swings tried), `whole_counts` (the counts on which every taker moves whole hands and crafts), `as_built_refusals`, `margin_refusals` (the counts whose windows failed the as-built check, or the margin of a tick) | `not_made`: Round-Robin Polling with metered takers found no output swing count whose windows hold |
| `forced_swing_count` | `terminal_swing_count` (the forced number of swings in a row) | `not_made`: Backward Scheduling keeps no forced number of output swings in a row above 1, and no forced number of input swings in a row |
| `no_whole_hand_period` | `cause` (`own_control`: the windows or the setting that the user gives an inserter do not fit; `calculation`: the plan cannot be calculated), `inserter` (the one with that setting, else null) | `not_made`: Backward Scheduling found no clock in which every inserter moves whole hands. The log text of the generation has the error |
| `no_planning_run` | `period_ticks` (the shortest period in which every inserter makes whole hands, or the period of the clock that cannot be planned) | `not_made`: no planning run of the build can be made on the period of the clocks of Backward Scheduling. When no repeat of the period can be planned, the build is refused before any walk |
| `no_clock_proven` | `clocks_tried`, `walks`, `ticks` (of all walks through the build) | `not_made`: the calculation of Backward Scheduling accepted no clock |
| `walk_limit` | `limit_ticks`, `walks`, `ticks` | `not_made`: the walks reached their limit of ticks before the calculation accepted a clock |
| `proven_not_stable` | `window_cycle_ticks`, `verdict` | `not_made`: a clock that the calculation of Backward Scheduling accepted is listed, and its verdict is not `stable`. The event has the id of that clock's maker |
| `planning_run_moved_nothing` | `window_cycle_ticks` (the ticks of the planning run's period), `expected_items` (the output it was to move) | `not_made`: the planning run moved no item, so the clock exports no control |
| `own_windows_closed` | `window_cycle_ticks` (the clock's period) | `not_made`: no enable window that the user gives an inserter opens in the clock's period |
| `same_as_listed_clock` | none | `not_made`, `composition`: the clock made is one that is listed already |
| `not_stable` | `verdict` | `part`: a clock that is not stable and does not hold on one copy gives no windows. `composition`, `not_made`: the clock made is not stable |
| `margin_check` | `check` (`as_placed`, or `shifted` for a group moved a tick), `shift_ticks`, `group_size` (the inserters in the group) | `composition`, `part`: the windows do not hold with their margin |
| `does_not_hold` | `stage` (`long_run`, or `whole_check`) | `composition`: the clock does not hold |
| `loss_trial_one_copy` | `tried` (false where the trials could not be run) | `composition`, `part`: the clock does not recover from a loss on one copy |
| `does_not_hold_with_copies` | `check` (`shared_lanes` where a taker of a copy loses swings on a shared lane, else `loss_trials` where a copy is not back after a trial on the copies) | `composition`: Coordinated Sources does not take the composition, or ends no local choice on it, because it does not hold with the copies. Where the local choice on one copy ends on such a composition, that composition is logged with this reason too. Then the local choice runs again with the copies |
| `cycle_does_not_divide` | `part_window_cycle_ticks`, `shared_window_cycle_ticks` | `part`: its period does not divide the shared one |
| `not_counted` | none | `part`: the long run of its own clock was not counted |
| `does_not_hold_alone` | `source` (null for its own clock), `check` (`first_window_cycle`, `pickup_phase`, `long_run`, `not_checked`), `items`, `expected_items` | `part`: its clock, or the recommended clock with its windows for one source, does not hold |
| `same_windows_as_part` | `part` | `part`: another part has the same windows |
| `not_run_with_copies` | `cause` | `lane_facts`: the clock has no facts of the lanes (see `lane_facts`) |
| `no_run_of_one_copy` | `cause` | `timetable`, `ledger`: the run of one copy was not read (see `timetable`) |
| `not_repeat_checked` | `cause` | `repeat_check`: the clock was not run again (see `repeat_check`) |
| `other` | none | a reason no site gave a code. This is a fault of the log. The blast has none |

## What the log does not hold

- Clocks that a maker drops inside its own search, such as the grouped hands rule's ways that fail the loss trial in `generate-clock.ts`, are not logged. The log has the ways of the grouped hands rule that the margin check and the loss trial drop (`part`).
- Coordinated Sources is made on the periods of two clocks, each around its own clock (`recommended` names it). The log
  has every event of the period whose clock is listed, or of the recommended clock's where none is. Of the other periods
  it has only the compositions judged before the end (`final` false), each with its own `window_cycle_ticks`; their parts, their
  `final` compositions and their `not_made` are not logged.
- A `not_made` reason that a maker raises without a code is `other`. The makers of the grouped hands rule give many such reasons. The 86 jobs of the record have none.
