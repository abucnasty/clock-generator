---
$schema: urn:oasis:names:tc:dita:xsd:concept.xsd
id: ranking-model
---

# Clock ranking model

The clock generator uses versioned optimization models to order clocks for a build.
Axiom 1.0 (`axiom-1-0`) is the default model.
It also drives the search planner, every early cut, and generation logs.
Prism 1.0 (`prism-1-0`) is an experimental model that only orders a finished list of clocks.
The search planner never uses Prism 1.0.

The model that led the search and the model that orders the displayed list are separate facts.
Generation logs and records continue to name `axiom-1-0`.
When a caller or user views the list under Prism 1.0, the displayed order names `prism-1-0`.

The single typed source for both published model identities is
[`clock-generator/src/crafting/search/models/ordinary.ts`](../../clock-generator/src/crafting/search/models/ordinary.ts):
- `RANKING_MODEL`: `name` `"Axiom 1.0"`, `short_name` `"axiom-1-0"`, `version` `"1.0.0"` (default).
- `PRISM_RANKING_MODEL`: `name` `"Prism 1.0"`, `short_name` `"prism-1-0"`, `version` `"1.0.0"` (experimental).

`RANKING_MODELS` lists both identities with Axiom first.
`isKnownRankingModel` accepts both short names, and `rankingModelOf` returns the matching identity.
The finished-list sorter `rankFinishedList` lives in
[`clock-generator/src/crafting/search/models/prism.ts`](../../clock-generator/src/crafting/search/models/prism.ts).
Only the engine ranking API is on `master`.
The results page does not yet expose a model selector.

## Published model: Axiom 1.0 (`axiom-1-0`)

`axiom-1-0` compares two clocks strictly one key at a time, in the exact order of
`compareListed`, `compareRank`, and `ordinaryModel`
([`ordinary.ts`](../../clock-generator/src/crafting/search/models/ordinary.ts),
[`rank.ts`](../../clock-generator/src/crafting/search/rank.ts),
[`eligibility.ts`](../../clock-generator/src/crafting/search/verification/eligibility.ts), and
[`output-swing-pass.ts`](../../clock-generator/src/crafting/generate/output-swing-pass.ts)).
The first key that differs decides the pair.
Every numeric key is compared with `<` and `>`, never subtracted, so two `Infinity` values tie.

### Full comparison order

| Step | Key (`reason`) | Code | Units | Preferred direction | Uncounted or absent value |
| --- | --- | --- | --- | --- | --- |
| 1 | Preferred output wait (`preferredWait`) | `compareListed` (`preference`) | Flag (`0` or `1`) | `0` before `1` | `1` when no preference applies (all clocks tie) |
| 2 | Tier (`tier`) | `tierKey` | Integer (`0` to `4`) | Lower tier first | Always defined |
| 3 | Enable windows first (`windowsFirst`) | `windowsFirstKey` | Flag (`0` or `1`) | `0` before `1` (Tier 4 only) | Absent `no_enable_windows` reads as `0` |
| 4 | Distance from setpoint (`distance`) | `distanceFromSetpointKey` | Thousandths of an item or fluid per second (`0.001 /s`) | Smaller distance first | `0` when `meets_target_rate` is true |
| 5 | Holds expected output (`holds`) | `holdsOutputKey` | Flag (`0` or `1`) | `0` before `1` | Always defined |
| 6 | Wakeups per minute (`wakes`) | `costKey` | Thousandths of a wakeup per minute (`0.001 /min`) | Fewer first | `null` maps to `Infinity` (after any finite count; two `null` values tie) |
| 7 | Signals per minute (`signals`) | `signalsKey` | Thousandths of a signal per minute (`0.001 /min`) | Fewer first | `null` or absent maps to `Infinity` (after any finite count; both tie) |
| 8 | Recovery time (`recovery`) | `recoveryKey` | Ticks | Fewer ticks first | `null` or absent maps to `Infinity` (after any finite count; both tie) |
| 9 | Legacy recovery periods (`legacyRecovery`) | `legacyRecoveryKey` | Periods | Fewer periods first | Used only when `recovery_ticks` is absent; otherwise `Infinity` |
| 10 | Period length (`period`) | `periodKey` | Ticks | Shorter period first | Absent maps to `Infinity` (after any finite period; two absent values tie) |
| 11 | Enable window count (`windows`) | `windowsKey` | Count of enable windows | Fewer first | Always defined |
| 12 | Listing order (`listing`) | `compareListed` (`index`) | Zero-based list position | Earlier position first | Equal index returns `tie` (`0`) |

### Details of each step

