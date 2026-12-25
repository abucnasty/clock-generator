import { expect, it, vi } from "vitest";
import type { Config } from "../../src/config";
import { generateClockWithSwingBackoff } from "../../src/crafting/generate/generate-clock";
import { outputShareRefusal } from "../../src/crafting/sequence/cycle/output-shares";
import { gearSetpoint } from "../configs/fractional-setpoint";

/**
 * The primitive grouped attempt refused on output shares, then period backoff. No build of these fixtures reaches that
 * refusal since every item counts for the window cycle: each one that has one hand per output inserter fits its shares.
 * So the construction is mocked to refuse as the share allocation does, and the rest runs as it is.
 */
const SHARE_REFUSAL = "Output shares cannot fit 20 hands in 490000 ticks. machine:2: 6 hands (machine, in multiples of 3 hands). "
    + "The takers of one machine share whole hands.";

vi.mock("../../src/crafting/candidates/round-robin-polling-primitive", async (original) => ({
    ...await original<typeof import("../../src/crafting/candidates/round-robin-polling-primitive")>(),
    constructPrimitiveRoundRobinPolling: vi.fn(() => { throw outputShareRefusal(SHARE_REFUSAL); }),
}));

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

/** Two gear machines of unlike speed: the first window cycle is 3,300,000 ticks, past the limit */
function unlikeGearMachines(): Config {
    const config = gearSetpoint({ numerator: 1, denominator: 2500 });
    const [input, output] = config.inserters;
    return {
        ...config,
        overrides: undefined,
        machines: [config.machines[0], { ...config.machines[0], id: 2, crafting_speed: 3 }],
        inserters: [input, output, { ...input, id: 3, sink: { type: "machine", id: 2 } },
            { ...output, id: 4, source: { type: "machine", id: 2 } }],
    };
}

it("keeps period backoff available when the primitive grouped count refuses shares", () => {
    const result = generateClockWithSwingBackoff(unlikeGearMachines(), { logger: quiet, verify_as_built: true });
    expect(result.swing_backoff_report).toMatchObject({
        window_cycle_limit_pruning: { rejections: expect.arrayContaining([expect.objectContaining({ terminal_swing_count: 11, window_cycle_ticks: 3_300_000 })]) },
        primitive_grouped_attempt: { outcome: "inapplicable", reason: SHARE_REFUSAL },
    });
    expect(result.primitive_round_robin_polling).toBeUndefined();
    expect([result.used_terminal_swing_count, result.simulation_duration.ticks]).toEqual([1, 300_000]);
}, 120_000);
