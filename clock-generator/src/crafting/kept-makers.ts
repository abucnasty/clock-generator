import type { AlternativeDefinition, ClockAlternativeContext } from "./alternatives-types";
import { collectingParts, offerCheckedGroupedPart, offerPart, type CheckedGroupedPart, type CoordinatedSourcesPart } from "./candidates/coordinated-sources-parts";
import { checksStoppedBeaten } from "./incumbent";
import type { BlueprintGenerationResult } from "./plan/unclocked-run-types";
import { lossesAssumed, lossMode, withStartsSettled } from "./provisional";

type Made = { result: BlueprintGenerationResult } | { error: unknown };

interface KeptMaker {
    made: Made;
    parts: CoordinatedSourcesPart[];
    checked_grouped_parts: CheckedGroupedPart[];
}

let kept: Map<string, KeptMaker> | undefined;

/**
 * Keeps what the makers of a provisional search make while `work` runs. Where no clock of that search gets back from every loss,
 * the search is made again with every trial, and a maker that read no loss trial and stopped no check at a beaten clock makes
 * the same again: its clock or its refusal is taken from here.
 */
export function withMakersKept<T>(work: () => T): T {
    const before = kept;
    kept = new Map();
    try {
        return work();
    } finally {
        kept = before;
    }
}

/** Whether the search is made again with every trial: what is said once in a generation was said by the search before it */
export function searchedBefore(): boolean {
    return kept !== undefined && lossMode() === "run";
}

export function withKeptMaker(definition: AlternativeDefinition, context: ClockAlternativeContext): AlternativeDefinition {
    if (kept === undefined) return definition;
    const makers = kept;
    const { swings, planned_swings, window_cycle_ticks, exhaust, primitive_tried, fractional_is_primary, secondary_planning } = context;
    const key = JSON.stringify([definition.id, swings, planned_swings, window_cycle_ticks, exhaust, primitive_tried, fractional_is_primary, secondary_planning]);
    return { ...definition, run: lossMode() === "assume" ? () => keptAsMade(makers, key, definition.run) : () => madeBefore(makers.get(key)) ?? definition.run() };
}

function keptAsMade(makers: Map<string, KeptMaker>, key: string, run: () => BlueprintGenerationResult): BlueprintGenerationResult {
    const losses = lossesAssumed(), stopped = checksStoppedBeaten();
    const { value: made, parts, checked_grouped_parts } = collectingParts((): Made => {
        try {
            return { result: run() };
        } catch (error) {
            return { error };
        }
    });
    // a clock that does not hold is finished only where the primary clock is not stable either
    const finished = "error" in made || made.result.stability_check.holds;
    if (finished && losses === lossesAssumed() && stopped === checksStoppedBeaten()) makers.set(key, { made, parts, checked_grouped_parts });
    if ("error" in made) throw made.error;
    return made.result;
}

/** What a maker made before, with the start phases it took to hold made; undefined where one does not hold, so that the maker is to run */
function madeBefore(maker: KeptMaker | undefined): BlueprintGenerationResult | undefined {
    if (maker === undefined) return undefined;
    const { made, parts, checked_grouped_parts } = maker;
    const settled = "error" in made ? undefined : withStartsSettled(made.result);
    if (settled !== undefined && "result" in made && settled !== made.result && !settled.stability_check.holds) return undefined;
    for (const part of parts) {
        const grouped = checked_grouped_parts.find(it => it === part);
        if (grouped === undefined) offerPart(part);
        else offerCheckedGroupedPart(grouped);
    }
    if ("error" in made) throw made.error;
    return settled;
}
