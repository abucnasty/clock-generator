import { EnableControlMode } from "../../common/enable-control-types";
import type { Config } from "../../config";
import { OpenRange } from "../../data-types";
import { EntityId, miningDrillMaxInsertion, type Machine, type MiningDrill, type ReadableEntityRegistry } from "../../entities";
import { drillWindowTicks } from "../candidates/round-robin-polling-plan";
import type { AlwaysOnReason } from "../clock/enable-control-router";
import { DRILL_PLAN_UNIT } from "../plan";
import type { OutputCyclePlan } from "../sequence/cycle/output-cycle";

/** What the clock adds for drills that fill machines directly */
export interface MachineDrillWindows {
    /** The clock's windows with the planned machine-drill windows added; the input map itself when nothing changed */
    readonly windows: Map<string, OpenRange[]>;
    /** The drill ids that received planned windows from this call (eligible for fallback) */
    readonly planned_ids: readonly string[];
    /** Drills that stay always enabled because their windows would cover the whole period or because of a fallback */
    readonly left_open: ReadonlyMap<string, AlwaysOnReason>;
}

const WHOLE_PERIOD_TOLERANCE = 1e-9;

function enabledTickCount(ranges: readonly OpenRange[]): number {
    return ranges.reduce((sum, range) => sum + range.end_inclusive - range.start_inclusive + 1, 0);
}

/**
 * Evenly spaced enable windows for a drill that feeds a machine directly. The window count keeps the machine's worst-case
 * consumption between openings within its direct-insert stop (`miningDrillMaxInsertion`), and each window uses
 * `drillWindowTicks` (at least two ticks, since a single tick drops nothing from an empty hold) plus any extra ticks.
 * Returns null when the windows would cover the whole period.
 */
function drillWindowsForMachine(
    drill: MiningDrill,
    sink: Machine,
    items_per_period: number,
    whole_ticks: number,
    extra_ticks: number,
): OpenRange[] | null {
    const stop = miningDrillMaxInsertion(drill, sink);
    const input = sink.inputs.getOrThrow(drill.item.name);
    const max_rate = input.consumption_rate.rate_per_tick;
    const per_tick = Math.min(drill.production_rate.amount_per_tick.toDecimal(), stop);
    const count = Math.max(1, Math.ceil(whole_ticks * max_rate / stop));
    const items_per_window = items_per_period / count;
    // From an empty hold a drill drops what a tick mines on the next enabled tick, so delivering items_per_window takes one tick beyond mining them (docs/drills.md)
    const window_ticks = Math.max(drillWindowTicks(drill, sink, items_per_window), Math.ceil(items_per_window / per_tick - WHOLE_PERIOD_TOLERANCE) + 1) + extra_ticks;
    if (window_ticks * count >= whole_ticks) return null;
    const ranges = OpenRange.reduceRanges(Array.from({ length: count }, (_, index) => {
        const start = Math.floor(index * whole_ticks / count);
        return OpenRange.wrappedFromStartAndDuration(start, window_ticks, whole_ticks);
    }).flat());
    return enabledTickCount(ranges) >= whole_ticks ? null : ranges;
}

/**
 * Adds planned enable windows for drills into machines (`target.type === "machine"`) that have no override or are set to
 * `AUTO`. Drills set to `ALWAYS` or `CLOCKED` keep their configuration; drills with a custom condition are left unclocked.
 * Passing `extra_ticks === "always enabled"` leaves every `AUTO` machine drill always enabled with reason `machine-drill`.
 */
export function machineDrillWindows(
    config: Config,
    entity_registry: ReadableEntityRegistry,
    output_cycle_plan: OutputCyclePlan,
    windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    extra_ticks: number | "always enabled" = 0,
): MachineDrillWindows {
    const machine_drills = (config.drills?.configs ?? []).filter(it => it.target.type === "machine");
    if (machine_drills.length === 0) {
        return { windows, planned_ids: [], left_open: new Map() };
    }
    const whole_ticks = Math.ceil(window_cycle_ticks - WHOLE_PERIOD_TOLERANCE);
    const cycle_ticks = output_cycle_plan.total_duration_ticks.toDecimal();
    let result = windows;
    const planned_ids: string[] = [];
    const left_open = new Map<string, AlwaysOnReason>();
    for (const drill_config of machine_drills) {
        const mode = drill_config.overrides?.enable_control?.mode;
        if (mode !== undefined && mode !== EnableControlMode.AUTO) continue;
        const drill_id = EntityId.forDrill(drill_config.id);
        if (windows.has(drill_id.id)) continue;
        if (extra_ticks === "always enabled") {
            left_open.set(drill_id.id, { kind: "machine-drill", why: "fallback" });
            continue;
        }
        const drill = entity_registry.getEntityByIdOrThrow(drill_id) as MiningDrill;
        const sink = entity_registry.getEntityByIdOrThrow(drill.sink_id) as Machine;
        const transfer = output_cycle_plan.entity_transfer_map.get(drill.entity_id)
            ?? Array.from(output_cycle_plan.entity_transfer_map.entries()).find(([id]) => id.id === drill_id.id)?.[1];
        if (transfer === undefined) continue;
        const items_per_period = transfer.item_transfers.reduce((sum, it) => sum + it.transfer_count.toDecimal(), 0)
            * DRILL_PLAN_UNIT / cycle_ticks * window_cycle_ticks;
        if (!(items_per_period > 0)) continue;
        const ranges = drillWindowsForMachine(drill, sink, items_per_period, whole_ticks, extra_ticks + (drill_config.overrides?.extra_window_ticks ?? 0));
        if (ranges === null || ranges.length === 0) {
            left_open.set(drill_id.id, { kind: "full-duty-cycle", window_cycle_ticks });
            continue;
        }
        if (result === windows) result = new Map(windows);
        result.set(drill_id.id, ranges);
        planned_ids.push(drill_id.id);
    }
    return { windows: result, planned_ids, left_open };
}
