import type { PreferenceModel } from "../models/ordinary";
import type { ClockAlternativeTask, ClockAlternativeRun } from "../../alternatives/alternatives-types";
import { openOrdinaryModel, derivedQualifies, stableClockOnOfferWithModel, searchesToRunWithModel, nothingQualifiesWithModel, confirmationIncumbentWithModel, type StableClockOnOffer } from "../rank";
import { type ClockRanking, type FindQualification } from "../verification/eligibility";

export type Group = "initial" | "lower" | "search" | "fallback" | "uncounted" | "composition" | "copies" | "region" | "last";

export function groupOf(t: ClockAlternativeTask): Group {
    if (t.coordinated_sources) return "composition";
    if (t.copies_layer) return "copies";
    if (t.region_layer) return "region";
    if (t.runs_last) return "last";
    if (!t.only_when_needed) return "initial";
    if (t.deferred_lower_swings) return "lower";
    if (t.wake_less_fallback) return "uncounted";
    return t.fallback ? "fallback" : "search";
}

export function scheduledTask(t: ClockAlternativeTask, reused: boolean): ClockAlternativeTask {
    if (!reused || !t.only_when_needed || t.fallback || t.wake_less_fallback) return t;
    const promoted = { ...t, only_when_needed: false };
    delete promoted.deferred_lower_swings;
    return promoted;
}

/** Source of truth for which ordinary task groups may run given the clocks already found. */
export function gate<T extends { id: string; label: string; qualification?: FindQualification }, S extends { id: string; only_without_stable?: true; wake_ups_uncounted?: true }>(
    model: PreferenceModel, group: Exclude<Group, "region" | "copies" | "composition" | "last">, tasks: S[], runs: (ClockAlternativeRun<T> | null)[],
    ranking: (row: T) => ClockRanking, cycle: number, exhaustive: boolean,
): { tasks: S[]; reason: string | null; incumbent?: StableClockOnOffer } {
    if (exhaustive || group === "initial") return { tasks, reason: null };
    if (group === "search") return { tasks: searchesToRunWithModel(model, runs, ranking, tasks, cycle),
        reason: "a clock made without a search qualifies for Find (searchesToRun)",
        incumbent: confirmationIncumbentWithModel(model, runs, ranking) };
    if (group === "uncounted") return { tasks: wakeLessFallbacksToRun(runs, ranking, tasks, model),
        reason: "a stable clock with counted wake-ups ranks above every clock whose wake-ups the long run cannot count (wakeLessFallbacksToRun)" };
    if (group === "fallback") {
        if (!nothingQualifiesWithModel(model, runs, ranking)) return { tasks: [], reason: "a clock made so far qualifies for Find" };
        const has_stable = stableClockOnOfferWithModel(model, runs, ranking) !== undefined;
        return { tasks: tasks.filter(t => !has_stable || !t.only_without_stable), reason: "a clock made so far is stable (stableClockOnOffer)" };
    }
    return { tasks: wakeLessFallbacksToRun(runs, ranking, tasks, model), reason: "longer output swing count" };
}

export function smallerAfterParent(is_study: boolean, finding: boolean, model: PreferenceModel,
    context: Parameters<typeof derivedQualifies>[0], run: Parameters<typeof derivedQualifies>[1],
    pass: Parameters<typeof derivedQualifies>[2]): boolean {
    return is_study && (!finding || !derivedQualifies(context, run, pass, model));
}

/**
 * The swing counts whose wake-ups the long run cannot count (`wake_less_fallback`) to make after every other clock but the
 * per-branch one: all of them while no stable clock with counted wake-ups is on offer in `runs` (`stableClockOnOffer`, by the
 * search's own ranking), none once one is, as it ranks above each of them. Node's generation and the site's coordinator alike.
 */
export function wakeLessFallbacksToRun<T extends { id: string; label: string }, D>(
    runs: (ClockAlternativeRun<T> | null)[],
    rankingOf: (alternative: T) => ClockRanking,
    waiting: D[],
    model: PreferenceModel = openOrdinaryModel(),
): D[] {
    return stableClockOnOfferWithModel(model, runs, rankingOf) === undefined ? waiting : [];
}
