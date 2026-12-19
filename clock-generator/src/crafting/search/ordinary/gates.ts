import type { PreferenceModel } from "../models/ordinary";
import type { ClockAlternativeTask, ClockAlternativeRun } from "../../alternatives-types";
import { derivedQualifies, isListedOrdinaryClock, stableClockOnOfferWithModel, searchesToRunWithModel, nothingQualifiesWithModel, confirmationIncumbentWithModel,
    type ClockRanking, type FindQualification, type StableClockOnOffer } from "../../rank";

export type Group = "initial" | "lower" | "search" | "fallback" | "uncounted" | "composition" | "region";

export function groupOf(t: ClockAlternativeTask): Group {
    if (t.coordinated_sources) return "composition";
    if (t.region_layer) return "region";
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

export function gate<T extends { id: string; label: string; qualification?: FindQualification }, S extends { id: string }>(
    model: PreferenceModel, group: Exclude<Group, "region" | "composition">, tasks: S[], runs: (ClockAlternativeRun<T> | null)[],
    ranking: (row: T) => ClockRanking, cycle: number, exhaustive: boolean,
): { tasks: S[]; incumbent?: StableClockOnOffer } {
    if (exhaustive || group === "initial") return { tasks };
    if (group === "search") return { tasks: searchesToRunWithModel(model, runs, ranking, tasks, cycle),
        incumbent: confirmationIncumbentWithModel(model, runs, ranking) };
    const run = group === "fallback" ? nothingQualifiesWithModel(model, runs, ranking) : stableClockOnOfferWithModel(model, runs, ranking) === undefined;
    return { tasks: run ? tasks : [] };
}

export function startsShort<T extends Parameters<typeof isListedOrdinaryClock>[0]>(run: ClockAlternativeRun<T>): boolean {
    return run.alternatives.some(isListedOrdinaryClock) || (run.also?.some(startsShort) ?? false);
}

export function smallerAfterParent(is_study: boolean, finding: boolean, model: PreferenceModel,
    context: Parameters<typeof derivedQualifies>[0], run: Parameters<typeof derivedQualifies>[1],
    pass: Parameters<typeof derivedQualifies>[2]): boolean {
    return is_study && (!finding || !derivedQualifies(context, run, pass, model));
}
