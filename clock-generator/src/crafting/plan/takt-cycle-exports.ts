import { itemLabel } from "../../data/item-ref";
import { ItemMap, sameItem } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import { targetItemOf } from "../sequence/cycle/target-ends";
import { alwaysEnabledInserters } from "../sequence/unplanned-inserter-clock";
import { type ExportShortfall, type ExportedItem, exportedItemsOf, exportShortfallsOfWindowCycle } from "../trial/export-delivery";
import type { InventoryTransferHistory } from "../sequence/inventory-transfer-history";
import { type BuildRun, LCM_STABILITY_TOLERANCE } from "./unclocked-run-types";
import { type RawTransferRecord, type UnclockedRun, runBuild } from "./unclocked-run-build";
import type { ArmSets } from "./takt-window-room";

/**
 * The export amounts of one window cycle k ≥ 1 of a planning run, as the core counts a window cycle's: each filler's final-history
 * amounts by item (a hand counts when its swing back ends, with what it took). They are the difference of the final histories of
 * runs of exactly k + 1 and k window cycles, used only where that difference is additive (`cycleAmountsOf`).
 */

/** The items the build exports beside its target, with their fillers */
export function exportsOf(plan: UnclockedRun, arms: Pick<ArmSets, "outputs">): ExportedItem[] {
    return exportedItemsOf(plan.run.entity_registry, arms.outputs, targetItemOf(plan.config.setpoint).item);
}

/** Whether the build has an inserter always enabled, whose final-history windows the core rewrites from the plan */
export function hasAlwaysEnabled(plan: UnclockedRun): boolean {
    return plan.run.always_enabled_by_config.size > 0 || alwaysEnabledInserters(plan.run.entity_registry).length > 0;
}

/**
 * Why no window cycle's export amounts can be measured on a plan, at any window cycle: where the build exports and has an
 * inserter always enabled, the core takes some arms' final-history windows from the plan, not from the run. Undefined where they can be.
 */
export function exportsUnmeasuredOf(plan: UnclockedRun, exported: readonly ExportedItem[]): string | undefined {
    return exported.length > 0 && hasAlwaysEnabled(plan) ? "the build exports and has an inserter always enabled, whose windows the core takes from the plan" : undefined;
}

export interface FillerItem { filler: string; item: ItemRef }

/** What a run of n window cycles gives the amounts of: its raw records and its final history */
export interface RecordedSpan {
    window_cycles: number;
    raw: ReadonlyMap<string, readonly RawTransferRecord[]>;
    final: Pick<InventoryTransferHistory, "entries">;
}

export type CycleAmounts = { amounts: Map<string, ItemMap<number>>; lost?: undefined }
    | { amounts?: undefined; lost: { filler: string; item: ItemRef; window_cycles: number; amount: number; why: "not_a_prefix" | "trimmed" } };

const finalAmountOf = (span: RecordedSpan, filler: string, item: ItemRef) => {
    let sum = 0;
    for (const [id, transfers] of span.final.entries()) {
        if (id.id !== filler) continue;
        for (const t of transfers) if (sameItem(t.item_name, item)) sum += t.amount;
    }
    return sum;
};
const recordsOf = (span: RecordedSpan, filler: string, item: ItemRef) => (span.raw.get(filler) ?? []).filter(r => sameItem(r.item, item));

/**
 * The amounts of window cycle k per filler and item, where the difference of two runs is additive: the shorter run's raw records
 * are the longer run's that end by k·T, record for record, and neither final history lost an amount (its trim drops a window with
 * its amount). The amount is then the longer run's records that end in (k·T, (k + 1)·T]. The first filler and item that is not
 * additive is returned as lost.
 */