1. **Preferred output wait (`preferredWait`).**
   When a search runs an output wait pass (`OutputSwingPass`), `qualifiesAtOutputWait` marks a clock preferred (`0`) if its verdict is not `unstable` and its numeric `judged_output_wait` is at most the pass wait.
   All other clocks get `1`.
   Before `compareRank` runs during that pass, `outputSwingRanking` also clears `meets_target_rate` and `stable_above_target` to `false` on any clock that does not qualify at that wait.
   Without an output wait pass, every clock receives `1` and ties on this step.

2. **Tier (`tierKey`, from `eligibilityOf`).**
   A clock holds for eligibility (`counts_as_holding`) when `verdict === "stable"`, or when the build has a deadlock risk and `verdict !== "unstable"` (because disturbance trials cannot detect that deadlock).
   A clock meets the setpoint (`meets_target_rate`) when `counts_as_holding` is true and either:
   - `|rate_off_target| <= 1e-6` per second (`TARGET_RATE_TOLERANCE`), or
   - it is a rounded whole-tick clock tried on its rounded period (`rounded.tried_on_its_window_cycle`), runs faster than the setpoint (`rate_off_target > 0`), stays within machine capacity (`rounded.within_machines`), and satisfies `rate_off_target / setpoint <= 0.001 + 1e-12` (`ROUNDED_CLOCK_MAX_FAST`, at most 0.1% fast).

   `recovery_untried` is true only when the clock meets the setpoint, the build has no deadlock risk, and disturbance trials could not run (`holds && disturbance_trial === null && disturbance_trial_not_tried !== undefined`).
   On a build with a deadlock risk, `eligibilityOf` always sets `recovery_untried` to `false`, even when disturbance trials could not run, so both exact and allowed rounded clocks stay in Tier 0 or Tier 1 rather than dropping to Tier 2.

   The five tiers are:
   - **Tier 0:** meets the setpoint within `1e-6` per second (`runs_fast === undefined`), with recovery tried or on a deadlock-risk build (`!recovery_untried`).
   - **Tier 1:** meets the setpoint as an allowed rounded clock (`runs_fast !== undefined`), with recovery tried or on a deadlock-risk build (`!recovery_untried`).
   - **Tier 2:** meets the setpoint (exact or allowed rounded) on a build without a deadlock risk, when recovery could not be tried (`recovery_untried === true`). `recovery_untried` is checked before `runs_fast`, so on a build without a deadlock risk a rounded clock whose recovery could not be tried is in Tier 2.
   - **Tier 3:** does not meet the setpoint, is not a rounded clock, satisfies `counts_as_holding` and `rate_off_target > 1e-6` per second, and either has a deadlock risk or had recovery tried (`stable_above_target === true`).
   - **Tier 4:** all remaining clocks.

3. **Enable windows first (`windowsFirstKey`).**
   In Tier 4 only, a clock with `no_enable_windows === true` receives `1` and ranks after every Tier 4 clock with enable windows (`0`).
   In Tiers 0 through 3, every clock receives `0`.
   Only the diagnostic helper `nearerWithoutWindows` calls `compareRank` with `windows_first = false` to inspect whether a Tier 4 clock won only because a nearer clock had no enable windows.

4. **Distance from setpoint (`distanceFromSetpointKey`).**
   Clocks with `meets_target_rate === true` receive `0`.
   All other clocks receive `Math.round(Math.abs(rate_off_target) * 1000)`.
   Above and below the setpoint are symmetric.
   Values that round to the same thousandth tie.

5. **Holds expected output (`holdsOutputKey`).**
   Clocks with `meets_target_rate === true` or `holds_expected_output === true` (`verdict !== "unstable"`) receive `0`.
   Clocks that neither meet the setpoint nor hold expected output receive `1`.

6. **Wakeups per minute (`costKey`).**
   `Math.round(wake_ups_per_minute * 1000)` for one copy of the build, or `Infinity` when `wake_ups_per_minute` is `null`.
   Differences smaller than half a thousandth that round to the same integer tie.

7. **Signals per minute (`signalsKey`).**
   `Math.round(signals_per_minute * 1000)` for one copy of the build, or `Infinity` when `signals_per_minute` is `null` or absent.

8. **Recovery time (`recoveryKey`).**
   `recovery_ticks` (maximum elapsed ticks to recover across disturbance trials), or `Infinity` when `null` or absent.

9. **Legacy recovery periods (`legacyRecoveryKey`).**
   When `recovery_ticks` is strictly `undefined`, compares `recovery_window_cycles` (or `Infinity` if `null` or absent).
   When `recovery_ticks` is present (including `null`), returns `Infinity`, so a clock with an explicit `null` recovery time does not fall back to a period count.

