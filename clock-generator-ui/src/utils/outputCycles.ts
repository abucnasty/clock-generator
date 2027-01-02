import type { TimelineRange } from './timelineInspection';
import { formatNumberText, TICK_DECIMALS } from './numberText';
import { windowCycleTicksOf } from './swingCounts';
import type { ClockAlternativeView } from '@/worker/resultTypes';

const EPS = 1e-9;
const snapInt = (value: number) => Math.abs(value - Math.round(value)) < EPS ? Math.round(value) : value;
const ticksText = (value: number) => formatNumberText(value, { max_decimals: TICK_DECIMALS });

interface OutputCycle extends TimelineRange { partial: boolean }
interface OutputCycles { cycle_ticks: number; end: number; count: number }

/** The transfer plan's saved cycle length defines the segments. Actual craft events do not define these boundaries.
 * Keep the model constant-sized even when a fractional cycle gives a large cycle count. */
export function outputCycles(cycle_ticks: number, end: number): OutputCycles | null {
    if (!Number.isFinite(cycle_ticks) || cycle_ticks <= 0 || !Number.isFinite(end) || end <= 0) return null;
    const ratio = end / cycle_ticks;
    const near_integer = Math.abs(ratio - Math.round(ratio)) < EPS;
    const count = Math.max(1, near_integer ? Math.round(ratio) : Math.ceil(ratio));
    return Number.isSafeInteger(count) ? { cycle_ticks, end, count } : null;
}

export function outputCycleAt(cycles: OutputCycles | null, index: number): OutputCycle | null {
    if (!cycles || !Number.isInteger(index) || index < 0 || index >= cycles.count) return null;
    const start = snapInt(index * cycles.cycle_ticks);
    const nominal_end = snapInt((index + 1) * cycles.cycle_ticks);
    return { start, end: Math.min(cycles.end, nominal_end), partial: nominal_end - cycles.end > 1e-7 };
}

export function outputCycleIndex(cycles: OutputCycles | null, tick: number): number {
    return cycles ? Math.max(0, Math.min(cycles.count - 1, Math.floor(tick / cycles.cycle_ticks + EPS))) : 0;
}

type CycleClock = Pick<ClockAlternativeView, 'cycleTicks' | 'simulationDurationTicks' | 'roundedWindowCycleTicks'> & {
    counts?: ClockAlternativeView['counts'];
    assessment?: Pick<ClockAlternativeView['assessment'], 'product_kind'>;
};

interface ClockOutputCycleSummary {
    period: number;
    cycle_ticks: number;
    count: number;
}

/** Exact output cycle count and length for one clock, scaling with the rounded period when rounded. */
export function clockOutputCycles(clock: CycleClock): ClockOutputCycleSummary {
    const period = Math.max(EPS, windowCycleTicksOf(clock));
    const has_multiple = clock.cycleTicks > 0 && clock.cycleTicks < clock.simulationDurationTicks;
    const cycle_ticks = has_multiple ? clock.cycleTicks * (period / clock.simulationDurationTicks) : period;
    const model = outputCycles(cycle_ticks, period);
    return { period, cycle_ticks: model ? cycle_ticks : period, count: model?.count ?? 1 };
}

export interface OutputCycleView {
    index: number;
    count: number;
    domain: { start: number; end: number };
    /** Inclusive tick range shown on the chart: "ticks 64–127" (or "tick 0" for a 1-tick cycle). */
    ticks_label: string;
    /** Main readout: "Cycle 2 of 6 · ticks 64–127". */
    readout: string;
    /** Plain-word explanation of what this view shows. */
    explanation: string;
    /** Shown during comparison only when clock B's output cycles differ from clock A's. */
    compare_note: string | null;
}

/** Active output cycle window and copy for the One output cycle view; clock A sets the cycle and ticks for both clocks during comparison. */
export function outputCycleView(
    clock_a: CycleClock,
    tick: number,
    compared?: { clock: CycleClock; tag_a: string; tag_b: string } | null,
): OutputCycleView {
    const a = clockOutputCycles(clock_a);
    const model = outputCycles(a.cycle_ticks, a.period)!;
    const clamped_tick = Math.max(0, Math.min(Math.max(1, Math.ceil(a.period)) - 1, Math.floor(tick)));
    const index = outputCycleIndex(model, clamped_tick);
    const span = outputCycleAt(model, index) ?? { start: 0, end: a.period, partial: false };
    const start = Math.ceil(span.start);
    const end = Math.max(start + 1, Math.ceil(span.end));
    const last_tick = end - 1;
    const ticks_label = start === last_tick ? `tick ${start}` : `ticks ${start}–${last_tick}`;
    const readout = `Cycle ${index + 1} of ${a.count} · ${ticks_label}`;

    let compare_note: string | null = null;
    if (compared) {
        const b = clockOutputCycles(compared.clock);
        const differs = a.count !== b.count || Math.abs(a.cycle_ticks - b.cycle_ticks) >= 1e-6;
        if (differs) {
            const b_cycles = b.count === 1 ? '1 output cycle' : `${b.count} output cycles`;
            compare_note = `${compared.tag_a} sets the output cycle and ticks for both (${compared.tag_b} has ${b_cycles} of ${ticksText(b.cycle_ticks)} ticks).`;
        }
    }

    const is_fluid = clock_a.assessment?.product_kind === 'fluid';
    const swings_kind = clock_a.counts === 'destroyed' ? 'input swings' : 'output swings';
    const explanation = a.count === 1
        ? compare_note
            ? 'This clock’s whole period is one output cycle.'
            : 'This clock’s whole period is one output cycle, so this view matches Enable windows.'
        : is_fluid
            ? 'The enable windows for one output cycle of the period. Move the tick to see another output cycle.'
            : `The enable windows from one group of ${swings_kind} to the next. Move the tick to see another output cycle.`;

    return { index, count: a.count, domain: { start, end }, ticks_label, readout, explanation, compare_note };
}