export function cycleAmountsOf(shorter: RecordedSpan, longer: RecordedSpan, window_cycle: number, pairs: readonly FillerItem[]): CycleAmounts {
    const k = shorter.window_cycles;
    const amounts = new Map<string, ItemMap<number>>();
    for (const { filler, item } of pairs) {
        const short = recordsOf(shorter, filler, item), long = recordsOf(longer, filler, item);
        const prefix = long.filter(r => r.end <= k * window_cycle);
        const same = (a: RawTransferRecord, b: RawTransferRecord) => sameItem(a.item, b.item) && a.start === b.start && a.end === b.end && a.amount === b.amount;
        if (prefix.length !== short.length || !prefix.every((r, i) => same(r, short[i]))) {
            return { lost: { filler, item, window_cycles: k, amount: Math.abs(prefix.reduce((s, r) => s + r.amount, 0) - short.reduce((s, r) => s + r.amount, 0)), why: "not_a_prefix" } };
        }
        for (const span of [shorter, longer]) {
            const raw = recordsOf(span, filler, item).reduce((s, r) => s + r.amount, 0);
            const final = finalAmountOf(span, filler, item);
            if (raw !== final) return { lost: { filler, item, window_cycles: span.window_cycles, amount: raw - final, why: "trimmed" } };
        }
        const by_item = amounts.get(filler) ?? new ItemMap<number>();
        by_item.set(item, long.filter(r => r.end > k * window_cycle && r.end <= (k + 1) * window_cycle).reduce((s, r) => s + r.amount, 0));
        amounts.set(filler, by_item);
    }
    return { amounts };
}

/**
 * The export shortfalls of window cycle k of a plan, by the core's arithmetic over the cycle's amounts; `through` is the plan's
 * run of exactly k + 1 window cycles made with its raw records. Refused where the amounts cannot be measured.
 */
export function cycleExportShortfalls(plan: UnclockedRun, exported: readonly ExportedItem[], k: number, through: BuildRun,
    sameCyclesBefore: (run: BuildRun) => boolean): { shortfalls: ExportShortfall[]; refused?: string } {
    if (exported.length === 0) return { shortfalls: [] };
    const unmeasured = exportsUnmeasuredOf(plan, exported);
    if (unmeasured !== undefined) return { shortfalls: [], refused: unmeasured };
    const T = plan.run.duration.ticks;
    // window cycle 0's amounts are the final history of the run of one window cycle, as the plan's own verdict reads them
    if (k === 0) {
        const first: RecordedSpan = { window_cycles: 1, raw: new Map(), final: through.final_history };
        return { shortfalls: exportShortfallsOfWindowCycle(exported, (filler, item) => finalAmountOf(first, filler, item), T, LCM_STABILITY_TOLERANCE) };
    }
    const before = runBuild(plan.config, { ...plan.planning_inputs, logger: silent, simulate_window_cycles: k, machine_stock: true, stock_detail: "hand-items", raw_transfers: true, without_transitions: true, without_output_lines: true });
    if (!sameCyclesBefore(before)) return { shortfalls: [], refused: `the run of ${k} periods differs from the recording` };
    const span = (run: BuildRun, n: number): RecordedSpan | null => run.raw_transfers === undefined ? null : { window_cycles: n, raw: run.raw_transfers, final: run.final_history };
    const shorter = span(before, k), longer = span(through, k + 1);
    if (shorter === null || longer === null) return { shortfalls: [], refused: "the core gave no raw transfer records" };
    const pairs = exported.flatMap(it => it.filler_ids.map(filler => ({ filler, item: it.item })));
    const measured = cycleAmountsOf(shorter, longer, T, pairs);
    if (measured.lost !== undefined) {
        const { filler, item, window_cycles, amount, why } = measured.lost;
        return { shortfalls: [], refused: `the export amounts of ${filler} (${itemLabel(item)}) are not additive over ${window_cycles} periods: ${amount} ${why === "trimmed" ? "lost to the trim" : "outside the prefix"}` };
    }
    return { shortfalls: exportShortfallsOfWindowCycle(exported, (filler, item) => measured.amounts.get(filler)?.get(item) ?? 0, T, LCM_STABILITY_TOLERANCE) };
}

const silent = { log: () => { }, warn: () => { }, error: () => { }, debug: () => { } };