10. **Period length (`periodKey`).**
    `window_cycle_ticks` (the rounded period if tried on its rounded period, otherwise the simulated period), or `Infinity` when absent.

11. **Enable window count (`windowsKey`).**
    `window_count`, computed by `rankingWindowCount` (`inserter_window_count` without optional loop-inserter enable windows, so loop windows never count against a clock).

12. **Listing order (`compareListed`).**
    When all keys above tie, the clock with the smaller zero-based listing index comes first.
    After the first sort in `sortedListing`, verified window-merge replacements are kept only when they do not displace the tightened winner, and the list is then sorted again with `compareListed`.

### Assumptions of Axiom 1.0 (`axiom-1-0`)

- **No weights:** keys are strictly lexicographic and are never weighted or summed.
- **Inserter wakeups only:** wakeups count inserter alarms for one copy of the build, not mining drills, recyclers, or other entities.
- **Wakeups before signals:** any difference in rounded wakeups per minute outweighs any number of signals per minute.
- **No game update time claim:** the model ranks simulator counts and makes no claim about Factorio game update time.

## Experimental model: Prism 1.0 (`prism-1-0`)

`prism-1-0` is an experimental optimization model that orders a finished list of clocks by estimated update cost.
Its frozen prices, unpriced items, estimator, and sorter live in
[`prism.ts`](../../clock-generator/src/crafting/search/models/prism.ts).
Its counter collector lives in
[`prism-counts.ts`](../../clock-generator/src/crafting/alternatives/prism-counts.ts).
It never changes search, early cuts, clock identity, or the default order.

### Comparison order and ties

Steps 1 through 5 stay identical to Axiom 1.0 (shared through `compareListedGroup` in
[`ordinary.ts`](../../clock-generator/src/crafting/search/models/ordinary.ts)):

1. Preferred output wait (`preferredWait`)
2. Tier (`tier`)
3. Enable windows first (`windowsFirst`, Tier 4 only)
4. Distance from setpoint (`distance`)
5. Holds expected output (`holds`)

A cheaper estimate never lets a clock jump ahead of a clock in a better group.
Inside the same group, `prism-1-0` then applies these rules:

1. **Estimated cost (`ns/tick`):** lowest exact rational estimate first, with no dead band.
   Counts and estimate parts store reduced exact fractions as JSON-safe `[numerator, denominator]` string tuples
   ([`exact-rational.ts`](../../clock-generator/src/common/exact-rational.ts)).
   Copies and JSON round-trips preserve exact comparisons with no floating-point rounding drift.
2. **Missing estimates:** a clock without an estimate stays in its group after every clock with an estimate.
   A missing count is never treated as zero.
3. **Tie rule:** equal exact estimates follow Axiom 1.0 steps 6 through 12.
   Two clocks without an estimate also follow those steps.

### Units, formula, and multiple starts

The estimate is in **nanoseconds per tick (`ns/tick`)** for **one copy** of the build with its own blueprint.
Factorio runs at 60 ticks per second (3,600 ticks per minute).
Each rate count per minute is divided by `3,600` to convert it to events per tick.
Hardware counts are already per tick and multiply their price directly.

```text
estimate (ns/tick) =
  sum of (count_per_minute * price_ns / 3600)   for per-minute parts
+ sum of (count * price_ns)                     for per-tick hardware parts
```

Where Axiom 1.0 ranks by the mean across multiple starts, Prism 1.0 takes the mean of all its counts across those same starts.
In `prismCountsOf` ([`prism-counts.ts`](../../clock-generator/src/crafting/alternatives/prism-counts.ts)) and
`estimatePrismClock` ([`prism.ts`](../../clock-generator/src/crafting/search/models/prism.ts)), the clock receives no estimate (`null`) when:

- the build has feed gates,
- counters, source machines, or part-hand wait counts are missing,
- the blueprint has no tagged main counter,
- any required count is negative or non-finite, or
- a rounded clock was not tried on its exported period (`tried_on_its_window_cycle === false`).

### Frozen prices (`1.0.0`)

Prices in `prism-1-0` (`1.0.0`) are frozen.
Any price change requires a new minor version.

