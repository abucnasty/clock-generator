import { rateDecimal } from "../../../src/config/setpoint-rate";
import {describe, expect, test} from "vitest";
import {expectRunIsConsistent} from "../helpers/fixture-mechanics";
import {FRONT_GENERATED} from "./front-clock-cases";
import {Config} from "../../../src/config";
import {Recording, RecordingSchema} from "../../../src/verification/recording";
import {frontClockConfig, FrontClockCase, frontClockScaffold, frontClockScenario, frontEntranceClockCases, frontExitClockCases}
    from "./front-clock-fixtures";
import {readControls, runHolds, RunControls} from "./clock-controls";
import {assertPickupClockHardware} from "./pickup-clock-speed-hardware";

/**
 * The front underground entrance and exit family (`front-clock-fixtures.ts`, turbo: 8 entrance clocks and 4 exit clocks),
 * checked against what the game recorded without generating a clock: the simulator's first hand at each tier against the
 * hands in the fixture folders' READMEs and docs/belt-pickup/timing.md, and the recorded clock controls against the fixture
 * configs. The per-job check of the record jobs (job-checks/fixtures.ts) covers only the cases of front-clock-cases.ts.
 */


/**
 * The first hands of a moving entrance at each tier, over all lane phases the game starts a pickup tile in (the
 * "Moving supply phases" table of the entrance README: `0,1,k,k+d`): turbo k = 2..3, d = 2; express k = 2..4, d = 2..3;
 * fast k = 2..5, d = 4; normal k = 2..9, d = 8.
 */
const MOVING_FIRST_HANDS = {
    turbo: ["0,1,2,4", "0,1,3,5"],
    express: ["0,1,2,4", "0,1,2,5", "0,1,3,5", "0,1,3,6", "0,1,4,6", "0,1,4,7"],
    fast: ["0,1,2,6", "0,1,3,7", "0,1,4,8", "0,1,5,9"],
    normal: [2, 3, 4, 5, 6, 7, 8, 9].map(k => `0,1,${k},${k + 8}`),
} as const;

const totalTicks = (pattern: string) => Number(pattern.split(",").pop()) + 1;

describe("front entrance: the simulator's first hand at each tier against the recorded hands", () => {
    test("the moving ranges of docs/belt-pickup/timing.md: 5-6, 5-8, 7-10 and 11-18 ticks in all", () => {
        // the documented "Observed moving pickup range, different items" is the spread of the pattern sets above
        const range = (tier: keyof typeof MOVING_FIRST_HANDS) => {
            const totals = MOVING_FIRST_HANDS[tier].map(totalTicks);
            return [Math.min(...totals), Math.max(...totals)];
        };
        expect([range("turbo"), range("express"), range("fast"), range("normal")]).toEqual([[5, 6], [5, 8], [7, 10], [11, 18]]);
    });
});

describe("the recorded clock controls of the front fixtures", () => {
    const controls = readControls<RunControls>("front-clock-controls.json").cases;
    const variants: FrontClockCase[] = [...frontEntranceClockCases("different-items"), ...frontEntranceClockCases("same-item"),
        ...frontExitClockCases(true), ...frontExitClockCases(false)];

    test("there is a control with a native summary and a pin for each of the 12 fixtures", () => {
        expect(variants).toHaveLength(12);
        expect(Object.keys(controls).sort()).toEqual(variants.map(variant => variant.name).sort());
        for (const variant of variants) {
            expect(controls[variant.name].native, variant.name).toBeDefined();
            expect(controls[variant.name].generation, variant.name).toBeDefined();
        }
    });

    test.each(variants.map(variant => variant.name))("%s: the game was recorded at the target rate over the pinned period", async name => {
        const variant = variants.find(it => it.name === name)!;
        const config = await frontClockConfig(variant);
        expectRunIsConsistent(controls[name].native, controls[name].generation!, rateDecimal(config.setpoint.items_per_second));
        // the targets: 6/s on the compact entrance scaffold, the tier's belt units over four times 30/s on the exit's plant
        expect(config.setpoint.items_per_second).toBe(variant.endpoint === "entrance" ? 6 : 30 * variant.speed.units / 4);
    });

    test("all 12 recordings hold their target and recover from every disturbance", () => {
        for (const variant of variants) expect(runHolds(controls[variant.name].native, controls[variant.name].known_differences), `${variant.name}: ${controls[variant.name].native.result}`).toBe(true);
    });

    test("the generator judged every turbo clock stable, the moving-config exits included", () => {
        for (const variant of variants) {
            expect(controls[variant.name].generation!.verdict, variant.name).toBe("stable");
            expect(controls[variant.name].generation!.why_not_stable, variant.name).toBeUndefined();
        }
    });

    test("the generated cases are fixtures of the family, and the path each takes is stated", () => {
        for (const [name, path] of FRONT_GENERATED) {
            expect(variants.map(variant => variant.name), name).toContain(name);
            expect(path.length, name).toBeGreaterThan(10);
        }
    });
});

type LaneEndKind = "dead_end" | "infinite";

