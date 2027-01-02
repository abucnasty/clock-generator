# Clock strategies

The generator tries scheduling strategies, then checks their output, sampled starts and recovery after a supply
stop and after an output blockage. A strategy can produce the same clock as another strategy on one build and a useful
different clock on another. Identical verification results should be shared within a generation.

## Purpose and removal audit

The October 2026 audit retains the scheduling strategies tested so far and identifies one redundant construction:
the clock for belts with backpressure when no inserter picks from a belt. Both belt-mode clocks, that one and the moving-belt clock, have since been removed (below).
Removal trials confirm current benefits from the other tested strategies, including default fallback cases.
Game recordings establish behavior for their recorded fixtures, not every possible build.

| Strategy | Purpose and evidence | Recommendation |
| --- | --- | --- |
| Batched swings | Baseline schedule grouped around the crafts of the output machine. | Keep. |
| Fractional swings | Handles fractional hand counts. [Utility Science](../src/crafting/builds/utility-science.generation.test.ts) selects it at 16.07 wakeups/minute versus 26.79 for batched swings. | Keep; share duplicate verification when no different clock results. |
| Other output swing counts | Changes buffering and the period. [Logistic Science](../src/crafting/builds/logistic-science.generation.test.ts) keeps its planned count of 4 output swings; Agriculture selects two. The October 2026 removal trial confirms a current benefit from the farthest clock with more output swings in a row on iron bacteria. No clock is made at 3 or 5 swings beside the planned one: a clock at those counts is made only where the plan or the config sets the count. | Keep both fewer and more swings in a row. |
| Even hands | Synchronizes inserters sharing sources or mirrored machines. The [accumulator control](../src/crafting/candidates/time-division-windows.test.ts) recorded 576 items in each of 46 periods. | Keep. |
| Observed windows | Derives windows from actual transfers, and holds when they pass the clock-only check, not when the run they were observed in does (#269: on the express moving undergrounds that run moves 560 of 528 at 3 output swings while the windows hold, natively too). Its clock-only checks judge each moving lane-phase start over its repeating cycle, not its first period (#272: read off a run from one lane phase, the express mirrored moving over-the-hood windows held their first period from every start but repeated six 112s and one 96 from nine of 64, as the game did; their padding now takes 3 ticks more, which holds 112 natively). The October 2026 removal trial worsens backed-up belted Utility from 0 to 10.71 wakeups/minute. [Production Science](../src/crafting/builds/generate-blueprint.generation.test.ts) also has a regression where planned windows fail and observed windows pass. | Keep; share duplicate verification. |
| Full-hand output | Avoids repeated partial grabs while allowing surplus to drain after blockage. [Automation Science with one output swing in a row](../tests/game/builds/job-checks/variants.ts) (a job of the record) needs this search for a stable clock. The [Advanced Circuit 230 recording](../tests/game/builds/scaffold-recordings.game.test.ts) verified 16,192 items in each of two 12,672-tick repeats. | Keep. |
| Shifted swings | Moves a whole input/output round within machine inventory limits. The October 2026 removal trial finds uniquely better-ranked clocks for Flying Robot Frame, Chemical Science and a backed-up Utility variant. | Keep as a deferred search; removal worsens supported results. |
| Uneven output swings | Moves an output swing and observes new input windows. The October 2026 removal trial finds a uniquely better-ranked moving-supply Utility clock. Historical [belted Utility findings](../resources/config-samples/README.md) recorded 96 items in each of 107 periods, with five windows instead of seven at the same wakeup rate. | Keep as a deferred search; removal worsens a default fallback result. |
| Full-hand output, swings | The full-hand clock backs off its output swings from the plan's count until a clock holds, whether or not the primary clock holds. It used to start, where the primary clock did not hold, at the first lower count whose planned clock held; on the [row of nine automation science assemblers on their output line](../src/crafting/builds/whole-build.generation.test.ts) that gave the planned windows, and Coordinated Sources lost the full-hand windows it builds its clock from (2,852.2 wakeups a minute against 2,367.6 now, which holds in the game). No clock of the 86 record jobs moves, selected or listed. | Keep. |
| Shared windows | The windows of the grouped hands rule with the takers that open on the same tick sharing one, the longest any of them needs, so that they share one decider combinator ([stability](stability.md), item 10). Not made for the other output swing counts or fractional swings since 0.26.0 (on no sample or fixture was theirs selected). Listed beside the separate clock only where it holds from every start, passes the margin of a tick either way and gets back from every disturbance trial. [Military Science](../src/crafting/builds/shared-windows.generation.test.ts) selects it (4 deciders) where the separate windows have no recovery; the productivity module chain lists it at 6 deciders and 1,254.4 wakeups a minute against 12 and 575.6. | Keep; ranked as any other clock (stable first, then the fewest wakeups). |
| Metered takers | Where one machine hands an ingredient to two or more of the machines that make the target, only those takers are clocked: each opens in turn long enough to collect a full hand and start its swing when the source has the items and the target accepts them, and every other inserter is always enabled. A drill cannot also supply the same ingredient to the target. The source cannot also place that ingredient directly into an accepting destination. The enable window must close before a second pickup, leave time for the hand to return for the next opening and keep the source turns apart under the one-tick margin. On a recipe LCM of 1, it tries the requested output swing count or the counts from 1 to 12 on which each taker moves whole hands and whole crafts of its machine; a count whose enable windows fail the as-built check or the margin of a tick either way is refused, and the next count is tried. A fallback: made only where no clock made before it is stable, so it changes no selected clock of the 86 record jobs. On the [utility science build at 320 a second with 3 copies](../src/crafting/builds/metered-takers.generation.test.ts), whose two foundries each feed three assemblers and where no other clock holds, it holds on 324 ticks (6 output swings, 3 hands a taker), and Coordinated Sources, made from it, is selected. | Keep; no game recording yet. |
| Exact hands | For machines of unequal speed or productivity that make the item together. The planning run lets each output inserter move only its planned hands, and refills each of these machines from the insertion limit on, not only when it runs low. Three clocks use such a plan: Takt Batches, Time-Study Windows, and Time-Study Windows where the output inserters of all these machines open at the same interval. They are fallbacks for builds without a stable clock, because the same plan for every clock would cost some builds theirs. [Gear and cable builds](../src/crafting/builds/unequal-machine-speeds-exact-hands.generation.test.ts) have no other stable clock. | Keep; no game recording yet. |

The clock for belts with backpressure and the moving-belt clock are no longer made. The moving-belt fallback was removed in 0.25.0, and the ticks that were added to belt pickup windows as an option and the ranking of clocks against a belt choice in 0.29.0: a clock is made once for the build, each lane end of an input (a dead end or not) sets its supply condition, and no clock is ranked against a belt choice. In October 2026 (#275) the normal underground entrance, underground exit and front exit with backpressure refilled slower than a stack a tick: every clock planned for belts with backpressure missed there, in the game too, and the clock that held 176 a period in the game with exact recovery was the moving-belt fallback.

Removed in 0.26.0, because switching each off moved no recommended clock on any blast job or backed-up sample (the removal trial of October 2026, run over every sample and fixture as built and with backed-up belts) and saved 5,571 of 74,499 simulated builds: All results at once (a second clock of rare results; results in turn stays), the rounded form of a clock that has a subtick clock (the rounded form stays where there is none), and the shared windows of the other output swing counts and of fractional swings (the batched swings' shared clock stays).

Since 0.23.0 a fixed-swing clock with three more output swings in a row than planned is tried only where that count is a multiple of the planned one (the planned group of swings repeated), and one or two above are tried as before (#407: 196 of the tasks of 240 sample and fixture jobs are gone, none made a clock that holds). A cap at the swings the plan found, without multiples, would lose 4 clocks that are never selected and is not built. Where the plan backs off to a lower count, no fixed-swing clock with over three more output swings in a row than the count it holds at is tried either: on the 87 record jobs this keeps every selected clock and every part of a per-branch clock, and saves about a seventh of the simulated ticks; the two steel plate builds planned at 38 and holding at 3 simulate about a third of the ticks they did (15.7 million, from 50.9). Three is measured, not derived: it is the tightest cap that keeps every selection, and the only clocks above the held count that are selected or used as parts are 3 above it (6 swings over 3). It loses one stable clock that is never selected (iron bacteria at 6 swings over 2). The `planned-lean` and `derived-lean` strategies (batched swings and observed windows with an ingredient left out of the period) were removed (#410); the swing plan's "Exclude from LCM", which left an ingredient out by hand, was removed later too. Four selections moved to the next best clock (the electric furnace as it is and with backpressure, utility science with backpressure, and the blocked-output express stack 3 fixture), at the same wakeups except the fixture's, which went from 20 to 22.5 a minute. Before that, `planned` never changed a selection (about 35 lines) and `uneven-output` won in 2 jobs where the next-best clock costs 162 more wakeups a minute (about 160 lines); no strategy is removed before the survey of the 0.24.0 plan.

History supports treating these as scheduling methods, rather than assuming they were simulator workarounds:
`06f650ab` introduced shifted and uneven swings around machine limits; `aa1aec0f` introduced full-hand output;
`bc3027f4` added even hands to synchronize mirrored takers after an insertion-limit correction.

Before removing a strategy, compare all relevant fixtures with explicit searches enabled, including moving and
backed-up supply. Record any lost stable clock, recovery guarantee, throughput, wakeup improvement or window-count
advantage. Retain game-backed examples as regression controls. No strategy has been removed by this audit.

The trial transcripts and local benchmark tables behind this audit (#257) were not kept in the repository.

## Coordinated Sources

Coordinated Sources is the router that gives the inserters of each source the enable windows of another clock of the build
(`src/crafting/candidates/coordinated-sources.ts`). A source is a machine, belt or chest that inserters take from. The generator makes
it after the other clocks, on the period of the clock they recommend (and of a few others, below). Only the clock of one
copy, the clock for repeated groups and the clock of the output witness come after it. The generator composes it from the stable clocks of the build, the
ways of the grouped hands construction, and the listed clocks that hold on one copy but are not stable. Each of these is a part. A
part's windows are repeated where its period divides the shared one. A part whose period does not divide it gives no windows.

The generator takes the windows of a part in one of two ways:

- **The whole part.** The part's clock on the shared period has a long run that is counted: its own check where its period
  is the shared one, else the check of its windows repeated over the shared period. Then every source can take the part's windows.
- **One source at a time.** Where the part's clock fails that check, or its own long run was not counted, the generator tries each source
  alone. It takes the recommended clock and changes only the windows of the inserters of that source to the part's windows. If that clock
  holds to the long run (the check that counts the wakeups of every clock), that source can take the part's windows. The other sources
  cannot. A source whose windows a part before it gave already is not tried again.

This costs at most one more check up to the long run for each source of each part that fails as a whole. The generator then sets the
sources one at a time, from the output upstream, and keeps the setting with the smallest number of wakeups for the full clock.

The generator sets the sources from the recommended clock, and from each stable part whose wakeups a minute tie the recommended
clock's.

The generator then checks that clock with every copy: the lanes the copies share, then the disturbance trials on the copies. Where it
kept the recommended clock, it checks the recommended clock. These are the checks of the listing, made once for each clock. If the
clock holds with the copies, the generator keeps that clock. If it does not, the
generator sets the sources again from the same starts. This time, a setting must also hold with the copies. The generator does not take
a setting or keep the current setting otherwise. So the clock it makes never loses swings on a shared lane. A clock it makes is also checked as every other clock:
the clock-only check from every start, the long run, the margin of one tick, the lanes the copies share, and the disturbance trials on
one copy and on the copies.

Where it makes no clock, or makes a clock that is the same as a clock made before it, the result has an entry for Coordinated Sources in
`not_made`. Its reason is why no clock was made (for example "the local choice keeps the recommended clock") or "Made, and the same clock
as one made before it, which is listed." Then "Not taken:" names each part whose windows the generator did not take, with why: a period
that does not divide the shared one, an own clock whose long run was not counted, or a clock that does not hold on the shared
period (where it fails, and the items against those expected). For a part tried one source at a time, it names each source whose
windows did not hold, with what the recommended clock with only those windows did, and the sources whose windows were taken. Where no
clock holds, the `why_not_stable` message lists it with the other clocks not made ([stability](stability.md)).

The generator makes Coordinated Sources on two periods: that of the recommended clock, and that of the best-ranked stable
clock on another period no longer than the recommended clock's. A longer period is left out because the checks of a
composition grow with it. On each, it composes the clock
as above, around that period's clock in place of the recommended one. It lists one of the clocks made: the one the selection
ranks first, and of equals the one on the earlier period. On the lithium plate sample the recommended clock is on 4,320 ticks,
and the clock composed on 2,160 ticks, the period of the time-division windows, has half the wakeups of the one composed on
4,320 (3.335 a minute against 6.668). Where no period gives a
clock, the entry in `not_made` is that of the recommended clock's period.

Before Coordinated Sources runs, the generator shortens the enable windows of the best stable clock made so far (or checks it
over a longer run if it already has no wakeups). If that checked clock is in the top tier and has 0 wakeups, Coordinated Sources
is left out by the same rule as the other searches (`noSearchCanBeat` in `src/crafting/search/rank.ts`):
composition cannot have fewer wakeups or a better tier, though it could still tie at 0 wakeups and win on signals, recovery or a
later key, or add another clock to the list. Because no clock can have fewer than 0 wakeups, putting Coordinated Sources off for
this reason alone does not offer **Search deeper** on the page or suggest `overrides.search_for_fewer_wake_ups` in the log. Turning
on `overrides.search_for_fewer_wake_ups` (or running **Search deeper** when another deferred search offers it) still runs Coordinated
Sources and keeps the checked clock in the list so the recommendation never worsens. If the 0-wakeup clock fails its longer run,
Coordinated Sources runs as normal. If the clock does not reach 0 wakeups, its screened candidates are kept so a later tightening
or displaced step does not screen it again.

### After the enable windows are shortened

The generator selects a clock by its wakeups, and only then shortens the enable windows of that clock
([the check of the selected clock](stability.md#the-check-of-the-selected-clock)). The first number says little about the second. So,
when the selected clock is settled, the generator also shortens some of the other clocks. The next two sections say which, in the
order they run.

#### The clocks next to that of Coordinated Sources

The settings of Coordinated Sources are ranked by the wakeups before the shortening too. So the generator first shortens clocks next to the
one where the search for the settings ended (`src/crafting/alternatives/neighbour-clocks-task.ts`):

- **Two neighbours.** A neighbour has another setting for exactly one source. The generator takes the two with the fewest wakeups before
  the shortening among those that hold the long run. Of equals it takes the first in the order of the sources, then of their settings.
- **The clock where the search stopped**, only when another strategy has the selected clock and that clock has other windows.

Each must pass the checks that the search makes of a setting it takes. A clock that fails is not shortened, and no third neighbour takes
its place. The others first go through the same steps as the clock of the search, such as the windows of metered inputs
(`src/crafting/candidates/finished-composition.ts`). One of these clocks becomes the selected clock only if it is stable, has fewer wakeups than the selected clock, ranks before
it, and passes the same longer run. The generator tries the clock with the fewest wakeups first. Otherwise the selected clock stays as it
was. The new clock is in the list in the place of the clock of Coordinated Sources.

The generator first gives each version of a clock with shorter windows a short check, then the best versions the full check. When no
version has fewer wakeups than the selected clock in the short check, the generator leaves out the full check. It still makes the full
check in two cases, because the count can become lower: the wakeups are a mean over several starts, or two inserters have almost
the same enable windows and their merged clock screens with fewer wakeups (or more than one pair could merge).

This step does not run when the selected clock has no wakeups, when no source had another setting, or when the selected clock is that of
Coordinated Sources and its enable windows could not be shortened. It does not run in a search that leaves the enable windows as they are,
such as Improve and the setting for fewer wakeups (`overrides.search_for_fewer_wake_ups`).

#### The clock that Coordinated Sources replaced

After the neighbours step has settled the selected clock, when the clock of Coordinated Sources was the one to shorten, the generator
also shortens the clock that would be selected without it: the best stable clock made before it (`src/crafting/search/ordinary/displaced-clock.ts`).
That clock can have more wakeups before the shortening and fewer after it.

It becomes the selected clock only if it is stable, ranks strictly before the post-neighbours winner on the full ranking order (ties
keep the winner from before this step), and passes the same longer run. Running after the neighbours step guarantees the final clock
is never worse than without this step on any ranking key, ties included. Then the list has it with its shorter windows, and the clock
of Coordinated Sources stays in the list. Otherwise the list and the selected clock stay as they were.

This step does not run when the selected clock has no wakeups and no neighbour clock took the lead, or when a step after Coordinated Sources made it.

## Shipped and explored strategies

`STRATEGY_STATUS` in `src/crafting/alternatives/explore.ts` lists every strategy the alternatives can run, each as `shipped` or `explored`. A shipped
strategy runs in every generation and can make the selected clock. An explored strategy is a strategy that is not proven yet. It does not
run, and it never makes the selected clock. The option `explore_strategies` of the generator (an argument of the engine API; it is not in
the configuration, not in a share link and not on the site) makes the explored strategies run after the shipped ones. The result then has
`explored`: the clocks of the explored strategies, the best of them by the ranking that selects, and whether that clock beats the selected
one. Without the option the generator does what it does when every strategy is shipped, and the result has no `explored`.

All strategies are shipped now. To demote a strategy, change its value in `STRATEGY_STATUS` to `explored`. To promote it, change the value to
`shipped`. A shipped strategy runs with the others, and the searches after it can use its clocks. If its definition has `runs_last`, it runs
after all of them ([When it runs](#when-it-runs)). The strategies of the primary clock (Takt Batches, Round-Robin Polling, exhaust) are always shipped.

`blast.sh run --explore` runs the blast with the option. Each job file then holds `explored`: the shipped pick, the best explored clock, whether it wins, and the reason of
each explored strategy that made no clock.

## Backward Scheduling

### When it runs

Backward Scheduling (`backward_scheduling`) is a shipped strategy. It runs in every generation of an item, and its best clock can become
the selected clock. It is the last step of the generation: `runs_last` in its definition.

- It starts when all other clocks are made, the selected clock is tightened and that clock passed its longer check. Thus it changes none of
  the other clocks. Coordinated Sources does not use its clocks, and a clock from it does not stop a search.
- All its clocks go into the list. The ranking is the same for all clocks.
- If one of its clocks ranks first, that clock gets the same longer check. If the clock falls short there, the next clock in the list is
  selected. The generator does not tighten a clock of this strategy.
- It calculates the whole build. It does not run in the generation of one of several equal copies or of one repeated group. It also does not
  run in the exhaustive search.
- Its calculation has a limit in ticks. If another clock is stable, the limit is 200 million ticks
  (`TICK_LIMIT_BESIDE_STABLE_CLOCK` in `src/crafting/candidates/backward-scheduling.ts`). If none is stable, it is 1,500 million.
- If the strategy makes no clock, `not_made` has the reason. The site shows that reason below the list of clocks.

On the site, the other clocks are complete while this step runs, with their merged windows. **Cancel** keeps them, but if the results of a
complete run of the same build were shown before, it shows those again. If the user selects a clock during this step,
that clock stays open after the step and only the recommendation changes. **Search deeper** starts over and calculates every step again, including this one.

### What it does

An item transfer is one time that items go from one place to the next. An inserter makes a transfer with a swing, and the items of that
transfer are its hand. A mining drill drops its items, and a recycler puts its results into the next place. They have no hand and no
swing. The strategy plans the transfers of the inserters.

The strategy starts at the output. It plans in two ways, first with output inserters that share a source or a belt lane taking turns and
following the craft rhythm, and then without output turns, where they start together at an even pace and symmetric inserters settle together.
From each output transfer the strategy goes back to the input. It calculates when the inserters before it must start their transfers. In one
period, each inserter moves whole hands.

1. It finds the shortest period in whole ticks in which each inserter moves whole hands. The rest of this section calls it the
   whole-hand period.
2. For each way of planning, it finds start ticks for the transfers. It calculates them first. If these do not give enough good clocks, it also
   calculates the build without a clock. There, each inserter starts when its machine needs items. It then uses those start ticks.
3. It makes the enable windows for these transfers. At a belt, the window of a transfer is 2 ticks shorter than the swing. At other sources
   it is 6 ticks or 1 tick. Windows that touch or overlap become one, so one enable window can be for several transfers.
4. It calculates the build with these windows, tick by tick, before the simulator runs. Both ways share the tick limit and reuse the result
   when they reach the same windows. An accepted clock keeps the output from several start ticks. It also keeps it after stops of each supply
   and of the output. And it passes the check of the [transfer groups](stability.md#transfer-groups-in-backward-scheduling).
5. If the copies share a lane, it does the calculation again with all the copies for each way. If no clock of that way holds without a wasted
   look, it also tries clocks at the pace of the lanes: the transfers from a full lane come evenly. If still no clock holds, it tries longer
   windows at the belts.
6. Each way gives up to six clocks, the best first, and each distinct clock is offered once (first the clocks with output turns, then any
   further clocks without output turns, up to twelve in all). A way offers clocks only if at least one of its clocks is accepted. If neither
   way accepts a clock, the strategy gives the reason and no clock. Planning both ways can make Generate take longer on builds where both
   ways find clocks.

The other clocks can include some that the strategy did not accept. The simulator tries these too.

A look is wasted when an enabled inserter finds no hand. The strategy also moves each group of equal windows by one tick, earlier and
later. If a clock that holds with these moves is found, it comes first. The other clocks can be without this margin.

If the setpoint is an item to destroy, the first three clocks of each way also get a version with room for results that come by chance. These
versions come first in their way, up to six clocks per way before duplicates are removed.

The strategy does not plan the fuel. As in every other clock, the fuel inserters follow the measured burn ([burner fuel](burner-fuel.md)).

A mining drill that fills a machine receives evenly spaced enable windows sized from the machine's direct-insert stop and the drill's rate: at least
two ticks, and one tick beyond the mining ticks when delivering from an empty hold. If the clock is not stable with those windows (including
start dependence, shared-lane copy checks, or a thrown error during an attempt), the strategy tries them a tick longer and then leaves the drill
always enabled without a decider. A drill that fills a container receives the same
windows as in every other clock ([drills](drills.md)). A drill set to Always on stays enabled without a decider; a drill set to Clocked keeps
its windows unless they cover the whole period.

This calculation proves nothing about the game. Only the simulator decides whether a clock is stable, and it can refuse a clock that the
calculation accepted.

### Spare enable windows

The enable windows of a whole-hand period are for the planned transfers and for no more. So a missed transfer does not come back. A spare
enable window is one more enable window, in the middle of a wait. The inserter finds a hand there only if it missed a transfer before.
The strategy adds these windows only if the clock without them does not hold or has wasted looks.

- **One in 8 periods.** Each inserter gets one such window in 8 whole-hand periods. The clock then repeats after 8 of them. The window is in
  the longest wait that starts in the last of them. This wait can continue into the first period of the next repeat, and the window can
  be there. The strategy tries this only if 8 of them are not longer than 9,000 ticks.
- **One in each period.** The clock repeats after one whole-hand period.
- **One in 32 periods.** If the best clock has one in 8 periods and has wakeups, the strategy also tries one in 32. The 32 periods must
  not be longer than 9,000 ticks, and a planning run of that length must be possible. This clock comes first only if it passes the same
  checks and holds with its windows moved by one tick. It must also cost less by the strategy's own count of wakeups and signals.
- **After every transfer.** This is for a whole-hand period longer than 2,400 ticks. The strategy tries it if no clock without these windows
  holds and has recovery. Only the inserters that can miss a transfer get these windows.

Fewer of these windows can give fewer wakeups. But a missed transfer comes back later.

An inserter gets no such window in these cases:

- Each of its waits is at most two swings long.
- It takes the output from a container.
- It fills a container that gets more than one item.
- The configuration gives it its own windows.

Clocks at the pace of the lanes have other rules. They have a period of at most 9,000 ticks, and only the inserters of the output can get
spare enable windows. The strategy tries these clocks without such windows, with one after some of the output transfers, and with one after
all of them. A wait of at most two swings gets none, and an inserter with its own windows gets none.

### Periods with a part of a tick

The whole-hand period has p ticks. Its exact value can be p/q ticks: the same pattern then repeats q times in p ticks. The strategy
gives the clock the period p/q, as a subtick clock, only if all of these are true:

- p is 36,000 or more, and p/q is less than 36,000. In its usual check, the simulator counts no wakeups for a period of 36,000 ticks or more.
- A subtick clock can have this period: q is at most 1,000, and p x q is less than 2^31.
- The clock repeats after one whole-hand period, and a planning run on p/q ticks is possible.
- Each enable window opens once in each of the q parts. The signal is then the same on each tick.
- The setpoint is not an item to destroy, and no inserter has its own windows.

In all other cases the period has whole ticks.

### Constants

These values are chosen, not derived. The code marks each of them with "Chosen".

| Value | Constant | What it sets |
| --- | --- | --- |
| 6 clocks | `MAX_CLOCKS` | The most clocks that each way of planning gives |
| 6 and 1 ticks | `WINDOW_LENGTHS` | The enable windows at sources that are not belts |
| 8 periods | `SPARE_PERIODS` | The periods with one spare enable window |
| 32 periods | `RARE_SPARE_PERIODS` | The same for the clock that is tried in front |
| 9,000 ticks | `LONGEST_SPARE_CYCLE` | The longest period of a clock with one spare enable window in 8 or 32 periods |
| 2,400 ticks | `LONG_PERIOD` | The whole-hand period above which each transfer can get one, for clocks that are not at the pace of the lanes |
| 1,800 ticks | `MAX_STOP_TICKS` | The most ticks for a build to fill or to become empty in a stop. A stop is one whole-hand period longer |
| 1,500 million ticks | `DEFAULT_TICK_LIMIT` | The calculated ticks of one build, over all its clocks, after which no new calculation starts |
| 200 million ticks | `TICK_LIMIT_BESIDE_STABLE_CLOCK` | The same if another strategy has a stable clock |

The last calculation can go above the limit. At the limit, the strategy gives only the clocks that it accepted until
then. If there are none, it gives the reason `walk_limit`.

### What it does not clock

- **A fluid setpoint.** The strategy makes no clock. Its own calculation has no fluids: it does not see a fluid that comes or goes too slowly.
- **Recyclers and some drills.** Recyclers get no enable windows. A drill with its own condition into a machine is skipped by this strategy's
  drill window planning (the native simulator does not currently accept a `CONDITIONAL` drill's `rule_set`, so such a build fails earlier before
  window planning runs). A drill whose enable windows would cover the whole period, or whose clock is not stable with them (nor with them a tick
  longer, including start dependence, shared-lane copy checks, or a thrown error during an attempt), stays always enabled without a decider, and
  the clock's text says why.
- **Inserters with an override.** An inserter that is set to Always on stays enabled. One with its own windows keeps them, if its period divides the
  whole-hand period. If it does not, or if the inserter has a condition, the strategy makes no clock.
- **A forced number of swings in a row.** The strategy plans one output swing at a time. If Force Output Swings is set to more than 1, it makes no clock.
  It chooses the input swings in a row itself. If Force Input Swings is set, it makes no clock.
- **A build with no possible planning run** on the whole-hand period or on 2, 3, 4, 5, 6 or 8 of them.
