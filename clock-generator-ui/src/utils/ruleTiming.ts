/**
 * What the rule editor knows of the clock it edits a rule for: the output cycle, the window cycle and, from Results,
 * the clock's own wake windows. Pure functions; App works out which source is current, and `RuleTimingContext` hands it
 * to the rule form wherever it is mounted.
 */
import type { SerializableClockWindows } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/resultTypes';
import type { PlannedWindows } from './enableControlDraft';
import { normalizeWindows } from './wakeWindows';

export interface RuleTiming {
    /** One output cycle, in ticks */
    cycle_ticks: number | null;
    /** The window cycle, in ticks: a whole number of output cycles, fractional for a subtick clock */
    window_cycle_ticks: number | null;
    /** Where the numbers come from: the clock on Results for this build, the last check, or nowhere yet */
    from: 'results' | 'check' | null;
    /** The selected clock's windows by entity id ("inserter:3"); only from Results */
    windows: SerializableClockWindows | null;
    /** The clocks of single inserters and drills in the selected clock, by entity id; only from Results */
    inserter_clocks?: ClockAlternativeView['inserterClocks'];
}

export const NO_TIMING: RuleTiming = { cycle_ticks: null, window_cycle_ticks: null, from: null, windows: null };

interface TimingInput {
    /** The selected clock, only when its generation is for the build as it is now */
    results: { cycle_ticks: number; window_cycle_ticks: number; windows: SerializableClockWindows;
        inserter_clocks?: ClockAlternativeView['inserterClocks'] } | null;
    /** The last check, only when it is for the build as it is now */
    check: { cycle_ticks: number; window_cycle_ticks: number } | null;
}

/** Results first, as a generation can lower the output swings and so change the cycle the check planned */
export function ruleTimingOf({ results, check }: TimingInput): RuleTiming {
    if (results) {
        return { ...results, from: 'results' };
    }
    if (check) {
        return { cycle_ticks: check.cycle_ticks, window_cycle_ticks: check.window_cycle_ticks, from: 'check', windows: null };
    }
    return NO_TIMING;
}

/** The engine's id of an entity, as the clock's windows are keyed: "inserter:3", "drill:1" */
export function entityKey(entity_type: 'inserter' | 'drill', id: number): string {
    return `${entity_type}:${id}`;
}

/**
 * The clock's wake windows for one entity, as a Clocked rule would hold them: within their window cycle, which is the entity's
 * own where it has a counter of its own, in order, a window that wraps past the end of the window cycle as two. Null unless they
 * come from Results, the window cycle is a whole number of ticks (the only kind a rule can state) and the entity has a window.
 */
export function plannedWindowsOf(timing: RuleTiming, key: string): PlannedWindows | null {
    const control = timing.inserter_clocks?.[key], own = control?.own_clock ? control : undefined;
    const window_cycle_ticks = own?.modulus ?? timing.window_cycle_ticks;
    if (timing.from !== 'results' || window_cycle_ticks === null || !Number.isInteger(window_cycle_ticks)) return null;
    const raw = own ? own.windows ?? [own.window] : timing.windows?.[key];
    if (raw === undefined) return null;
    const ranges = normalizeWindows(raw, window_cycle_ticks)
        .flatMap((window) => window.segments)
        .sort((a, b) => a.start - b.start);
    return ranges.length > 0 ? { ranges, window_cycle_ticks } : null;
}

/** A tick count as text: whole numbers as they are, others with 3 decimals ("264", "550.957") */
export function ticksText(ticks: number): string {
    return Number.isInteger(ticks) ? `${ticks}` : ticks.toFixed(3);
}
