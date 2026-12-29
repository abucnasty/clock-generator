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
it after the other clocks, on the period of the clock they recommend (and of a few others, below). Only the clock for
repeated groups and the clock of the output witness come after it. The generator composes it from the stable clocks of the build, the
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

### After the enable windows are shortened

The settings are ranked by the wakeups of a clock before its enable windows are shortened, and only the selected clock is shortened
([the check of the selected clock](stability.md#the-check-of-the-selected-clock)). The first number says little about the second. So,
when the selected clock is settled, the generator also shortens clocks next to the one where the search for the settings ended
(`src/crafting/alternatives/neighbour-clocks-task.ts`):

- **Two neighbours.** A neighbour has another setting for exactly one source. The generator takes the two with the fewest wakeups before
  the shortening among those that hold the long run. Of equals it takes the first in the order of the sources, then of their settings.
- **The clock where the search stopped**, only when another strategy has the selected clock and that clock has other windows.

Each must pass the checks that the search makes of a setting it takes. A clock that fails is not shortened, and no third neighbour takes
its place. The others first go through the same steps as the clock of the search, such as the windows of metered inputs
(`src/crafting/candidates/finished-composition.ts`). One of these clocks becomes the selected clock only if it is stable, has fewer wakeups than the selected clock, ranks before
it, and passes the same longer run. The generator tries the clock with the fewest wakeups first. Otherwise the selected clock stays as it
was. The new clock is in the list in the place of the clock of Coordinated Sources.

The same step can also shorten one clock on twice the period (`src/crafting/alternatives/doubled-period.ts`). This clock exists only
where inserters bring different items into one container. The generator shortens it when it is stable and had exactly as many wakeups
as the selected clock before that one was shortened. No other clock that ties is shortened, because that would take time in every
build. The shortened clock is planned and checked on twice the period, and it becomes the selected clock under the same conditions as a
neighbour. It is then in the list in the place of its longer version. When clocks of Coordinated Sources are tried too, the clock with
the fewest wakeups that passes everything is taken. A clock on twice the period that is selected without this step keeps its enable
windows as they are.

The generator first gives each version of a clock with shorter windows a short check, then the best versions the full check. When no
version has fewer wakeups than the selected clock in the short check, the generator leaves out the full check. It always makes the full
check in two cases, because the count can still become lower: the wakeups are a mean over several starts, or two inserters have almost
the same enable windows and could share one decider.

This step does not run when the selected clock has no wakeups, when no source had another setting, or when the selected clock is that of
Coordinated Sources and its enable windows could not be shortened. It does not run in a search that leaves the enable windows as they are,
such as Improve and the setting for fewer wakeups (`overrides.search_for_fewer_wake_ups`).

## Shipped and explored strategies

`STRATEGY_STATUS` in `src/crafting/alternatives/explore.ts` lists every strategy the alternatives can run, each as `shipped` or `explored`. A shipped
strategy runs in every generation and can make the selected clock. An explored strategy is a strategy that is not proven yet. It does not
run, and it never makes the selected clock. The option `explore_strategies` of the generator (an argument of the engine API; it is not in
the configuration, not in a share link and not on the site) makes the explored strategies run after the shipped ones. The result then has
`explored`: the clocks of the explored strategies, the best of them by the ranking that selects, and whether that clock beats the selected
one. Without the option the generator does what it does when every strategy is shipped, and the result has no `explored`.

Backward Scheduling (`backward_scheduling`) is explored. It calculates its clocks from the output back to the input, and checks them with a walk
through the build before the simulator runs. It makes up to six clocks, or gives the reason why it makes none. The reason is in
`explored.not_made`: the id, the code of the reason and its sentence. A clock that this calculation accepted and that the simulator does not find stable
is there too: only the simulator decides whether a clock is stable.

To promote a strategy, change its value in `STRATEGY_STATUS` to `shipped`. To demote it, change the value to `explored`. Nothing else
changes. The strategies of the primary clock (Takt Batches, Round-Robin Polling, exhaust) are always shipped.

`blast.sh run --explore` runs the blast with the option. Each job file then holds `explored`: the shipped pick, the best explored clock, whether it wins, and the reason of
each explored strategy that made no clock.