| Part | Units | Frozen price (ns) | Other reading (ns) | Status | What it covers and conditions |
| --- | --- | ---: | ---: | --- | --- |
| Input wakeup (inserter filling a machine) | per minute (/ 3,600) | 85 | — | Reference | Inserter plus machine entity time, not whole update. Reference from a 77 to 95 ns measured span (not a confidence interval). Confirmed near the original save size; rises with larger saves. |
| Output wakeup, assembling machine 3 | per minute (/ 3,600) | 308 | — | Measured | Inserter plus machine entity time. Measured on 37,120 outputs that took items on assembling machine 3. Prism applies this price to every counted output wakeup from that machine source, including ghost wakeups. |
| Output wakeup, other assembling machine | per minute (/ 3,600) | 308 | — | Borrowed | Borrows the assembling machine 3 price. Marked as borrowed. Applied to every counted output wakeup from that machine source, including ghost wakeups. |
| Output wakeup, foundry | per minute (/ 3,600) | 296 | — | Measured | Inserter plus machine entity time. Measured on 38,400 outputs that took items on foundry. Applied to every counted output wakeup from that machine source, including ghost wakeups. |
| Output wakeup, electromagnetic plant | per minute (/ 3,600) | 241 | — | Measured | Inserter plus machine entity time. Measured on 38,400 outputs that took items on electromagnetic plant. Applied to every counted output wakeup from that machine source, including ghost wakeups. |
| Output wakeup, any other machine | per minute (/ 3,600) | 308 | 140 | Borrowed | Borrows 308 ns so unmeasured machines are not treated as free. Marked as borrowed. Applied to every counted output wakeup from that machine source, including ghost wakeups. The 140 ns reading is derived (inferred from one cryogenic-plant battery group, about 139 ns). |
| Extra pickup at a machine or chest | per minute (/ 3,600) | 68 | 155 | Derived | Counts grabs beyond the first in a completed swing (not at a belt pickup). Residual: 376 ns whole-update wakeup with extra pickup minus 308 ns entity-time wakeup (mixes boundaries). The 155 ns reading comes from a two-term fit (335 + 155 ns; 394 + 117 ns also fits). Assumes the price holds away from assembling machine 3. |
| Switch of an inserter (opening or closing) | per minute (/ 3,600) | 19.7 | — | Measured | Control behaviour time only (whole-update attribution roughly 15 to 25 ns). Counts real switches made by the inserter in the run, not changes of a shared signal. One wraparound enable window opens and closes once. |
| Switch-on that finds the inserter at rest | per minute (/ 3,600) | 108.4 | — | Measured | Whole-update difference (two measured components: 73.0 ns inserter and 34.5 ns control) for openings at rest versus returning (boundary at third tick after drop). Added once on top of the switch price. |
| Wired inserter | per tick | 3.2 | 5.9 | Measured | Control behaviour time (input 3.2 ns, output 3.3 ns; 21,888 inputs, 10,944 outputs). Whole-update reading 5.9 ns (input) includes drivers and an unexplained machine difference (output whole update was 4.5 ns). Measured for a shared clock; one clock per copy costs more. |
| Decider of enable windows (and other arithmetic or decider combinators) | per tick | 8.4 | 31 | Solved jointly (contested) | 8.4 ns solved jointly from a combinator fan-out family (36,000 fixed deciders, reader). The 31 ns reading is a historical reference, not one isolated measurement. Sources disagree by about 3x for an unexplained reason. Constant combinators cost 0 ns. |
| Counter of the clock | per tick | 10.8 | 31 | Solved jointly (contested) | 10.8 ns solved jointly from a combinator fan-out family (36,000 fixed deciders, counter). The 31 ns reading is a historical reference, not one isolated measurement. Sources disagree by about 3x for an unexplained reason. Constant combinators cost 0 ns. |

#### Counting defaults

- **Machine wakeups and ghost wakeups:** an alarm is the notification a machine sends.
  A wakeup is one time an alarm reaches an inserter in sleep.
  Prism 1.0 prices every counted machine wakeup without a pickup filter, including ghost wakeups (where an alarm reaches a switched-off inserter that takes nothing).
  The sink or source decides the price:
  - Every counted **input wakeup at a machine sink** uses `85 ns`.
    For example, `720` ghost input wakeups per minute at a machine sink add `17.0 ns/tick` (`720 * 85 / 3600`).
  - Every counted **output wakeup at a machine source** uses the machine's output price (`308 ns`, `296 ns`, or `241 ns`).
    Those prices were measured on wakeups that took items, but Prism 1.0 applies them to every counted output wakeup at that machine source.
    For example, `720` ghost output wakeups per minute at an assembling machine 3 source add `61.6 ns/tick` (`720 * 308 / 3600`).
- **Real switches:** count each transition between disabled and enabled that the inserter actually made in the counted run.
  Do not count signal changes on a shared wire that did not switch the inserter.
- **Primary blueprint choice:** for a subtick clock listing, `prismCountsOf` reads `result.blueprint`.
  For other listings, it calls `primaryExportBlueprint`
  ([`blueprint-export.ts`](../../clock-generator/src/crafting/installation/blueprint-export.ts)),
  which picks `result.modulo_blueprint` when present and otherwise `result.blueprint`.
  That matches the first blueprint (`blueprints[0]`) inside a blueprint book (`primaryBlueprintInExport`).
