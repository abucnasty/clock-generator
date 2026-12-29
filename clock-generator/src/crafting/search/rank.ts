import { compareListed, compareRank, ordinaryModel, type PreferenceModel } from "./models/ordinary";
import type { ClockAlternative, ClockAlternativeRun } from "../alternatives/alternatives-types";
import type { SerializableClockWindows } from "../clock/clock";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { outputSwingRanking, qualifiesAtOutputWait, type OutputSwingPass } from "../generate/output-swing-pass";
import { selectableAsStable, type ClockRanking, type FindQualification } from "./verification/eligibility";
import { isWakeLessLongRunPeriod } from "../trial/trial-long-run";

type FindListingClock = Pick<ClockAlternative, "ranking" | "qualification" | "judged_output_wait" | "verdict">;

/** Yield every non-null run and its nested `also` runs in listing order. */
export function* eachRun<R extends { also?: readonly R[] }>(runs: readonly (R | null | undefined)[]): Generator<R> {
    for (const run of runs) if (run) { yield run; if (run.also) yield* eachRun(run.also); }
}

/** Apply the same alias and verified window rules at every arrival, including shared runs. */
export function listedForFind<T extends FindListingClock>(runs: (ClockAlternativeRun<T> | null)[], pass?: OutputSwingPass,
    model: PreferenceModel = openOrdinaryModel(), use_merged_windows = true) {
    return listWithModel(model, runs, clock => outputSwingRanking(clock, pass), use_merged_windows,
        pass === undefined ? undefined : clock => qualifiesAtOutputWait(clock, pass.wait));
}

/** Only the fields needed to decide whether the worker should try the smaller study. */
export function findContextOf(runs: (ClockAlternativeRun<FindListingClock> | null)[], index: number) {
    const project = ({ ranking, qualification, judged_output_wait, verdict }: FindListingClock) =>
        ({ ranking, qualification, judged_output_wait, verdict });
    const compact = (run: ClockAlternativeRun<FindListingClock>): ClockAlternativeRun<FindListingClock> => ({
        signature: run.signature, alternatives: run.alternatives.map(project), also: run.also?.map(compact),
        merged_windows: run.merged_windows && Object.fromEntries(Object.entries(run.merged_windows).map(([i, clock]) => [i, project(clock)])),
    });
    return { index, runs: runs.map(run => run && compact(run)) };
}

export function derivedQualifies(context: ReturnType<typeof findContextOf> | undefined, run: ClockAlternativeRun | null, pass?: OutputSwingPass, model: PreferenceModel = openOrdinaryModel()) {
    const runs = context?.runs.slice() ?? [];
    runs[context?.index ?? 0] = run;
    return recommendationOf(listedForFind(runs, pass, model)) !== null;
}

export function recommendationOf<T>({ alternatives, order }: { alternatives: T[]; order: number[] }): number | null {
    return order.find(index => (alternatives[index] as { qualification?: FindQualification }).qualification?.qualifies) ?? null;
}

/** Check the listed exports, including shared windows and verified replacements. */
export function nothingQualifies<T>(runs: (ClockAlternativeRun<T> | null)[], rankingOf: (alternative: T) => ClockRanking): boolean {
    return nothingQualifiesWithModel(openOrdinaryModel(), runs, rankingOf);
}

export function nothingQualifiesWithModel<T>(model: PreferenceModel, runs: (ClockAlternativeRun<T> | null)[], rankingOf: (alternative: T) => ClockRanking): boolean {
    return combineWithModel(model, runs, rankingOf, true).recommendation === null;
}

/** Only the counted legacy winner can set the cut, and only if its export qualifies. */
export function confirmationIncumbent<T extends { id: string; label: string; qualification?: FindQualification }>(
    runs: (ClockAlternativeRun<T> | null)[], rankingOf: (alternative: T) => ClockRanking,
): StableClockOnOffer | undefined {
    return confirmationIncumbentWithModel(openOrdinaryModel(), runs, rankingOf);
}

export function confirmationIncumbentWithModel<T extends { id: string; label: string; qualification?: FindQualification }>(
    model: PreferenceModel,
    runs: (ClockAlternativeRun<T> | null)[], rankingOf: (alternative: T) => ClockRanking,
): StableClockOnOffer | undefined {
    const listed = listWithModel(model, runs, rankingOf, true);
    return listed.alternatives[listed.selected_index]?.qualification?.qualifies ? stableClockOnOfferWithModel(model, runs, rankingOf) : undefined;
}

/**
 * What the selection minimises among clocks of the same rank: wake-ups a minute (goal 2). Null where they were not
 * counted. The one place the selection and the targeted searches read a clock's cost from.
 */
