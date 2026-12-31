import { z } from "zod";
import type { Config } from "../../config";
import type { ItemRef } from "../../data/item-ref";
import { countersOfStock, countersOfTallies, wakeUpsAndCountersOfStock, withPartHandWaitTicks, type CountedInserter, type InserterCounters, type InserterTally } from "./inserter-counters";
import type { StockRecording } from "./machine-stock";
import { wakeUpsOfCounts, type WokenInserter } from "./wake-ups";
import type { BeltLineTakers, WakeUps } from "./wake-ups-types";

/**
 * The wake-ups and counters of a long run as the core counts them on its own recording (`RunOptions.wake_count`,
 * clock-generator-core recording/wake_count.rs), so that the recorded series need not be read here. The rule and the figures are
 * those of `wakeUpsAndCountersOfStock`, which counts any other recording.
 */

/** What the core reads of the build to count its wake-ups */
export interface WakeCountRequest {
    inserters: {
        inserter_id: string;
        source_machine_id: string | null;
        sink_machine_id: string | null;
        source_placer_ids: string[];
        sink_placer_ids: string[];
        source_container_id: string | null;
        sink_container_id: string | null;
        source_container_wakes_all: boolean;
        sink_container_wakes_all: boolean;
        return_ticks: number;
        hand_size: number;
        stack_size: number;
        hand_sizes: [ItemRef, number][];
        belt_lines: Required<BeltLineTakers>[];
    }[];
}

export function wakeCountRequestOf(counted: readonly CountedInserter[]): WakeCountRequest {
    return {
        inserters: counted.map(it => ({
            inserter_id: it.inserter_id, source_machine_id: it.source_machine_id, sink_machine_id: it.sink_machine_id,
            source_placer_ids: [...it.source_placer_ids ?? []], sink_placer_ids: [...it.sink_placer_ids ?? []], source_container_id: it.source_container_id ?? null, sink_container_id: it.sink_container_id ?? null,
            source_container_wakes_all: it.source_container_wakes_all ?? false, sink_container_wakes_all: it.sink_container_wakes_all ?? false,
            return_ticks: it.return_ticks ?? 0, hand_size: it.hand_size, stack_size: it.stack_size, hand_sizes: [...it.hand_sizes],
            belt_lines: (it.belt_lines ?? []).map(line => ({ line_id: line.line_id, speed: line.speed, stack_size: line.stack_size, item: line.item ?? null, takers: [...line.takers], flows: line.flows ?? false })),
        })),
    };
}

const count = z.number();

const wire_wake_count = z.object({
    from_tick: count, to_tick: count, ticks: count,
    inserters: z.array(z.object({
        inserter_id: z.string(),
        woken_at_sink: count, woken_at_source: count, away: count, alarms: count, enabled: count, waiting: count,
        working: count, waiting_for_items: count, waiting_for_space: count, disabled: count, grabs: count, swings: count, part_hand_swings: count,
        extra_grabs: count, switch_ons: count, switch_offs: count, ons_at_rest: count, merged: count,
    })),
});

export interface WakeCount {
    from_tick: number;
    to_tick: number;
    /** The ticks of the recording counted */
    ticks: number;
    inserters: (WokenInserter & InserterTally)[];
}

export const wakeCountOf = (value: unknown): WakeCount => wire_wake_count.parse(value);

interface CountedSpan {
    stock: StockRecording;
    from_tick: number;
    to_tick: number;
}

/** The core's count, where it is of this span of the recording */
export function wakeCountOver(made: WakeCount | undefined, { stock, from_tick, to_tick }: CountedSpan): WakeCount | undefined {
    return made !== undefined && made.from_tick === from_tick && made.to_tick === to_tick && made.ticks === stock.ticks ? made : undefined;
}

/** The wake-ups and counters of a long run over a span of it: by the core's count where it is of this span, else counted from the stock */
export function longRunCounts(span: CountedSpan, config: Config,
    made: { count: WakeCount; counted: readonly CountedInserter[] } | undefined,
    counted?: readonly CountedInserter[]): { wake_ups: WakeUps; counters: InserterCounters } {
    const core = made && wakeCountOver(made.count, span);
    if (made === undefined || core === undefined) {
        return counted === undefined
            ? wakeUpsAndCountersOfStock(span.stock, config, span.from_tick, span.to_tick)
            : countersOfStock(span.stock, counted, span.from_tick, { copies: config.setpoint.copies ?? 1 }, span.to_tick);
    }
    const wake_ups = wakeUpsOfCounts(Math.max(0, core.to_tick - Math.max(1, core.from_tick)), core.inserters, []);
    const tallies = withPartHandWaitTicks(core.inserters, span.stock, span.from_tick, span.to_tick);
    return { wake_ups, counters: countersOfTallies(made.counted, tallies, wake_ups, config.setpoint.copies ?? 1) };
}