- **Wired inserters:** count each inserter connected to that blueprint of the clock.
- **Counters and other combinators:** the tagged main counter counts as a counter (`10.8 ns/tick`, other reading `31 ns/tick`).
  A non-window decider combinator with self-feedback also counts as a counter, such as a separate fuel clock.
  Self-feedback means a wire from its own input to its own output on the same color (red `1` to `3`, or green `2` to `4`).
  Every remaining arithmetic or decider combinator uses the decider price (`8.4 ns/tick`, other reading `31 ns/tick`).
  Constant combinators cost `0 ns/tick`.
- **Unmeasured machines:** other assembling machines borrow `308 ns` with no second reading.
  Any other unmeasured machine (chemical plant, furnace, or cryogenic plant) borrows `308 ns` with a second reading of `140 ns`.
  Both cases are marked as borrowed.
  The assembling-machine estimate part sets `borrowed: true` when any non-`assembling-machine-3` assembling machine has nonzero output wakeups.
- **Avoid double counting:**
  - Do not add the 379 ns extra-pickup slope to the 308 ns output wakeup. That slope already includes the wakeup.
  - Do not add whole-window bundle figures (such as 146.9 ns per switch-on) to the separate switch prices.
    Use only 19.7 ns per switch and 108.4 ns per switch-on at rest.
  - Do not add the 73.0 ns inserter or 34.5 ns control components to the 108.4 ns switch-on-at-rest price.

### Evidence categories

| Category | Meaning | Entries in Prism 1.0 |
| --- | --- | --- |
| **Measured** | Directly divided from a Factorio 2.1.21 game contrast by its event or entity count. | Output wakeups: assembling machine 3 (308 ns), foundry (296 ns), electromagnetic plant (241 ns). Inserter switch (19.7 ns). Switch-on at rest (108.4 ns). Wired inserter (3.2 and 5.9 ns). |
| **Reference** | Selected from a measured span of contrasts (not a confidence interval). | Input wakeup (85 ns, from a 77 to 95 ns span). |
| **Solved jointly** | Coefficients solved together across one experiment family, not isolated contrasts. | Decider (8.4 ns) and counter (10.8 ns), from the 36,000-decider fan-out family. |
| **Historical reference** | Kept from earlier combinator references; not one isolated measurement. | Decider and counter second reading (31 ns). |
| **Derived** | Calculated by subtraction, regression fit, or inference rather than an isolated contrast. | Extra pickup residual (68 ns) and two-term fit (155 ns). Other-machine second reading (140 ns, inferred from one cryogenic-plant battery group). |
| **Borrowed** | Reuses a price measured on a different machine type so the term is not treated as free. | Output wakeup for other assembling machines (308 ns) and for any other unmeasured machine (308 ns, compared with 140 ns). |
| **Unknown (unpriced)** | Has no usable measured price for the comparison. Named separately and never treated as zero cost. | Unpriced costs and comparison list below. |

### Unpriced costs and comparison list

Prism 1.0 never adds unpriced items to the `ns/tick` sum and never treats them as free.
Differences in these seven items (`PRISM_1_0_UNPRICED_ITEMS` in
[`prism.ts`](../../clock-generator/src/crafting/search/models/prism.ts))
trigger uncertainty in the separate unpriced comparison:

- **Clocked mining drills (`clocked_drills`, count):** count of clocked mining drills.
- **Drill openings (`drill_openings`, per minute):** drill enable openings per minute.
  No timed contrast prices running ticks, wired ticks, or switching for mining drills.
- **Waits with items in hand (`part_hand_wait_ticks`, per minute):** enabled ticks per minute that an inserter waits at its source while holding items in its hand.
  Counted separately from partial swings.
- **Wakeups at a container (`container_wake_ups`, per minute):** wakeups per minute at a chest, car, tank, cargo wagon, or other container.
  No machine wakeup price applies to containers.
- **Pickups from a belt (`belt_pickups`, per minute):** pickups per minute taken from a belt.
  Belt pickups are not extra machine or chest grabs.
- **Belt wakeups (`belt_wake_ups`, per minute):** wakeups per minute delivered by a belt.
  Counted separately from belt waits.
  Axiom 1.0 includes belt wakeups in its wakeup total, but Prism 1.0 leaves them unpriced.
- **Belt waits (`belt_wait_ticks`, per minute):** enabled ticks per minute that an inserter waits at a belt source or sink.
  Counted separately from belt wakeups.
  A dense moving belt with unwanted items was measured at 135.8 ns/tick.
  Empty and stationary belts were at most 0.21 ns/tick.
  Sparse, mixed, and productive belts have no price, so Prism 1.0 leaves all belt waits unpriced.