export function clockCost(ranking: Pick<ClockRanking, "wake_ups_per_minute">): number | null {
    return ranking.wake_ups_per_minute;
}

/** A cost as the selection compares it: to a thousandth, less than that being the rounding of a division */
export function costKey(ranking: Pick<ClockRanking, "wake_ups_per_minute">): number {
    const cost = clockCost(ranking);
    return cost === null ? Infinity : Math.round(cost * 1000);
}

/**
 * Signals a minute as the selection compares them, after the wake-ups: to a thousandth, as `costKey` compares those and for
 * the same reason. Not counted (null), or absent from a ranking kept from before the key, ranks after any count.
 */
export function signalsKey(ranking: Pick<ClockRanking, "signals_per_minute">): number {
    const signals = ranking.signals_per_minute;
    return signals === null || signals === undefined ? Infinity : Math.round(signals * 1000);
}

/**
 * The rule behind the skip of the searches at 0 wakeups: no search can have fewer wakeups than a selected clock of 0.
 * After the tier, the selection compares wakeups a minute (to a thousandth, as `costKey` compares), signals a minute,
 * elapsed recovery, the saved recovery fallback, window cycle length and window count. A search can at best tie a clock
 * of 0 wakeups on the first of those keys. It could still win on signals, recovery, window cycle length or window count. Lifting
 * the skip on all 86 record jobs found no such clock, before the signals were a key (0 new; 1 duplicate of the selected
 * clock), but that is a measure, not part of the rule. The rule is not a cost skip; it holds only while the ranking puts
 * wakeups first among these keys. A cost not counted (null) is not 0.
 */
export function noSearchCanBeat(ranking: Pick<ClockRanking, "wake_ups_per_minute">): boolean {
    return costKey(ranking) <= 0;
}

/**
 * The searches that also run where a clock made without one can already be selected as stable, on a short window cycle only
 * (IMPROVING_SEARCH_MAX_WINDOW_CYCLE_TICKS): both found a clock with fewer wake-ups on a sample. Measured on every sample as
 * built and with backed-up belts, all four searches run on each: observed windows on 8 of 106 jobs, shifted swings on 3.
 * Uneven output swings found none, so that search runs only where no clock made without a search can be selected as stable,
 * or where the config asks for every search (`overrides.search_for_fewer_wake_ups`).
 */
export const SEARCHES_THAT_CAN_IMPROVE: readonly string[] = ["derived", "shifted-swings"];

/**
 * The longest window cycle of the primary clock on which those searches still run past a stable clock: every improvement
 * measured was on a window cycle of at most 432 ticks, and a search's builds grow with the window cycle (the window cycles of 672 to 1,728
 * ticks held most of their cost), as the 2,400-tick limit of observed windows also bounds it
 */
export const IMPROVING_SEARCH_MAX_WINDOW_CYCLE_TICKS = 480;

/**
 * The search of Pitch Pickups. It runs past a stable clock on a window cycle of any length: its own clock was the selected one
 * on no sample, but Coordinated Sources takes windows from it, and with them has fewer wake-ups on LDS_240 (75 a minute, not
 * 225). Running it on every sample whose selected clock has wake-ups costs 4.8% more simulated ticks. On a window cycle whose
 * wake-ups the long run cannot count it is not one of the searches given past a stable clock (`searchesToRunWithModel`).
 */
const PITCH_PICKUPS_SEARCH = "full-hand";

/**
 * The searches to run once the clocks made without one are in: every one where none of them can be selected as stable
 * (`nothingQualifies`); none where the clock the selection ends on so far has a cost of 0 (`noSearchCanBeat`: none can beat a
 * clock of no wakeups); else Pitch Pickups, and with it those of SEARCHES_THAT_CAN_IMPROVE where the primary window cycle is at
 * most IMPROVING_SEARCH_MAX_WINDOW_CYCLE_TICKS.
 */
export function searchesToRun<T, S extends { id: string }>(
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    searches: readonly S[],
    primary_window_cycle_ticks: number,
): S[] {
    return searchesToRunWithModel(openOrdinaryModel(), runs, rankingOf, searches, primary_window_cycle_ticks);
}

