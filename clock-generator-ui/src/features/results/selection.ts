import type { ClockAlternativeView } from '@/worker/resultTypes';

export type ResultDetail = 'overview' | 'diagnostics' | 'timeline';

export type BlueprintVariant = 'plain' | 'modulo' | 'book';

export type Listing = Pick<ClockAlternativeView, 'id'> & {
    /** Stable engine location including request, stage, pass, task, lineage and ordinal. */
    occurrence?: string;
    /** Canonical schedule and route values for this output. */
    readonly output_binding?: string;
    planner?: 'ordinary' | 'experimental';
};

// Historical records predate the planner tag. An unknown tag cannot inherit that compatibility.
export const ordinaryPlanner = (planner: unknown) => planner === undefined || planner === 'ordinary';

// `kepler_chest_v1` was the clock of a comparison that is gone. A saved result or pick that names it is left out.
export function ordinaryListing(clock: Listing): boolean {
    return !!clock && typeof clock.id === 'string' && clock.id !== 'kepler_chest_v1'
        && ordinaryPlanner(clock.planner)
        && (clock.occurrence === undefined || typeof clock.occurrence === 'string')
        && (clock.output_binding === undefined || typeof clock.output_binding === 'string');
}

// The worker exports a single file. The modulo blueprint inside a book is not a separate offer.
function offeredVariant(clock: ClockAlternativeView): BlueprintVariant {
    return clock.install?.book ? 'book' : 'plain';
}

export function copyBytes(clock: ClockAlternativeView | undefined, bytes: string | null, variant?: BlueprintVariant): string | null {
    if (!clock || !ordinaryListing(clock) || clock.ranking.no_enable_windows === true
        || (variant !== undefined && variant !== offeredVariant(clock)) || bytes !== clock.blueprintString) return null;
    return bytes;
}

// Keep histories and presentation (including changing recommendations) out of the binding.
// Compare the values themselves, so a hash collision cannot substitute another schedule or proof.
export function outputIdentity(clock: ClockAlternativeView & Listing): string {
    return JSON.stringify([
        clock.id, clock.occurrence, clock.output_binding, clock.strategy, clock.judged_output_wait, clock.cycleTicks,
        clock.simulationDurationTicks, clock.roundedWindowCycleTicks, clock.clockWindows, clock.inserterClocks,
        clock.install, clock.alwaysOnReasons, clock.proofIdentity, clock.outputWitness, clock.assessment,
        clock.qualification, clock.verdict, offeredVariant(clock), clock.blueprintString,
    ]);
}

export function occurrenceOf(clock: { id: string; occurrence?: string }): string | undefined {
    return clock.occurrence;
}

/** The clock the player chose, by id, with the name it had then; null when the selection follows the recommendation */
export type KeptPick = { id: string; label: string; occurrence?: string; output: string; planner?: 'ordinary' | 'experimental' } | null;

export function pickOf(clock: ClockAlternativeView & Listing, label: string): KeptPick {
    return ordinaryListing(clock) ? { id: clock.id, label, occurrence: clock.occurrence, output: outputIdentity(clock), planner: 'ordinary' } : null;
}

/**
 * Source of truth for keeping a pick across a list update or restore. A pick needs one matching
 * occurrence and output. Otherwise use the supplied default and report the lost pick to the caller.
 */
export function selectionAfterRun(
    alternatives: (ClockAlternativeView & Listing)[],
    pick: KeptPick,
    recommended_index: number | null,
): { index: number; pick_gone: boolean } {
    if (pick && ordinaryListing(pick)) {
        const matches = alternatives.flatMap((clock, index) =>
            clock.id === pick.id && clock.occurrence === pick.occurrence && ordinaryListing(clock)
                && outputIdentity(clock) === pick.output ? [index] : []);
        if (matches.length === 1) return { index: matches[0], pick_gone: false };
    }
    return { index: recommended_index ?? (alternatives.length === 0 ? 0 : -1), pick_gone: pick !== null };
}

/**
 * The clock that a finished generation opens, and the pick that is kept with it: the clock that was picked during the last step, else the
 * recommended one. The longer check at the end can change the verdict of a clock, so a pick is also found by its id and blueprint.
 */
export function selectionAfterLastStep(alternatives: (ClockAlternativeView & Listing)[], pick: KeptPick, recommended_index: number | null): { index: number; pick: KeptPick } {
    const { index, pick_gone } = selectionAfterRun(alternatives, pick, recommended_index);
    if (pick === null || !pick_gone) return { index, pick };
    const same = alternatives.findIndex(clock => clock.id === pick.id && clock.blueprintString === (JSON.parse(pick.output) as unknown[]).at(-1));
    return same === -1 ? { index, pick: null } : { index: same, pick: pickOf(alternatives[same], pick.label) };
}
