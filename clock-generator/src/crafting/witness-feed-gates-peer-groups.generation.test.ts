import path from "node:path";
import { beforeAll, expect, it, vi } from "vitest";
import { decompressed } from "../../tests/committed-data.cjs";
import { oracle, terminal, withNarrowMixed, withNarrowProducers, type PackedMask } from "../../tests/crafting/witness-feed-gates-oracle";
import { parseConfig } from "../config/loader";
import type { Config } from "../config/schema";
import { OpenRange } from "../data-types";
import { runTaktWitnessTask } from "./alternatives-tasks";
import { quiet } from "./generate-blueprint-test-helpers";
import * as trialCore from "./trial-core";

// A file of its own (from witness-feed-gates.generation.test.ts) so that the sequencer can give its one witness task a shard of its own
const period = oracle.period;
let config: Config;

beforeAll(async () => {
    config = await parseConfig(decompressed(path.join(__dirname, "fixtures", "takt-output-only.json.zst")));
});

it("widens peer groups after producer and mixed-belt shortages", () => {
    const run = trialCore.runClockOnBuild;
    const candidates: Map<string, OpenRange[]>[] = [];
    const replay = vi.spyOn(trialCore, "runClockOnBuild").mockImplementation((build, windows, cycle, logger, options, clocks) => {
        // Keep the candidate windows without retaining the full recordings in the spy.
        replay.mockClear();
        if (windows.size > terminal.size && options?.stock_detail === "hand-inputs"
            && options.simulate_window_cycles === 4 && options.start_stock !== undefined) {
            candidates.push(windows);
            if (candidates.length === 1) return run(build, withNarrowProducers(windows), cycle, logger, options, clocks);
            if (candidates.length === 2) return run(build, withNarrowMixed(windows), cycle, logger, options, clocks);
        }
        return run(build, windows, cycle, logger, options, clocks);
    });
    try {
        const result = runTaktWitnessTask(config, { logger: quiet })?.alternatives[0]?.result;
        expect(candidates.length).toBeGreaterThanOrEqual(3);
        function duty(windows: Map<string, OpenRange[]>, arm: string) {
            return windows.get(arm)?.reduce((sum, range) => sum + range.end_inclusive - range.start_inclusive + 1, 0) ?? period;
        }
        const widened = (arms: readonly PackedMask[], before: number) => arms.map(({ arm }) => arm)
            .filter(arm => duty(candidates[before + 1], arm) > duty(candidates[before], arm));
        const widened_producers = widened(oracle.narrowProducerMasks, 0);
        const widened_mixed = widened(oracle.narrowMixedMasks, 1);
        expect(widened_producers).toHaveLength(2);
        expect(widened_mixed).toEqual(["inserter:10", "inserter:19"]);
        expect(result?.output_witness?.feed_gates).toBeDefined();
        console.log(JSON.stringify({ drainedCandidates: candidates.length, widenedProducers: widened_producers, widenedMixed: widened_mixed }));
    } finally {
        replay.mockRestore();
    }
});