export function searchesToRunWithModel<T, S extends { id: string }>(
    model: PreferenceModel,
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    searches: readonly S[],
    primary_window_cycle_ticks: number,
): S[] {
    if (nothingQualifiesWithModel(model, runs, rankingOf)) {
        return [...searches];
    }
    const { alternatives, selected_index } = listWithModel(model, runs, rankingOf);
    const selected = alternatives[selected_index];
    if (selected === undefined || noSearchCanBeat(rankingOf(selected))) {
        return [];
    }
    const long_window_cycle = primary_window_cycle_ticks > IMPROVING_SEARCH_MAX_WINDOW_CYCLE_TICKS;
    // past a stable clock Pitch Pickups is there for fewer wake-ups, and on a window cycle whose wake-ups the long run cannot
    // count no clock can show fewer. It tries every start tick between two output swings, so there it also costs the most.
    // Decided on a window cycle of whole ticks only: the exact ratio of a fractional one is not known here
    const uncountable = Number.isInteger(primary_window_cycle_ticks) && isWakeLessLongRunPeriod(primary_window_cycle_ticks);
    return searches.filter(search => (search.id === PITCH_PICKUPS_SEARCH && !uncountable)
        || (!long_window_cycle && SEARCHES_THAT_CAN_IMPROVE.includes(search.id)));
}

/** A stable clock on offer: what the confirmation cut of a search compares its clocks with (confirmation-cut.ts) */
export interface StableClockOnOffer {
    id: string;
    label: string;
    wake_ups_per_minute: number;
}

/**
 * The stable clock on offer in `runs`: the clock the selection ends on, where it can be selected as stable and its wake-ups
 * were counted. Undefined otherwise: then no cut is sound. Taken once, when a stage of searches starts (Node's generation and
 * the site's coordinator alike), so that what a search is compared with does not depend on the order its stage runs in, nor on
 * how many workers run it.
 */
export function stableClockOnOffer<T extends { id: string; label: string }>(
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
): StableClockOnOffer | undefined {
    return stableClockOnOfferWithModel(openOrdinaryModel(), runs, rankingOf);
}

export function stableClockOnOfferWithModel<T extends { id: string; label: string }>(
    model: PreferenceModel,
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
): StableClockOnOffer | undefined {
    const { alternatives, selected_index } = listWithModel(model, runs, rankingOf);
    const selected = alternatives[selected_index];
    if (selected === undefined) return undefined;
    const ranking = rankingOf(selected);
    const cost = clockCost(ranking);
    if (!selectableAsStable(ranking) || cost === null || !Number.isFinite(cost)) return undefined;
    return { id: selected.id, label: selected.label, wake_ups_per_minute: cost };
}

/** Runs an applicable region search when asked, or when the selected clock has no stable, counted cost. */
export function regionSearchIsNeeded<T extends { id: string; label: string }>(
    runs: (ClockAlternativeRun<T> | null)[], rankingOf: (alternative: T) => ClockRanking, search_deeper: boolean,
): boolean {
    return regionSearchIsNeededWithModel(openOrdinaryModel(), runs, rankingOf, search_deeper);
}

export function regionSearchIsNeededWithModel<T extends { id: string; label: string }>(
    model: PreferenceModel,
    runs: (ClockAlternativeRun<T> | null)[], rankingOf: (alternative: T) => ClockRanking, search_deeper: boolean,
): boolean {
    return search_deeper || stableClockOnOfferWithModel(model, runs, rankingOf) === undefined;
}

/**
 * The windows an alternative is ranked by, between clocks equal on the keys before them: those it has without the windows of
 * the inserters of a loop, which only reduce idle checks and must never count against a clock, so its windows rank as
 * they would with those inserters always enabled.
 */
export function rankingWindowCount(
    inserter_window_count: number,
    clock_windows: SerializableClockWindows,
    loop_windows: BlueprintGenerationResult["loop_windows"],
): number {
    if (loop_windows === undefined) {
        return inserter_window_count;
    }
    const with_loop_windows = loop_windows.inserter_ids.reduce((sum, id) => sum + (clock_windows[id]?.length ?? 0), 0);
    return inserter_window_count - with_loop_windows + loop_windows.window_count_without_loop_windows;
}

/**
 * Lists runs in order, skipping duplicates, and selects one. The alternatives that meet the target rate (goal 1) come
 * first: those at exactly the target rate and tried, then those rounded down to whole ticks that run at most 0.1% fast
 * and were tried, then those whose recovery could not be tried; then the fewest wake-ups a
 * minute (goal 2); then the fewest signals a minute; then the fewest ticks to get back from a loss; then the shorter
 * window cycle and the fewest windows. Of equals the first listed is selected.
 *
 * Where none meets the target rate, those stable above it come first (`stable_above_target`), the nearest to it
 * first: the build then runs at least at what was asked, on a clock that holds and recovers. Where none is either, the
 * clocks with enable windows come first, and the clocks with none after them (`windowsFirstKey`): a clock with no
 * enable windows is no clock, as the build runs unclocked. Of each, the one whose rate is nearest to the target comes
 * first, above or below: the build then runs as near to what was asked as any clock on offer gets it. Of two equally near,
 * the one that holds its expected output from the generator's start comes before one that does not. The rest of the
 * order only parts clocks at the same rate.
 *
 * `order` is every alternative in that order, as indexes into `alternatives`: the selected one first, then the one it
 * would select from the rest, and so on, of equals the first listed first. It is an order and not a score: the keys are
 * compared one after the other and never added. Preferred clocks come first, when a caller supplies a preference.
 */
