import type { Config } from "../../config";
import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import type { FractionalSwings } from "./unclocked-run";
import { runObservation } from "./run-backend";
import { SimulatorExecutionError } from "./core-check";
import type { ExhaustiveStartPhasesOutcome } from "../trial";
import { beginTickLoop } from "../tick-ledger";

export interface PhaseCrossing {
    key: string;
    tick: number;
    dropped: number;
    exports: number[];
}

/** Read one independently built start at its crossings of phase zero. */
export function phaseCrossings(config: Config, swings: FractionalSwings, offset: number, bin: number, cap: number,
    outputIds: ReadonlySet<string>, outputGroups: readonly { filler_ids: readonly string[] }[], known: Iterable<string>, fill_start = false): PhaseCrossing[] {
    const observation = { offset, bin_ticks: bin, max_crossings: cap, circuit_latency: CIRCUIT_LATENCY_TICKS, output_ids: [...outputIds],
        exports: outputGroups.map(output => output.filler_ids), known: [...known] };
    const rows = runObservation(config, { ...swings, cold_start: true, fill_start: fill_start || undefined, warmup_window_cycles: 0, simulate_window_cycles: 1, factorio_states: false },
        "phase_crossings", observation);
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > cap + 1 || !rows.every((r, index) => r?.tick === offset + index * bin &&
        typeof r.key === "string" && Number.isFinite(r.dropped) && Array.isArray(r.exports) && r.exports.length === outputGroups.length && r.exports.every(Number.isFinite))) {
        throw new SimulatorExecutionError("Malformed simulator start-phase proof crossings.");
    }
    return rows;
}

interface PhaseMergerRequest {
    counter_ticks: number;
    bin_ticks: number;
    max_crossings: number;
    output_ids: string[];
    rotated_ids: string[];
    can_merge: boolean;
    expected_per_bin: number;
    tolerance: number;
    stride_window_cycles: number;
}

/** Check all start phases from the configured build, with a single optional fill. */
export function mergeStartPhases(config: Config, swings: FractionalSwings, request: PhaseMergerRequest,
    fill_start: boolean): ExhaustiveStartPhasesOutcome {
    const malformed = () => new SimulatorExecutionError("Malformed simulator start-phase proof outcome.");
    const response = runObservation(config, { ...swings, cold_start: true, fill_start: fill_start || undefined, warmup_window_cycles: 0, factorio_states: false },
        "phase_merger", { ...request, circuit_latency: CIRCUIT_LATENCY_TICKS });
    if (response === null || typeof response !== "object") throw malformed();
    const { simulated_ticks, ...outcome } = response as ExhaustiveStartPhasesOutcome & { simulated_ticks: number };
    const { holds, proven, phases_checked, unresolved_phases, merged_phases, ticks } = outcome;
    if (typeof holds !== "boolean" || typeof proven !== "boolean"
        || ![simulated_ticks, phases_checked, unresolved_phases, merged_phases, ticks].every(n => Number.isSafeInteger(n) && n >= 0)
        || phases_checked === 0 || phases_checked > request.counter_ticks || (holds && phases_checked !== request.counter_ticks)
        || proven !== (unresolved_phases === 0) || unresolved_phases + merged_phases > phases_checked || simulated_ticks < ticks) {
        throw malformed();
    }
    if (!holds) {
        const target = outcome.failed_target_production;
        if (outcome.failed_start_offset !== phases_checked - 1 || !Number.isFinite(outcome.failed_output_items)
            || typeof target?.valid !== "boolean" || !Number.isFinite(target.shortfall)
            || target.output_items_per_window_cycle !== outcome.failed_output_items
            || !["repeating-cycle", "sample"].includes(target.evidence)
            || (outcome.failed_output_basis !== "long-run mean" && outcome.failed_output_basis !== "one period")) {
            throw malformed();
        }
    }
    beginTickLoop("phase_proof", () => simulated_ticks)?.close();
    return outcome;
}