/**
 * A recording as Sidecar exports the config's build: the input belt's lanes end in `inputLaneEnd`, the output belt carries
 * no lane end (Sidecar reports lane ends for pickup belts only), and Sidecar numbers the input belt 1 and the output belt 2.
 */
function sidecarRecording(config: Config, input_lane_end: LaneEndKind): Recording {
    const machine = config.machines[0];
    const input = config.inserters.find(inserter => inserter.source.type === "belt" && inserter.sink.type === "machine")!;
    const output = config.inserters.find(inserter => inserter.source.type === "machine")!;
    if (input.source.type !== "belt" || output.sink.type !== "belt") throw new Error("Expected a belt input and a belt output");
    const input_belt = config.belts.find(belt => belt.id === input.source.id)!;
    const output_belt = config.belts.find(belt => belt.id === output.sink.id)!;
    const stack = output_belt.lanes[0].stack_size;
    const input_ref = {source: {type: "belt", id: 1, near_lane: input.source.near_lane, pickup_length: input.source.pickup_length,
        pickup_layout: input.source.pickup_layout}, sink: {type: "machine", id: 1}, stack_size: input.stack_size};
    const output_ref = {source: {type: "machine", id: 1}, sink: {type: "belt", id: 2}, stack_size: output.stack_size};
    return RecordingSchema.parse({
        format: "clock-generator-recording", version: 1, start_game_tick: 0, sample_count: 3,
        config: {
            machines: [{id: 1, recipe: machine.recipe, crafting_speed: machine.crafting_speed, productivity: machine.productivity}],
            inserters: [input_ref, output_ref],
            belts: [
                {id: 1, type: input_belt.type, flow_direction: 0, lanes: input_belt.lanes.map(({ingredient, stack_size}) =>
                    ({...(ingredient === null ? {} : {ingredient}), stack_size, lane_end: {kind: input_lane_end}}))},
                {id: 2, type: output_belt.type, lanes: output_belt.lanes.map(({ingredient, stack_size}) => ({...(ingredient === null ? {} : {ingredient}), stack_size}))},
            ],
            chests: [],
        },
        inserters: [
            {...input_ref, id: 1, name: "stack-inserter", samples: {held_count: [0, 0, 0], held_item: [[0, ""]], status: [[0, "working"]]}},
            {...output_ref, id: 2, name: "stack-inserter", drop_lane: {index: 1, length: 1},
                samples: {held_count: [2 * stack, stack, 0], held_item: [[0, config.setpoint.item.name]], status: [[0, "working"]]}},
        ],
        machines: [{id: 1, name: machine.prototype, recipe: machine.recipe.name, samples: {status: [[0, "working"]], crafting_progress: [0, 0, 0],
            bonus_progress: [0, 0, 0], products_finished: [0, 0, 0], inputs: {}, outputs: {}}}],
    });
}

const lanesEnd = (config: Config, kind: LaneEndKind) =>
    config.belts.every(belt => belt.lanes.every(lane => lane.lane_end?.kind === kind));

describe("the native setup audit of the front clocks: the input belt's lane ends", () => {
    // the front exit's inserter stands on the exit's output tile, so Sidecar exports its lanes as dead ends whatever the config says
    test.each(frontExitClockCases(false).map(variant => variant.name))("%s: the moving config passes on the backed-up exit", async name => {
        const variant = frontExitClockCases(false).find(it => it.name === name)!;
        const scenario = frontClockScenario(variant);
        const config = await frontClockConfig(variant);
        expect(lanesEnd(config, "infinite")).toBe(true);
        const recording = sidecarRecording(config, "dead_end");
        expect(recording.config.belts[0].lanes).toEqual([
            {ingredient: "accumulator", stack_size: 4, lane_end: {kind: "dead_end"}},
            {ingredient: "supercapacitor", stack_size: 4, lane_end: {kind: "dead_end"}},
        ]);
        (scenario.assertHardware ?? assertPickupClockHardware)(recording, config, frontClockScaffold(variant));
        // the check leaves the moving config as it was
        expect(lanesEnd(config, "infinite")).toBe(true);
    });

    test.each(frontExitClockCases(false).map(variant => variant.name))("%s: a moving recording of the exit is refused", async name => {
        const variant = frontExitClockCases(false).find(it => it.name === name)!;
        const scenario = frontClockScenario(variant);
        const config = await frontClockConfig(variant);
        expect(() => (scenario.assertHardware ?? assertPickupClockHardware)(sidecarRecording(config, "infinite"), config,
            frontClockScaffold(variant))).toThrow();
    });

    test("a moving entrance still requires moving lanes in the game", async () => {
        const variant = frontEntranceClockCases("different-items").find(it => !it.backed && !it.mirrored)!;
        const scenario = frontClockScenario(variant);
        const config = await frontClockConfig(variant);
        const check = (kind: LaneEndKind) => (scenario.assertHardware ?? assertPickupClockHardware)(sidecarRecording(config, kind),
            config, frontClockScaffold(variant));
        check("infinite");
        expect(() => check("dead_end")).toThrow();
    });
});