**Distinction from partial swings:** partial swings (swings per minute that leave with fewer items than a full hand) are counted separately from waits with items in hand.
Partial swings are not in `PRISM_1_0_UNPRICED_ITEMS` and are not a separate trigger in the unpriced comparison rule.

### Uncertainty rules

A first-ranked clock `W` in a group is marked **uncertain** (`uncertain: true`) when either cause is true:

1. **Price uncertainty (`price_uncertain`):** another estimated clock in the same group can beat or tie-break `W` under some combination of the two readings.
2. **Unpriced differences (`unpriced_differences`):** `W` differs from the comparison clock on at least one of the seven unpriced items.

The engine reports both causes separately so a reader can tell whether the doubt comes from disputed prices, unpriced work, or both.

#### All price combinations (worst-case bounds)

Five parameters (`PrismDisputedPartId` in
[`prism.ts`](../../clock-generator/src/crafting/search/models/prism.ts)) have two readings:

1. `output_wake_ups_other_machine`: Output wakeup, any other machine (`308` or `140` ns)
2. `extra_pickups`: Extra pickup at a machine or chest (`68` or `155` ns)
3. `wired_inserters`: Wired inserter (`3.2` or `5.9` ns/tick)
4. `deciders`: Decider or other combinator (`8.4` or `31` ns/tick)
5. `counters`: Counter of the clock (`10.8` or `31` ns/tick)

Prism 1.0 compares `W` against every estimated rival `R` in its group (steps 1 through 5).
It tests all `2^5 = 32` combinations of the two readings for each parameter, using exact rational arithmetic.
Because the estimate is a linear sum, the worst case does not need a loop over all 32 combinations.
For each disputed parameter `p` with frozen price `base_p`, second reading `other_p`, and per-tick count difference `delta_p = count_p(W) - count_p(R)`:

- If `delta_p * (other_p - base_p) > 0`, choose `other_p` (it raises `W - R`).
- Otherwise, choose `base_p`.

Let `total_shift` be the sum of those positive shifts, and let `lead = estimate(R) - estimate(W)`.
Rival `R` turns `W` when:

- `total_shift > lead` (so `R` becomes strictly cheaper than `W`), or
- `total_shift === lead`, `total_shift > 0`, and `R` wins the Axiom 1.0 tie-break (or has an earlier listing index on a full tie).

When `R` turns `W`, Prism 1.0 sets `price_uncertain: true`.
For that rival, `turning_rivals[].parts` holds the flat union of all parameters in any minimal turning combination.
Across all turning rivals, `disputed_prices` holds the union of those flat lists.
A flat list cannot tell two sufficient single parameters from one required pair.
Read `turning_rivals[].alone_enough` to see each parameter that turns the rival by itself.
Testing each price alone is not enough, because two disputed prices can reverse the order only when both move together.

#### Separate unpriced comparison rule

Independently of the `ns/tick` sum, Prism 1.0 compares `W` with one comparison clock:

- Axiom 1.0's first-ranked clock, when the two models disagree on rank 1.
- Prism 1.0's second-ranked clock, when both models agree on rank 1.

The comparison runs only if that clock is in the same group and has an estimate.
Compare both clocks on the seven items in `PRISM_1_0_UNPRICED_ITEMS`:

- `clocked_drills` (clocked mining drills),
- `drill_openings` (drill openings),
- `part_hand_wait_ticks` (waits with items in hand),
- `container_wake_ups` (wakeups at a container),
- `belt_pickups` (pickups from a belt),
- `belt_wake_ups` (belt wakeups),
- `belt_wait_ticks` (belt waits).

If any item differs by more than `1e-6`, Prism 1.0 marks `W` uncertain and names each differing item in `unpriced_differences`.
Partial swings are not a separate trigger in this comparison.

#### Missing estimates and uncertainty

A clock without an estimate does not mark `W` uncertain.
It is never treated as a rival in either check.
If `W` itself has no estimate, Prism 1.0 sets `has_estimate: false`, `uncertain: false`, and skips both checks.

### Measurement conditions and limits

Prism 1.0 cannot predict game update time or UPS.

- **Factorio version:** every measured price comes from **Factorio 2.1.21**.
  Prices were not measured again on Factorio 2.1.24.
- **One computer:** every measurement ran on one computer with CPU boost turned off for repeatability.
  Different CPUs, caches, and memory bandwidth change the relative prices.
- **Save sizes:** input wakeup cost rose between tested saves of about 91,000 and 300,000 entities.
  Prism 1.0 uses one frozen reference set and does not scale prices to the user's factory size.
