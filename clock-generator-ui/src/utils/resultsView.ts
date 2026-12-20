import type { ClockAlternativeView } from '../worker/types';

export type ResultDetail = 'overview' | 'diagnostics' | 'timeline';

export type BlueprintVariant = 'plain' | 'modulo' | 'book';

export type Listing = Pick<ClockAlternativeView, 'id'> & {
    /** Stable engine location including request, stage, pass, task, lineage and ordinal. */
    occurrence?: string;
    /** Canonical schedule and route values unavailable in a legacy view. */
    readonly output_binding?: string;
    planner?: 'ordinary' | 'experimental';
};

export function ordinaryListing(clock: Listing): boolean {
    return !!clock && typeof clock.id === 'string' && clock.id !== 'kepler_chest_v1'
        && (clock.planner === undefined || clock.planner === 'ordinary')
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
