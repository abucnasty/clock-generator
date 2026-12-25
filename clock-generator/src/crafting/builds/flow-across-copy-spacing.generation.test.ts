import { describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import { FlowAcrossCopySpacingError } from "../../config/errors";
import type { Config } from "../../config/schema";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { validateConfig } from "../plan/validate-config";
import { verdictWithCopies } from "../shared-lanes/copies-verdict";
import { recordedClockOf } from "../../../tests/configs/recorded-clock";

/** The config with belt 3 stating the flow direction given, or none */
function withBelt3Flow(config: Config, flow_direction: 4 | 8 | undefined): Config {
    return { ...config, belts: config.belts.map(belt => {
        if (belt.id !== 3) return belt;
        const { flow_direction: _stated, ...rest } = belt;
        return { ...rest, ...(flow_direction !== undefined && { flow_direction }) } as typeof belt;
    }) };
}

/** A logger that keeps the warnings that the lanes the copies share could not be checked */
function unchecked(): { warnings: string[]; logger: { log(): void; warn(message: string): void; error(): void; debug(): void } } {
    const warnings: string[] = [];
    return { warnings, logger: { log() { }, warn(message) { if (message.includes("could not be checked")) warnings.push(message); }, error() { }, debug() { } } };
}

/** The verdict of the clock recorded on the sample, with the copies of `config`, and the warnings the check gave */
function recordedClockOn(config: Config) {
    const { warnings, logger } = unchecked();
    const { windows, window_cycle_ticks } = recordedClockOf("config-ADVANCED_CIRCUIT_240");
    const expected_output_items = 80 * window_cycle_ticks / 60;
    return { verdict: verdictWithCopies({ config, windows, window_cycle_ticks, expected_output_items }, () => true, true, "recorded", logger), warnings };
}

// ADVANCED_CIRCUIT_240: three copies 10 tiles apart along x, whose coal belt (belt 3) runs east past every copy
describe("the advanced circuit build with the coal belt's flow direction", () => {
    it("across the copy spacing is refused before any clock is made, naming the belt", async () => {
        const config = withBelt3Flow(await loadConfigFromFile(config_paths.ADVANCED_CIRCUIT_240), 8);
        expect(() => generateClockAlternatives(config, { logger: unchecked().logger })).toThrow(FlowAcrossCopySpacingError);
        expect(() => generateClockAlternatives(config, { logger: unchecked().logger })).toThrow(/^Belt 3 states flow_direction 8 \(south\)/);
    });

    // the recorded clock, with the coal belt going east as the config states it, and with no flow direction stated
    for (const [name, flow] of [["along the copy spacing", 4], ["not stated", undefined]] as const) {
        it(`${name} checks the shared lanes, on which the recorded clock holds`, async () => {
            const { verdict, warnings } = recordedClockOn(withBelt3Flow(await loadConfigFromFile(config_paths.ADVANCED_CIRCUIT_240), flow));
            expect([verdict.holds, verdict.lane_check.losses]).toEqual([true, []]);
            expect(verdict.copies_trial).toMatchObject({ survives: true, lanes: ["1/1", "3/1", "3/2", "4/1"] });
            expect(warnings).toEqual([]);
        });
    }
});

// the coal belt (belt 3) moving south, across the copies, with its end unknown: a lane that one copy alone takes from
describe("the advanced circuit build with the coal belt moving across the copies and its end unknown", () => {
    /** Belt 3 moving south, its lanes of unknown end and, where `per_copy`, a lane for each copy */
    async function acrossAlone(copies: 1 | 3, per_copy: boolean): Promise<Config> {
        const config = withBelt3Flow(await loadConfigFromFile(config_paths.ADVANCED_CIRCUIT_240), 8);
        return { ...config, setpoint: { ...config.setpoint, copies, items_per_second: 80 * copies },
            belts: config.belts.map(belt => belt.id !== 3 ? belt : { ...belt, lanes: belt.lanes.map(lane => ({ ...lane, lane_end: { kind: "unknown" },
                ...(per_copy && { sharing: "per_copy" }) })) as typeof belt.lanes }) };
    }

    for (const { name, copies, per_copy, lanes } of [{ name: "with one copy", copies: 1, per_copy: false, lanes: ["3/1", "3/2"] },
        { name: "with a lane for each copy", copies: 3, per_copy: true, lanes: ["1/1", "3/1", "3/2", "4/1"] }] as const) {
        it(`${name} is not refused and checks its lanes, on which the recorded clock holds`, async () => {
            const config = await acrossAlone(copies, per_copy);
            expect(() => validateConfig(config)).not.toThrow();
            const { verdict, warnings } = recordedClockOn(config);
            expect([verdict.holds, verdict.lane_check.losses]).toEqual([true, []]);
            expect(verdict.lane_check.judgement).toMatchObject({ simulated: true, lanes });
            expect(warnings).toEqual([]);
        });
    }
});