- **Unexplained combinator disagreement:** the 8.4 and 10.8 ns fan-out prices and the 31 ns historical reference disagree by about 3x.
  The cause is not proved and is not attributed to save size.
- **Summed update parts:** the estimate adds numbers measured on different parts of a tick update:
  - inserter plus machine entity time (input wakeups, output wakeups),
  - control behaviour time only (inserter switches, base wired inserter price),
  - whole-update time (switch-on at rest, 5.9 ns wired inserter reading, the 376 ns extra-pickup measurement, combinator measurements).
- **Single copy and omitted work:** the estimate covers one copy of the build with its own blueprint and omits every item on the unpriced list.

Read a Prism 1.0 estimate as a relative number to order clocks of one build at the same setpoint.
It is never a predicted tick time or UPS figure.

## Worked example (by hand)

This synthetic example compares two stable clocks, **Clock A** and **Clock B**, for one copy of a build with assembling machine 3 outputs.
Both clocks share the same preferred output wait, Tier 0, enable windows first, distance from setpoint (`0`), and holds expected output.
The example is illustrative only and does not come from a game benchmark.

### Priced terms at frozen `1.0.0` prices

| Part | Price (ns) | Clock A count | Clock B count | Clock A (ns/tick) | Clock B (ns/tick) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Input wakeup (/min) | 85 | 360 | 720 | 8.500 | 17.000 |
| Output wakeup, assembling machine 3 (/min) | 308 | 270 | 0 | 23.100 | 0.000 |
| Output wakeup, foundry (/min) | 296 | 0 | 0 | 0.000 | 0.000 |
| Output wakeup, electromagnetic plant (/min) | 241 | 0 | 0 | 0.000 | 0.000 |
| Output wakeup, any other machine (/min, borrowed) | 308 | 0 | 0 | 0.000 | 0.000 |
| Extra pickup at machine or chest (/min) | 68 | 0 | 900 | 0.000 | 17.000 |
| Switch of an inserter (/min) | 19.7 | 3,600 | 1,800 | 19.700 | 9.850 |
| Switch-on at rest (/min) | 108.4 | 1,800 | 900 | 54.200 | 27.100 |
| Wired inserter (per tick) | 3.2 | 6 | 6 | 19.200 | 19.200 |
| Decider / other combinator (per tick) | 8.4 | 4 | 5 | 33.600 | 42.000 |
| Counter of the clock (per tick) | 10.8 | 1 | 1 | 10.800 | 10.800 |
| **Total estimate (ns/tick)** | | | | **169.100** | **142.950** |

Per-line hand arithmetic:

- **Clock A:**
  - `360 * 85 / 3600 = 8.500`
  - `270 * 308 / 3600 = 23.100`
  - `3600 * 19.7 / 3600 = 19.700`
  - `1800 * 108.4 / 3600 = 54.200`
  - `6 * 3.2 = 19.200`
  - `4 * 8.4 = 33.600`
  - `1 * 10.8 = 10.800`
  - Sum: `8.500 + 23.100 + 19.700 + 54.200 + 19.200 + 33.600 + 10.800 = 169.100 ns/tick`
- **Clock B:**
  - `720 * 85 / 3600 = 17.000`
  - `900 * 68 / 3600 = 17.000`
  - `1800 * 19.7 / 3600 = 9.850`
  - `900 * 108.4 / 3600 = 27.100`
  - `6 * 3.2 = 19.200`
  - `5 * 8.4 = 42.000`
  - `1 * 10.8 = 10.800`
  - Sum: `17.000 + 17.000 + 9.850 + 27.100 + 19.200 + 42.000 + 10.800 = 142.950 ns/tick`

### Model orders

- **Axiom 1.0:** sums all inserter wakeups (`woken_at_sink + woken_at_source`), including belt wakeups.
  - Clock A has `360` machine input + `270` machine output + `0` belt = **630** wakeups per minute.
  - Clock B has `720` machine input + `0` machine output + `12` belt = **732** wakeups per minute.
  - Axiom 1.0 ranks **Clock A** first.
- **Prism 1.0:** leaves the `12` belt wakeups out of the `ns/tick` sum.
  - Clock B (`142.950 ns/tick`) minus Clock A (`169.100 ns/tick`) is `-26.150 ns/tick`.
  - Prism 1.0 ranks **Clock B** first.

### Uncertainty by all price combinations

Clock B is `W` and Clock A is rival `R`.
Compare the five disputed parameters (`B - A` difference):

