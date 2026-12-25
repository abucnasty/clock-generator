import { describe, expect, it } from "vitest";
import { automationRow } from "../test-data/automation-row";
import type { Config } from "../config";
import { runAlternativeOf } from "./alternatives/alternatives-run-one";
import { quiet } from "./generate-blueprint-test-helpers";
import { clockFromWindows } from "./plan/unclocked-run";

/**
 * FIO-6: a witness clock (`output_witness.feed_gates`) judges the copies with its own checks (`WITNESS_COPY_CHECKS`), and its
 * copies verdict publishes the partial copies and the copies not judged as the trials on the copies do. On the core's own
 * run (no mock): three automation science assemblers a copy at 1.5 copies, the partial copy holding inserters 1 to 4.
 */
function row(): Config {
    const config = automationRow({ machines: 3, pitch: 9, copies: 1.5, copy_offset: { x: 27, y: 0 }, items_per_second: 120 });
    return { ...config, overrides: { terminal_swing_count: 1 }, inserters: config.inserters.map((inserter, index) => ({ id: index + 1, ...inserter })) };
}
const unpositioned = (config: Config): Config => ({ ...config, inserters: config.inserters.map(({ position: _p, ...inserter }) => inserter) });

/** Each input takes in ticks 1 to `input_end`, each output swings twice a window cycle of 72 ticks */
const windowsOf = (input_end: number): Record<string, { start: number; end: number }[]> => Object.fromEntries(Array.from({ length: 3 }, (_, index) => [
    [`inserter:${2 * index + 1}`, [{ start: 1, end: input_end }]],
    [`inserter:${2 * index + 2}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]],
]).flat());

/** The copies verdict of the clock with these windows, made a witness clock with feed gates */
function witnessCopies(config: Config, input_end: number) {
    const clock = clockFromWindows(config, windowsOf(input_end), 72, quiet);
    const output_witness = { terminal: [], settled_bins: 1, start_shifts: [0], feed_gates: { wake_ups_per_minute: 1, reference_wake_ups_per_minute: 1 } };
    const run = runAlternativeOf({ id: "takt_batches_observed_witness", label: "Witness", strategy: "batched_swings", description: "",
        run: () => ({ ...clock, output_witness }) }, config, quiet);
    const [alternative] = run!.alternatives;
    expect(alternative.result.output_witness?.feed_gates).toBeDefined();
    return alternative.assessment.disturbance_trial?.on_copies;
}

describe("the copies verdict of a witness clock with a partial copy", () => {
    it("publishes the partial copy judged at its share, where its takers have positions", () => {
        const on_copies = witnessCopies(row(), 24);
        // the witness fails its own exact check of the bins after copper stops; the core judged the partial copy back at its share
        expect(on_copies?.survives).toBe(false);
        expect(on_copies?.broken_by).toBe("copper plate stops arriving");
        expect(on_copies?.copies_not_judged).toBeUndefined();
        expect(on_copies?.copies_not_judged_reasons).toBeUndefined();
        expect(on_copies?.copy_membership_assumed).toBeUndefined();
        expect(on_copies?.partial_copies).toEqual([{
            copy: 2,
            members: [{ lane: "1/1", takers: ["inserter:1", "inserter:3"] }, { lane: "1/2", takers: ["inserter:1", "inserter:3"] }],
            judged_at: { outputs: ["inserter:2", "inserter:4"], expected_per_bin: 64,
                shares: [{ branch: "output", sink: "belt:2", product: "automation-science-pack", arms: ["inserter:2", "inserter:4"], share: 2 / 3, per_bin: 64 }] },
            recovers: true,
            evidence: expect.objectContaining({ copies_run: 1, proven: true }),
        }]);
    });

    it("names the partial copy not judged, with why, where its takers have no positions", () => {
        const on_copies = witnessCopies(unpositioned(row()), 36);
        expect(on_copies?.survives).toBe(false);
        expect(on_copies?.copy_membership_assumed).toBe(true);
        expect(on_copies?.copies_not_judged).toEqual([2]);
        expect(on_copies?.copies_not_judged_reasons).toEqual([{ copy: 2, reason: "membership_unknown" }]);
        expect(on_copies?.partial_copies).toBeUndefined();
    });
});
