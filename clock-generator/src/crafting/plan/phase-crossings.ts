import type { Config } from "../../config";
import type { ItemRef } from "../../data/item-ref";
import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import type { ExportedProduct } from "../trial/export-delivery";
import type { FractionalSwings } from "./unclocked-run-types";
import { runObservation, SimulatorExecutionError } from "./run-backend";

export interface PhaseCrossing {
    key: string;
    tick: number;
    dropped: number;
    exports: number[];
}

/**
 * Read the cold build where its rotated main clock crosses phase zero, up to a repeat, known orbit or the cap. Each entry of
 * `exports` at a crossing is what a product's belts got so far: what its fillers dropped less what its takers took. `dropped`
 * is what the output inserters (`output_ids`) dropped less what the setpoint's takers (`taker_ids`) took of `item`.
 */
export function phaseCrossings(config: Config, swings: FractionalSwings, offset: number, bin: number, cap: number,
    { output_ids, taker_ids, item }: { output_ids: ReadonlySet<string>; taker_ids: ReadonlySet<string>; item: ItemRef },
    output_groups: readonly Pick<ExportedProduct, "filler_ids" | "taker_ids" | "item">[], known: Iterable<string>): PhaseCrossing[] {
    const observation = { offset, bin_ticks: bin, max_crossings: cap, circuit_latency: CIRCUIT_LATENCY_TICKS, output_ids: [...output_ids],
        ...(taker_ids.size > 0 && { output_takers: { filler_ids: [], taker_ids: [...taker_ids], item } }),
        exports: output_groups.map(({ filler_ids, taker_ids, item }) => ({ filler_ids, ...(taker_ids.length > 0 && { taker_ids }), item })), known: [...known] };
    const rows = runObservation(config, { ...swings, cold_start: true, warmup_window_cycles: 0, simulate_window_cycles: 1, factorio_states: false },
        "phase_crossings", observation);
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > cap + 1 || !rows.every((r, index) => r?.tick === offset + index * bin &&
        typeof r.key === "string" && Number.isFinite(r.dropped) && Array.isArray(r.exports) && r.exports.length === output_groups.length && r.exports.every(Number.isFinite))) {
        throw new SimulatorExecutionError("Malformed simulator start-phase proof crossings.");
    }
    return rows;
}
