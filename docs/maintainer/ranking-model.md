---
$schema: urn:oasis:names:tc:dita:xsd:concept.xsd
id: ranking-model
---

# Clock ranking model

The clock generator uses a versioned optimization model to order clocks and choose the recommended clock for a build.
The model identity carries the full semantic version beside the short name (`<short_name>@<version>`) and is independent of the Clock Generator application version.
The single typed source for the current identity is `RANKING_MODEL` in
[`clock-generator/src/crafting/search/models/ordinary.ts`](../../clock-generator/src/crafting/search/models/ordinary.ts)
(`name`: `"Axiom 1.0"`, `short_name`: `"axiom-1-0"`, `version`: `"1.0.0"`, `id`: `"axiom-1-0@1.0.0"`).
Callers read the semantic version directly rather than parsing it from the short name.

## Published model: Axiom 1.0 (`axiom-1-0@1.0.0`)

`axiom-1-0@1.0.0` compares two clocks strictly one key at a time, in the exact order of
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

### Assumptions of Axiom 1.0 (`axiom-1-0@1.0.0`)

- **No weights:** keys are strictly lexicographic and are never weighted or summed.
- **Inserter wakeups only:** wakeups count inserter alarms for one copy of the build, not mining drills, recyclers, or other entities.
- **Wakeups before signals:** any difference in rounded wakeups per minute outweighs any number of signals per minute.
- **No game update time claim:** the model ranks simulator counts and makes no claim about Factorio game update time.

## Versioning rules

Every ranking model uses a semantic version (`<major>.<minor>.<patch>`, with an optional `-<prerelease>` tag) that is independent of the Clock Generator application version.

- **New name:** a model built on different ranking criteria receives a new model name of its own.
- **Major (`X.0.0`):** a change of the fundamental criteria of the model or of their priority, for example another order of the keys.
- **Minor (`x.Y.0`):** adjusted values inside the same criteria (a price, a weight, a threshold, or rounding), even when clocks change places, or a compatible addition such as a new explanation or output metadata. Two `1.x` versions may order clocks differently.
- **Patch (`x.y.Z`):** a bug fix that makes the code match what the published description of that version already states.
- **Prerelease (`x.y.z-<tag>`, for example `1.0.0-beta.1`):** an unfinished trial that is not yet finalized.
- **Published versions are immutable:** a published version is never edited in place. Any change receives a new version. Every recommendation keeps the exact short name and semantic version that chose it.

A version states that the model's rules are fixed and published, not that a benchmark has proven them; what is measured and what is not is stated beside the model.
A newer version is not recommended because its number is higher: which version is recommended is a decision of its own.

The fixed-set ranking test in [`ordinary.test.ts`](../../clock-generator/src/crafting/search/models/ordinary.test.ts) pins the total order of `1.0.0` so that a silent ordering change fails unit tests.
