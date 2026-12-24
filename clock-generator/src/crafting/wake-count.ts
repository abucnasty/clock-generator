import { z } from "zod";
import type { ItemRef } from "../data/item-ref";
import { countersOfTallies, wakeUpsAndCountersOfStock, type CountedInserter, type InserterCounters, type InserterTally, type WakeUpListeners } from "./inserter-counters";
import type { Config } from "../config";
import type { StockRecording } from "./machine-stock";
import { withWakeLedger, type WakeLedger } from "./tighten-wake-ledger";
import { wakeUpsOfCounts, type WokenInserter } from "./wake-ups";
import type { BeltLineTakers, WakeUps } from "./wake-ups-types";

/**
 * The wake-ups and counters of a long run as the core counts them on its own recording (`RunOptions.wake_count`,
 * clock-generator-core recording/wake_count.rs), so that the recorded series need not be read here. The rule and the figures are
 * those of `wakeUpsAndCountersOfStock` and `withWakeLedger`, which count any other recording.
 */

/** What the core reads of the build to count its wake-ups */
export interface WakeCountRequest {
    inserters: {
        inserter_id: string;
        source_machine_id: string | null;
        sink_machine_id: string | null;
        source_placer_id: string | null;
        return_ticks: number;
        hand_size: number;
        stack_size: number;
        hand_sizes: [ItemRef, number][];
        belt_lines: BeltLineTakers[];
    }[];
    /** The window cycle, in ticks, the wake ledger is folded on; no ledger without it */
    period?: number;
}

export function wakeCountRequestOf(counted: readonly CountedInserter[], period?: number): WakeCountRequest {
    return {
        inserters: counted.map(it => ({
            inserter_id: it.inserter_id, source_machine_id: it.source_machine_id, sink_machine_id: it.sink_machine_id,
            source_placer_id: it.source_placer_id ?? null, return_ticks: it.return_ticks ?? 0, hand_size: it.hand_size,
            stack_size: it.stack_size, hand_sizes: [...it.hand_sizes],
            belt_lines: (it.belt_lines ?? []).map(line => ({ line_id: line.line_id, speed: line.speed, stack_size: line.stack_size, takers: [...line.takers] })),
        })),
        ...(period !== undefined && { period }),
    };
}

const count = z.number();
/** The first tick and the end of each range of a window cycle */
const ranges = z.array(count);

const wire_wake_count = z.object({
    from_tick: count, to_tick: count, ticks: count,
    inserters: z.array(z.object({
        inserter_id: z.string(),
        woken_at_sink: count, woken_at_source: count, away: count, alarms: count, enabled: count, waiting: count,
        working: count, waiting_for_items: count, waiting_for_space: count, disabled: count, grabs: count, swings: count, part_hand_swings: count,
        extra_grabs: count, switch_ons: count, switch_offs: count, ons_at_rest: count, merged: count,
        phases: z.object({ wakes: ranges, awake: ranges, busy: ranges }).optional(),
    })),
});

export interface WakeCount {
    from_tick: number;
    to_tick: number;
    /** The ticks of the recording counted */
    ticks: number;
    inserters: (WokenInserter & InserterTally & { phases?: { wakes: number[]; awake: number[]; busy: number[] } })[];
}

export const wakeCountOf = (value: unknown): WakeCount => wire_wake_count.parse(value);

export interface LongRunCounts {
    counted: { wake_ups: WakeUps; counters: InserterCounters };
    ledger?: WakeLedger;
}

interface CountedSpan {
    stock: StockRecording;
    from_tick: number;
    to_tick: number;
}

/** The core's count, where it is of this span of the recording */
export function wakeCountOver<T extends Pick<WakeCount, "from_tick" | "to_tick" | "ticks">>(made: T | undefined, { stock, from_tick, to_tick }: CountedSpan): T | undefined {
    return made !== undefined && made.from_tick === from_tick && made.to_tick === to_tick && made.ticks === stock.ticks ? made : undefined;
}

/**
 * The wake-ups and counters of a long run over a span of it, and its wake ledger where the span is folded on a window cycle: by the
 * core's count where it is of this span, else counted from the stock
 */
export function longRunCounts(span: CountedSpan, config: Config, made: { count: WakeCount; counted: readonly CountedInserter[] } | undefined,
    /** The window cycle of the ledger, and the tick of the run at which its clock stands at 0 */
    ledger?: { period: number; clock_start: number }): LongRunCounts {
    const core = made && wakeCountOver(made.count, span);
    if (made === undefined || core === undefined) return countedHere(span, config, ledger);
    const ticks = Math.max(0, core.to_tick - Math.max(1, core.from_tick));
    const wake_ups = wakeUpsOfCounts(ticks, core.inserters, []);
    return {
        counted: { wake_ups, counters: countersOfTallies(made.counted, core.inserters, wake_ups, config.setpoint.copies ?? 1) },
        ...(ledger !== undefined && { ledger: ledgerOf(core, ledger.period, ledger.clock_start) }),
    };
}

function countedHere({ stock, from_tick, to_tick }: CountedSpan, config: Config, ledger?: { period: number; clock_start: number }): LongRunCounts {
    const counts = (told?: WakeUpListeners) => wakeUpsAndCountersOfStock(stock, config, from_tick, to_tick, told);
    return ledger === undefined ? { counted: counts() } : withWakeLedger(stock, from_tick, to_tick, ledger.period, ledger.clock_start, counts);
}

function ledgerOf(core: WakeCount, period: number, clock_start: number): WakeLedger {
    const shift = ((-clock_start % period) + period) % period;
    const ticksOf = (made: readonly number[] = []): Uint8Array => {
        const ticks = new Uint8Array(period);
        for (let index = 0; index < made.length; index += 2) {
            const start = made[index] + shift, end = made[index + 1] + shift;
            ticks.fill(1, Math.min(start, period), Math.min(end, period));
            if (end > period) ticks.fill(1, Math.max(start, period) - period, end - period);
        }
        return ticks;
    };
    return new Map(core.inserters.map(({ inserter_id, phases }) =>
        [inserter_id, { wakes: ticksOf(phases?.wakes), awake: ticksOf(phases?.awake), busy: ticksOf(phases?.busy) }]));
}