export function combineClockAlternativeRuns<T>(
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    use_merged_windows = false,
    preferred?: (alternative: T) => boolean,
): { alternatives: T[]; selected_index: number; order: number[] } {
    return listWithModel(openOrdinaryModel(), runs, rankingOf, use_merged_windows, preferred);
}

export function listWithModel<T>(
    model: PreferenceModel,
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    use_merged_windows = false,
    preferred?: (alternative: T) => boolean,
): { alternatives: T[]; selected_index: number; order: number[] } {
    return sortedListing(model, runs, rankingOf, use_merged_windows, preferred).listed;
}

export function combineWithModel<T, R extends string = string>(
    model: PreferenceModel<R>,
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    use_merged_windows = false,
    preferred?: (alternative: T) => boolean,
) {
    const { listed, ranked } = sortedListing(model, runs, rankingOf, use_merged_windows, preferred);
    const reasons = ranked.slice(1).map((row, i) => compareListed(groups, model, ranked[i], row).reason);
    return { ...listed, recommendation: recommendationOf(listed), reasons };
}

function sortedListing<T>(
    model: PreferenceModel,
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    use_merged_windows = false,
    preferred?: (alternative: T) => boolean,
) {
    const seen = new Set<string>();
    const alternatives: T[] = [];
    const merged = use_merged_windows ? new Map<number, T>() : undefined;
    const list = (run: ClockAlternativeRun<T> | null): void => {
        if (run && !seen.has(run.signature)) {
            seen.add(run.signature);
            const offset = alternatives.length;
            alternatives.push(...run.alternatives);
            if (merged !== undefined && run.merged_windows !== undefined) {
                const replacements = run.merged_windows;
                run.alternatives.forEach((_, index) => {
                    const replacement = replacements[index];
                    if (replacement !== undefined) merged.set(offset + index, replacement);
                });
            }
            // the same clock with shared windows follows it
            run.also?.forEach(list);
        }
    };
    runs.forEach(list);
    const rank = (clock: T, index: number) => ({ index, ranking: rankingOf(clock), preference: preferred?.(clock) ? 0 : 1 });
    const compare = (a: ReturnType<typeof rank>, b: ReturnType<typeof rank>) =>
        compareListed(groups, model, a, b).order;
    const ranked = alternatives.map(rank).sort(compare);
    if (merged !== undefined && merged.size > 0) {
        // Tightening has already chosen the winner. Keep other merges only when they leave that choice first.
        const first = ranked[0];
        const winner = rank(merged.get(first.index) ?? alternatives[first.index], first.index);
        for (const [place, original] of ranked.entries()) {
            const replacement = merged.get(original.index);
            if (replacement === undefined) continue;
            const candidate = rank(replacement, original.index);
            if (candidate.index !== winner.index && compare(candidate, winner) < 0) continue;
            alternatives[original.index] = replacement;
            ranked[place] = candidate;
        }
        ranked.sort(compare);
    }
    const order = ranked.map(row => row.index);
    const listed = { alternatives, selected_index: order[0] ?? 0, order };
    return { listed, ranked };
}

export interface ListedClockRun<T extends { id: string } = { id: string }> {
    alternatives: readonly T[];
    also?: readonly ListedClockRun<T>[];
}

/** Whether any listed clock ID in `candidate` (including its `also` runs) already appears in `runs` (including their `also` runs). */
export function hasListedIdCollision<T extends { id: string }>(
    runs: readonly (ListedClockRun<T> | null)[],
    candidate: ListedClockRun<T> | null,
): boolean {
    if (candidate === null) return false;
    const listed = new Set([...eachRun(runs)].flatMap(run => run.alternatives.map(clock => clock.id)));
    for (const run of eachRun([candidate])) if (run.alternatives.some(clock => listed.has(clock.id))) return true;
    return false;
}