| Disputed parameter | Base to other reading (ns) | `delta = B - A` | Effect of other reading on `B - A` (ns/tick) | Worst-case choice for B |
| --- | --- | ---: | ---: | --- |
| Output wakeup, other machine | `308 to 140` | `0 /min` | `0.000` | `308` (base) |
| Extra pickup | `68 to 155` | `+900 /min` (`+0.25/tick`) | `+0.25 * (155 - 68) = +21.750` | `155` (other reading) |
| Wired inserter | `3.2 to 5.9` | `0` | `0.000` | `3.2` (base) |
| Decider / other combinator | `8.4 to 31` | `+1` | `+1 * (31 - 8.4) = +22.600` | `31` (other reading) |
| Counter of the clock | `10.8 to 31` | `0` | `0.000` | `10.8` (base) |

Compare single changes and the combined worst case:

- **Decider at `31 ns` alone:** `A = 259.500`, `B = 255.950`, `B - A = -3.550 ns/tick`. Clock B still leads.
- **Extra pickup at `155 ns` alone:** `A = 169.100`, `B = 164.700`, `B - A = -4.400 ns/tick`. Clock B still leads.
- **Both together (`31 ns` and `155 ns`):** `A = 259.500`, `B = 277.700`, `B - A = +18.200 ns/tick`. Clock A becomes cheaper.

Out of all 32 combinations, exactly 8 reverse the order.
Every one of those 8 includes both the `31 ns` decider and the `155 ns` extra-pickup readings.
Because `+18.200 > 0`, Prism 1.0 marks Clock B **uncertain** and names both disputed prices.

### Separate unpriced comparison

Because Axiom 1.0 and Prism 1.0 disagree, Prism 1.0 compares Clock B against Clock A on the unpriced list:

| Unpriced item | Clock A | Clock B | Differs? |
| --- | ---: | ---: | --- |
| Clocked mining drills | 0 | 0 | No |
| Drill openings (/min) | 0 | 0 | No |
| Waits with items in hand (ticks/min) | 0 | 0 | No |
| Wakeups at a container (/min) | 0 | 0 | No |
| Pickups from a belt (/min) | 0 | 0 | No |
| Belt wakeups (/min) | 0 | 12 | Yes |
| Belt waits (ticks/min) | 0 | 180 | Yes |

Partial swings are `0` for both clocks and are counted separately from waits with items in hand.
Partial swings are not a separate trigger in this comparison.
Neither belt wakeups nor belt waits enter the `ns/tick` total.
Because the two clocks differ in belt wakeups and belt waits, the unpriced rule independently marks Clock B **uncertain** and names both items.

## Versioning rules

Every ranking model uses a semantic version (`<major>.<minor>.<patch>`, with an optional `-<prerelease>` tag) that is independent of the Clock Generator application version.

- **Short name:** carries the major and minor numbers only (`axiom-1-0` is Axiom 1.0, `prism-1-0` is Prism 1.0).
  Both start at version `1.0.0`.
- **New name:** a model built on different ranking criteria receives a new model name of its own.
- **Major (`X.0.0`):** a change of the fundamental criteria of the model or of their priority, for example another order of the keys.
- **Minor (`x.Y.0`):** adjusted values inside the same criteria (a price, a weight, a threshold, or rounding), even when clocks change places, or a compatible addition such as a new explanation or output metadata. Two `1.x` versions may order clocks differently.
- **Patch (`x.y.Z`):** a bug fix that makes the code match what the published description of that version already states.
- **Prerelease (`x.y.z-<tag>`, for example `1.0.0-beta.1`):** an unfinished trial that is not yet finalized.
- **Published versions are immutable:** a published version is never edited in place. Any change receives a new version. Every recommendation keeps the exact model identifier that chose it.

### How future patch versions are distinguished

No patch-version machinery is added while a model is still at `1.0.0`.
A later bug fix may make the code match the published rules (for example, `1.0.1`).
The short name stays `axiom-1-0` or `prism-1-0`, because the published rules did not change.

- The full version (`1.0.1`) is updated in the single model definition in code.
- This page records the full version and what was corrected.
- From the first patch onward, logs and saved results record the full version beside the short name.
- A result that carries only the short name without a full version means `1.0.0`.

A version states that the model's rules are fixed and published, not that a benchmark has proven them; what is measured and what is not is stated beside the model.
A newer version is not recommended because its number is higher: which version is recommended is a decision of its own.

The fixed-set ranking test in [`ordinary.test.ts`](../../clock-generator/src/crafting/search/models/ordinary.test.ts) pins the total order of `axiom-1-0` (`1.0.0`).
The tests in [`prism.test.ts`](../../clock-generator/src/crafting/search/models/prism.test.ts) and
[`prism.generation.test.ts`](../../clock-generator/src/crafting/search/models/prism.generation.test.ts)
pin the order, exact rational ties, copy stability, and hand-calculated costs of `prism-1-0` (`1.0.0`).
