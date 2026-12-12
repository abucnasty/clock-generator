import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, vi } from "vitest";
import type { Config } from "../config";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { OpenRange } from "../data-types";
import { exportedItemsOf, exportShortfallOfBins } from "./export-delivery";
import { phaseCrossings } from "./plan/phase-crossings";
import * as backend from "./plan/run-backend";
import { LCM_STABILITY_TOLERANCE, runBuild } from "./plan/unclocked-run";
import { targetInsertersOf, targetItemOf, targetMachinesOf } from "./sequence/cycle/target-ends";
import { assessTargetProduction } from "./target-production";
import { buildAsBuiltConfig, exhaustiveStartPhases, type ExhaustiveStartPhasesOutcome } from "./trial";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

/** The previous whole-tick proof, with an independently configured build and fill for each offset. */
function perOffsetProof(config: Config, windows: Map<string, OpenRange[]>, period: number, fillStart: boolean): ExhaustiveStartPhasesOutcome {
    const build = runBuild(buildAsBuiltConfig(config, windows, period),
        { logger: quiet, cold_start: true, output_belt: true, factorio_states: false });
    const target = targetItemOf(config.setpoint), registry = build.entity_registry;
    const outputs = new Set(targetMachinesOf(target, registry)
        .flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.id)));
    const exported = exportedItemsOf(registry, outputs);
    const known = new Set<string>();
    const result: ExhaustiveStartPhasesOutcome = {
        holds: true, proven: true, phases_checked: 0, unresolved_phases: 0, merged_phases: 0, ticks: 0,
    };
    const expected = build.total_expected_output;
    const cap = 48;
    for (let offset = 0; offset < period; offset++) {
        const shifted = buildAsBuiltConfig(config, windows, period, undefined, "built", offset);
        const rows = phaseCrossings(shifted, {}, offset, period, cap, outputs, exported, known, fillStart);
        const last = rows.at(-1)!;
        result.phases_checked++;
        result.ticks += last.tick;
        const before = rows.slice(0, -1);
        const repeat = before.findIndex(row => row.key === last.key);
        if (repeat < 0 && known.has(last.key)) {
            result.merged_phases++;
        } else {
            const proven = repeat !== -1;
            if (!proven) {
                expect(before).toHaveLength(cap);
                result.unresolved_phases++;
                result.proven = false;
            }
            const judged = before.slice(proven ? repeat : -1);
            const total = last.dropped - judged[0].dropped;
            const amount = assessTargetProduction({ total, expected_total: expected * judged.length,
                output_items_per_window_cycle: total / judged.length }, proven);
            const following = [...judged.slice(1), last];
            const stable = judged.every((row, i) => Math.abs(following[i].dropped - row.dropped - expected) <= LCM_STABILITY_TOLERANCE);
            const exportsHold = exported.every((item, k) => exportShortfallOfBins(item,
                judged.map((row, i) => following[i].exports[k] - row.exports[k]), period, proven) === null);
            if (!stable || !amount.valid || !exportsHold) {
                return { ...result, holds: false, failed_start_offset: offset,
                    failed_output_items: amount.output_items_per_window_cycle,
                    failed_target_production: amount, failed_output_basis: proven ? "long-run mean" : "one period" };
            }
            if (!proven) continue;
        }
        before.forEach(row => known.add(row.key));
    }
    return result;
}

test.each([
    { sample: "AUTOMATION_SCIENCE_240", period: 72, overrides: { lcm: 2, terminal_swing_count: 1 } },
    { sample: "CHEMICAL_SCIENCE_240_SHARED_FOUNDRY", period: 352, overrides: {} },
] as const)("matches the independent per-offset proof for $sample from both starts", async ({ sample, period, overrides }) => {
    const loaded = await loadConfigFromFile(ConfigPaths[sample]);
    const config = { ...loaded, overrides: { ...loaded.overrides, ...overrides } };
    const record: { selected_windows: Record<string, string> } = JSON.parse(readFileSync(
        path.resolve(__dirname, "../../record", `config-${sample}.json`), "utf8"));
    const windows = new Map(Object.entries(record.selected_windows).map(([id, spec]) => [id, spec.split(",").map(part => {
        const [start, end = start] = part.split("-").map(Number);
        return OpenRange.from(start, end);
    })]));
    for (const fillStart of [false, true]) {
        const expected = perOffsetProof(config, windows, period, fillStart);
        const observation = vi.spyOn(backend, "runObservation");
        try {
            const actual = exhaustiveStartPhases(config, windows, period, quiet, undefined, {}, fillStart);
            expect(observation).toHaveBeenCalledTimes(1);
            expect(actual).toEqual(expected);
            expect(actual).toMatchObject({ holds: true, phases_checked: period });
            if (period === 352 && !fillStart) {
                expect(actual).toMatchObject({ merged_phases: 351, ticks: 88_880, proven: true });
            }
            if (period === 72) {
                expect(actual).toMatchObject({ merged_phases: 48, ticks: 41_364, proven: true });
            }
        } finally {
            observation.mockRestore();
        }
    }
});