/**
 * The tier: a clock that meets goal 1 at exactly the target rate and was tried first; a rounded clock meets goal 1 a little
 * fast, after the exact ones; a clock whose recovery could not be tried is not known to meet it, after those that are; then
 * the stable clocks over the target, before the rest
 */
export function tierKey(ranking: ClockRanking): number {
    return ranking.meets_target_rate ? (ranking.recovery_untried ? 2 : ranking.runs_fast !== undefined ? 1 : 0)
        : ranking.stable_above_target === true ? 3 : 4;
}

/**
 * In the last tier (`tierKey` 4), a clock with no enable windows after every clock with them; nothing in the other tiers,
 * where a clock with no windows keeps its place
 */
export function windowsFirstKey(ranking: ClockRanking): number {
    return ranking.no_enable_windows === true && tierKey(ranking) === 4 ? 1 : 0;
}

/** How far the rate is from the target, above or below, to a thousandth of an item a second, as the wake-ups; none for a clock that meets it */
export function distanceFromSetpointKey(ranking: ClockRanking): number {
    return ranking.meets_target_rate ? 0 : Math.round(Math.abs(ranking.rate_off_target) * 1000);
}

/** A clock that holds its expected output before one that does not, where it does not meet the target rate */
export function holdsOutputKey(ranking: ClockRanking): number {
    return ranking.meets_target_rate || ranking.holds_expected_output ? 0 : 1;
}

/** Of equals on wake-ups and signals, the one that gets back from a loss sooner; one not tried or not getting back last */
export function recoveryKey(ranking: ClockRanking): number {
    return ranking.recovery_ticks ?? Infinity;
}

/** Compare cycle counts among saved rankings that lack elapsed ticks. */
export function legacyRecoveryKey(ranking: ClockRanking): number {
    return ranking.recovery_ticks === undefined ? ranking.recovery_window_cycles ?? Infinity : Infinity;
}

/** Of clocks with equal costs and recovery, the shorter window cycle comes first. */
export function periodKey(ranking: ClockRanking): number {
    return ranking.window_cycle_ticks ?? Infinity;
}

/** The fewest windows, as `rankingWindowCount` counts them */
export function windowsKey(ranking: ClockRanking): number {
    return ranking.window_count;
}

/**
 * The selection's order, top to bottom, as the Rank help of the site states it: the tier, in the last tier the clocks with
 * enable windows before those with none (`windowsFirstKey`), the distance from the setpoint, holding the expected output,
 * the wake-ups to a thousandth (`costKey`: less than that is the rounding of a division, not a difference between two
 * clocks), the signals to a thousandth (`signalsKey`), elapsed recovery, the saved recovery fallback, the period, and the
 * windows. The keys are compared one after the other and never added.
 */
const groups = Object.freeze({ tierKey, windowsFirstKey, distanceFromSetpointKey, holdsOutputKey });

export function openOrdinaryModel() {
    return ordinaryModel({ costKey, signalsKey, recoveryKey, legacyRecoveryKey, periodKey, windowsKey });
}

export function rankWithModel(model: PreferenceModel, a: ClockRanking, b: ClockRanking): number {
    return compareRank(groups, model, a, b).order;
}

export function byRank(a: ClockRanking, b: ClockRanking): number {
    return rankWithModel(openOrdinaryModel(), a, b);
}

/**
 * Whether the clock at `selected_index` of `rankings` (listed in order, as the selection lists them) has enable windows, is in
 * the last tier, and comes after a clock with no enable windows in the order without `windowsFirstKey`: it is then selected
 * only because that clock has no windows, so it is the nearest of the clocks with windows and not of all clocks. Of equals
 * the first listed comes first, as in the selection.
 */
export function nearerWithoutWindows(rankings: readonly ClockRanking[], selected_index: number): boolean {
    const selected = rankings[selected_index];
    if (selected === undefined || selected.no_enable_windows === true || tierKey(selected) !== 4) {
        return false;
    }
    const model = openOrdinaryModel();
    const byRankWithoutWindowsFirst = (a: ClockRanking, b: ClockRanking) => compareRank(groups, model, a, b, false).order;
    return rankings.some((other, index) => index !== selected_index && other.no_enable_windows === true
        && (byRankWithoutWindowsFirst(other, selected) < 0 || (byRankWithoutWindowsFirst(other, selected) === 0 && index < selected_index)));
}
export const SMALLER_TIME_STUDY_MAKER = "time_study_smaller";

/** A listed ordinary clock has enable windows, regardless of its verdict. */
export function isListedOrdinaryClock(clock: { ranking: Pick<ClockRanking, "no_enable_windows"> }): boolean {
    return !clock.ranking.no_enable_windows;
}
